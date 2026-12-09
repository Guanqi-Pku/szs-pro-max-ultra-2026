const { randomBytes, randomInt, randomUUID } = require('node:crypto')
const { createRoomStorage } = require('./storage')
const { createRecord, exportRecords } = require('./records')
const { rolesForSelection } = require('../game/engine')
const { validateKey, agentContext, agentChoices, decisionCandidates, askOpenAI, askOpenAIChat } = require('./agent')
const { MODES: CHAT_MODES, modeFor, canReply, unanswered, chatTopic, localChatReply } = require('./agent-chat')
const { recordBid } = require('../game/auction')
const { MODE: DOUBLE, doubleTeamAssignments } = require('../game/double-team')

const ROOM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIFFICULTIES = new Set(['easy', 'normal', 'hard', 'expert'])
const SESSION_GRACE_MS = 30 * 60 * 1000

class RoomError extends Error {}

function requireRoom(condition, message) {
  if (!condition) throw new RoomError(message)
}

function cleanName(name) {
  requireRoom(typeof name === 'string', '请输入昵称。')
  const cleaned = name.trim().normalize('NFC')
  requireRoom([...cleaned].length >= 1 && [...cleaned].length <= 20, '昵称需为 1 到 20 个字符。')
  requireRoom(!/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(cleaned), '昵称含有不可用字符。')
  return cleaned
}

function shuffled(items) {
  const result = [...items]
  for (let index = result.length - 1; index > 0; index--) {
    const other = randomInt(index + 1)
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

class RoomService {
  constructor(engine, options = {}) {
    this.engine = engine
    this.catalog = engine.getCatalog()
    this.characterNames = new Map(this.catalog.characters.map(character => [character.id, character.name]))
    this.storage = createRoomStorage(options.dataDir, options.onError)
    this.onError = options.onError || console.error
    this.botDelayMs = options.botDelayMs ?? 470
    this.offlineDelayMs = options.offlineDelayMs ?? 45_000
    this.rooms = new Map()
    this.membership = new Map()
    this.sessions = new Map()
    this.clients = new Map()
    this.offlineSince = new Map()
    this.chatRates = new Map()
    this.agentKeys = new Map()
    this.agentPaused = new Set()
    this.agentRequests = new Map()
    this.agentPolls = new Map()
    this.agentInvites = new Map()
    this.agentChatTimers = new Map()
    this.agentChatRequests = new Map()
    this.agentChatNext = new Map()
    this.agentChatDelayMs = options.agentChatDelayMs ?? 400
    this.agentFetch = options.agentFetch || fetch
    this.agentModel = options.agentModel || process.env.SZS_AGENT_MODEL || 'gpt-4.1-mini'
    this.agentTimeoutMs = options.agentTimeoutMs ?? 6500
    this.timers = new Map()
    this.closed = false

    for (const room of this.storage.load()) {
      if (room.stage === 'select' && room.settings.mode !== DOUBLE && !room.auction && !room.selectionDuties) {
        this.assignSelectionDuties(room)
        this.storage.save(room)
      }
      this.rooms.set(room.code, room)
      for (const player of room.players) {
        if (player.isBot) continue
        this.membership.set(player.id, room.code)
        if (player.token) this.sessions.set(player.token, { id: player.id, touchedAt: Date.now() })
        this.offlineSince.set(player.id, Date.now())
      }
    }
  }

  agentSeat({ room, agentToken }) {
    if (typeof room !== 'string' || typeof agentToken !== 'string') return null
    return this.rooms.get(room.trim().toUpperCase())?.players.find(player => player.isAgent && !player.agentManaged && player.agentToken === agentToken)
  }

  issueJevInvite(room, seat) {
    const now = Date.now()
    for (const [code, invite] of this.agentInvites) {
      if (invite.expires <= now || invite.id === seat.id) this.agentInvites.delete(code)
    }
    const invite = randomBytes(18).toString('base64url')
    const expires = now + 15 * 60 * 1000
    this.agentInvites.set(invite, { code: room.code, id: seat.id, expires })
    return { room: room.code, playerId: seat.id, kind: 'jev', name: seat.name, invite, expiresAt: new Date(expires).toISOString() }
  }

  claimJevInvite(value) {
    const invite = typeof value === 'string' && this.agentInvites.get(value)
    const room = invite && this.rooms.get(invite.code)
    const seat = room?.players.find(player => player.isAgent && player.agentKind === 'jev' && player.id === invite.id)
    requireRoom(invite && invite.expires > Date.now() && seat, 'Jev 邀请已失效、已领取或已撤销，请在牌桌重新复制。')
    this.agentInvites.delete(value)
    const client = this.agentHttpClient(room.code, seat.agentToken)
    return { client, agentToken: seat.agentToken }
  }

  agentHttpClient(code, token) {
    const agent = this.agentSeat({ room: code, agentToken: token })
    requireRoom(agent, 'Agent 席位凭证无效或已撤销。')
    const now = Date.now()
    const previous = this.agentPolls.get(agent.id)
    const count = previous && now - previous.start < 1000 ? previous.count + 1 : 1
    requireRoom(count <= 20, 'Agent 操作过快，请稍候再试。')
    const room = this.roomFor(agent.id)
    const wasOnline = this.seatOnline(agent)
    this.agentPolls.set(agent.id, { seen: now, start: count === 1 ? now : previous.start, count })
    if (!wasOnline) this.broadcast(room)
    return { session: { id: agent.id, isAgent: true }, room }
  }

  seatOnline(seat) {
    return seat.isBot || seat.agentManaged || this.clients.has(seat.id) ||
      Boolean(seat.isAgent && Date.now() - (this.agentPolls.get(seat.id)?.seen || 0) < this.offlineDelayMs)
  }

  canReferee(room, id) {
    return Boolean(room.settings.manual && (room.settings.manualAccess !== 'host' || room.hostId === id) &&
      room.players.some(player => player.id === id && !player.isBot && !player.isAgent))
  }

  canManageAgent(room, id, seat) {
    return Boolean(seat?.isAgent && (room.hostId === id || seat.agentOwnerId === id))
  }

  attach(socket, previewOrigins) {
    const token = socket.handshake.auth?.token
    const agentToken = socket.handshake.auth?.agentToken
    let session = typeof token === 'string' && this.sessions.get(token)
    if (agentToken !== undefined) {
      const seat = this.agentSeat(socket.handshake.auth)
      if (!seat) {
        socket.emit('notice', { message: 'Agent 席位凭证无效或已撤销。' })
        socket.disconnect(true)
        return null
      }
      session = { id: seat.id, isAgent: true, touchedAt: Date.now() }
    }
    if (!session) {
      const now = Date.now()
      for (const [key, inactive] of this.sessions) {
        if (!this.membership.has(inactive.id) && !this.clients.has(inactive.id)
          && now - inactive.touchedAt > SESSION_GRACE_MS) this.sessions.delete(key)
      }
      session = { id: randomUUID(), token: randomBytes(32).toString('base64url'), touchedAt: now }
      this.sessions.set(session.token, session)
    } else if (!session.isAgent && !session.token) {
      session.token = token
    }
    session.touchedAt = Date.now()
    const client = { socket, previewOrigins, session }
    const connections = this.clients.get(session.id) || new Set()
    connections.add(client)
    this.clients.set(session.id, connections)
    this.offlineSince.delete(session.id)

    socket.emit('session', { ...(session.isAgent ? { isAgent: true } : { token: session.token }), playerId: session.id })
    const room = this.roomFor(session.id)
    if (room) this.broadcast(room)
    else this.push(client, null)
    return client
  }

  detach(client) {
    if (!client) return
    const id = client.session.id
    const connections = this.clients.get(id)
    connections?.delete(client)
    if (connections?.size) return
    this.clients.delete(id)
    client.session.touchedAt = Date.now()
    this.offlineSince.set(id, Date.now())
    const room = this.roomFor(id)
    if (room && !this.closed) this.broadcast(room)
    else if (!room) this.offlineSince.delete(id)
  }

  roomFor(id) {
    return this.rooms.get(this.membership.get(id)) || null
  }

  commit(room) {
    room.revision++
    const gameViews = new Map()
    if (room.game) {
      // Build views before saving so a failed rule cannot commit an unplayable state.
      for (const player of room.players) {
        if (!player.isBot && this.clients.has(player.id)) {
          gameViews.set(player.id, this.gameView(room, player.id))
        }
      }
      const actorId = room.game.pending?.playerId || room.game.turn.playerId
      if (room.stage === 'playing' && !gameViews.has(actorId)) {
        this.engine.getLegalActions(room.game, actorId)
      }
    }
    this.storage.save(room)
    const previous = this.rooms.get(room.code)
    for (const player of previous?.players || []) {
      if (player.isBot) continue
      this.membership.delete(player.id)
      if (!room.players.some(member => member.id === player.id && !member.isBot)) {
        this.offlineSince.delete(player.id)
      }
    }
    this.rooms.set(room.code, room)
    for (const player of room.players) {
      if (!player.isBot) this.membership.set(player.id, room.code)
    }
    this.broadcast(room, gameViews)
  }

  startReason(room) {
    if (room.stage !== 'lobby') return '游戏已开始。'
    const mode = this.catalog.modes.find(item => item.id === room.settings.mode)
    const count = room.players.length
    if (mode.playerCounts && !mode.playerCounts.includes(count)) {
      return '此模式需要 ' + mode.playerCounts.join(' 或 ') + ' 个席位。'
    }
    if (count < mode.minPlayers || count > mode.maxPlayers) {
      return mode.name + '需要 ' + (mode.minPlayers === mode.maxPlayers
        ? mode.minPlayers : mode.minPlayers + ' 到 ' + mode.maxPlayers) + ' 个席位。'
    }
    if (room.players.some(player => !this.seatOnline(player))) {
      return '有玩家暂时离线，房主可移除空席或等待重连。'
    }
    return ''
  }

  gameView(room, playerId) {
    const options = { hostId: room.settings.manual ? room.hostId : null }
    return room.game ? this.engine.getPlayerView(room.game, playerId, options) : null
  }

  push(client, room, preparedGameView) {
    if (!room) {
      client.socket.emit('state', { room: null, game: null })
      return
    }
    client.socket.emit('state', this.stateView(room, client.session.id, client.previewOrigins(), preparedGameView))
  }

  stateView(room, id, origins = {}, preparedGameView) {
    const startReason = this.startReason(room)
    const member = room.players.find(player => player.id === id)
    const view = {
      code: room.code,
      revision: room.revision,
      stage: room.stage,
      hostId: room.hostId,
      settings: { ...room.settings, manualAccess: room.settings.manualAccess || 'members' },
      canReferee: this.canReferee(room, id),
      canAddAgent: Boolean(member && !member.isBot && !member.isAgent && room.stage === 'lobby' && room.players.length < this.mode(room).maxPlayers),
      matchId: room.matchId,
      chat: member?.isAgent && modeFor(member) === 'off' ? [] : room.chat || [],
      ...(member?.isAgent ? {
        agentChat: { mode: modeFor(member), unanswered: unanswered(room, member).map(entry => entry.id) },
      } : {}),
      players: room.players.map(player => ({
        id: player.id,
        name: player.name,
        isBot: player.isBot,
        isAgent: Boolean(player.isAgent),
        difficulty: player.difficulty,
        connected: Boolean(this.seatOnline(player)),
        ...(player.isAgent ? {
          agentKind: player.agentKind || 'external',
          agentChatMode: modeFor(player),
          agentStatus: player.agentKind === 'openai' ?
            (this.agentPaused.has(player.id) || !this.agentKeys.has(player.id) ? 'fallback' : 'ready') : undefined,
          canManageAgent: Boolean(member && !member.isAgent && this.canManageAgent(room, id, player)),
        } : {}),
        ready: Boolean(player.characterId),
        characterId: room.stage === 'select' && player.id !== id ? null :
          room.game?.players.find(entry => entry.id === player.id)?.characterId ?? player.characterId,
      })),
      choices: ['bid', 'select'].includes(room.stage) ? room.offers[id] || [] : [],
      ...(room.stage === 'select' ? { privateDuty: this.selectionDuty(room, id) } : {}),
      ...(room.stage === 'select' && room.settings.mode === DOUBLE ? {
        lineup: room.players.find(player => player.id === id)?.lineup || [],
      } : {}),
      auction: room.auction ? {
        actorId: room.auction.order[room.auction.calls.length] || null,
        landlordId: room.auction.landlordId, points: room.auction.points, calls: room.auction.calls,
      } : undefined,
      canStart: !startReason && room.hostId === id,
      startReason,
      recordCount: room.records.length,
      canUndo: this.canReferee(room, id) && Boolean(room.undo),
      ...origins,
    }
    const game = preparedGameView ?? this.gameView(room, id)
    return { room: view, game }
  }

  broadcast(room, gameViews) {
    for (const player of room.players) {
      if (player.isBot) continue
      for (const client of this.clients.get(player.id) || []) {
        try {
          this.push(client, room, gameViews?.get(player.id))
        } catch (error) {
          this.onError('无法加载房间 ' + room.code + ' 的牌桌', error)
          client.socket.emit('notice', { message: '暂时无法加载牌桌，请稍后重连。' })
        }
      }
    }
    this.scheduleBot(room)
    this.scheduleAgentChat(room)
  }

  notifyUnseated(id, notice) {
    for (const client of this.clients.get(id) || []) {
      this.push(client, null)
      if (notice) client.socket.emit('notice', { message: notice })
    }
  }

  dispatch(client, event, payload) {
    requireRoom(payload !== null && typeof payload === 'object' && !Array.isArray(payload), '操作数据无效。')
    const { session } = client
    const current = this.roomFor(session.id)
    if (session.isAgent) {
      requireRoom(current?.players.some(player => player.id === session.id && player.isAgent && !player.isBot), 'Agent 席位已撤销。')
      requireRoom(['room:select', 'room:bid', 'room:chat', 'game:act'].includes(event), '此命令不适用于 Agent 席位。')
      if (event === 'game:act') {
        requireRoom(Number.isInteger(payload.revision), 'Agent 操作必须携带当前 revision。')
        requireRoom(payload.action?.type !== 'force', 'Agent 席位仅能提交合法玩家操作。')
      }
    }
    if (event === 'room:create') return this.create(session, current, payload)
    if (event === 'room:join') return this.join(session, current, payload)
    requireRoom(current, '请先加入一个房间。')
    if (event === 'room:chat') return this.chat(current, session.id, payload)
    if (event === 'game:export') {
      requireRoom(payload.format === 'json' || payload.format === 'csv', '请选择 CSV 或 JSON。')
      return exportRecords(current, payload.format)
    }
    if (event === 'game:act') {
      this.act(current, session.id, payload.action, payload.revision)
      return
    }

    const room = structuredClone(current)
    const player = room.players.find(member => member.id === session.id)
    if (event === 'room:leave') {
      return this.unseat(room, player)
    }
    if (event === 'room:bid') {
      requireRoom(payload.revision === undefined || payload.revision === room.revision, '叫分状态已更新。')
      this.bid(room, player.id, payload.points)
      this.commit(room)
      return
    }
    if (event === 'room:select') {
      this.select(room, player, payload)
      this.commit(room)
      return
    }
    if (event === 'room:addAgent') return this.addAgent(room, session.id, payload)
    if (['room:revokeAgent', 'room:updateAgentKey', 'room:agentChat', 'room:jevInvite'].includes(event)) {
      const agent = room.players.find(member => member.id === payload.playerId)
      requireRoom(this.canManageAgent(room, session.id, agent), '只有席位创建者或房主可以管理该 Agent。')
      if (event === 'room:revokeAgent') return this.unseat(room, agent, '该 Agent 席位已撤销。')
      if (event === 'room:jevInvite') {
        requireRoom(agent.agentKind === 'jev', '请选择 Jev 席位。')
        return this.issueJevInvite(room, agent)
      }
      if (event === 'room:agentChat') return this.setChatMode(current, agent.id, payload.mode)
      requireRoom(agent.agentKind === 'openai', '该席位没有使用 OpenAI。')
      const previousKey = this.agentKeys.get(agent.id)
      const paused = this.agentPaused.has(agent.id)
      this.setAgentKey(agent.id, payload.apiKey)
      try { this.commit(room) } catch (error) {
        if (previousKey) this.agentKeys.set(agent.id, previousKey)
        else this.agentKeys.delete(agent.id)
        if (paused) this.agentPaused.add(agent.id)
        throw error
      }
      return
    }

    requireRoom(room.hostId === session.id, '只有房主可以执行此操作。')
    if (event === 'room:reset') {
      requireRoom(room.stage === 'finished', '当前对局尚未结束。')
      this.resetLobby(room)
    } else if (event === 'room:kick') {
      requireRoom(['lobby', 'bid', 'select', 'finished'].includes(room.stage), '请在对局外移除玩家。')
      const target = room.players.find(member => member.id === payload.playerId)
      requireRoom(target && !target.isBot && target.id !== session.id, '请选择其他真人玩家。')
      return this.unseat(room, target, '房主已将你移出房间。')
    } else if (event === 'room:cancelStart') {
      requireRoom(['bid', 'select'].includes(room.stage), '当前没有待开始的对局。')
      this.resetLobby(room)
    } else {
      requireRoom(room.stage === 'lobby', '请在房间等待时调整此设置。')
      switch (event) {
        case 'room:configure':
          this.configure(room, payload)
          break
        case 'room:addBot':
          this.addBot(room, payload.difficulty)
          break
        case 'room:removeBot':
          requireRoom(room.players.some(member => member.id === payload.playerId && member.isBot), '找不到该机器人。')
          room.players = room.players.filter(member => member.id !== payload.playerId)
          break
        case 'room:start':
          this.prepare(room)
          break
        default:
          throw new RoomError('未知的房间操作。')
      }
    }
    this.commit(room)
  }

  setChatMode(room, id, mode) {
    requireRoom(CHAT_MODES.includes(mode), '请选择有效的聊天权限。')
    const seat = room.players.find(player => player.id === id)
    if (modeFor(seat) === mode) return
    const since = canReply(modeFor(seat)) ? seat.agentChatSince : new Date().toISOString()
    const update = { agentChatMode: mode, agentChatSince: since }
    this.storage.save({ ...room, players: room.players.map(player => player === seat ? { ...player, ...update } : player) })
    Object.assign(seat, update)
    if (!canReply(mode)) this.agentChatRequests.get(id)?.abort()
    this.broadcast(room)
  }

  chat(room, id, { text: input, replyTo, agentTargetId }, topic) {
    const seat = room.players.find(player => player.id === id)
    requireRoom(seat, '请先加入房间。')
    const target = typeof agentTargetId === 'string' && room.players.find(player => player.isAgent && player.id === agentTargetId)
    if (seat.isAgent) {
      const mode = modeFor(seat)
      requireRoom(canReply(mode), '该 Agent 当前没有发言权限。')
      if (replyTo !== undefined) requireRoom(unanswered(room, seat).some(entry => entry.id === replyTo), '这条消息没有提问本席位，或已经回复。')
      else requireRoom(mode === 'proactive', '该 Agent 只能回复点名提问。')
      requireRoom(agentTargetId === undefined, 'Agent 可以发言或回复玩家。')
    } else {
      requireRoom(replyTo === undefined, '请使用聊天框里的 Agent 选项点名提问。')
      if (agentTargetId !== undefined) requireRoom(target && canReply(modeFor(target)), '该 Agent 当前未开启回复。')
    }
    requireRoom(typeof input === 'string', '请输入消息。')
    const value = input.trim().normalize('NFC')
    requireRoom([...value].length >= 1 && [...value].length <= 300 && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value),
      '消息需为一行，长度 1 到 300 个字符。')
    const now = Date.now()
    const recent = (this.chatRates.get(id) || []).filter(time => now - time < 10_000)
    requireRoom(recent.length < 5, '发言过快，请稍候再试。')
    const mention = target || (!seat.isAgent && room.players.find(player => player.isAgent && canReply(modeFor(player)) &&
      value.startsWith('@' + player.name) && /^[\s，,：:？?]|^$/u.test(value.slice(player.name.length + 1))))
    const message = { id: randomUUID(), playerId: id, name: seat.name, text: value, time: new Date(now).toISOString(),
      ...(seat.isAgent ? { isAgent: true } : {}), ...(replyTo ? { replyTo } : {}),
      ...(mention ? { agentTargetId: mention.id, agentTargetName: mention.name } : {}),
      ...(topic ? { topic } : {}) }
    const chat = [...(room.chat || []), message].slice(-100)
    const topics = topic ? [...(seat.agentChatTopics || []), topic].slice(-6) : null
    this.storage.save({ ...room, chat, ...(topics ? {
      players: room.players.map(player => player === seat ? { ...player, agentChatTopics: topics } : player),
    } : {}) })
    room.chat = chat
    if (topics) seat.agentChatTopics = topics
    this.chatRates.set(id, [...recent, now])
    for (const member of room.players) {
      if (member.isAgent && modeFor(member) === 'off') continue
      for (const client of this.clients.get(member.id) || []) client.socket.emit('chat:message', { code: room.code, message })
    }
    this.scheduleAgentChat(room)
    return message
  }

  nextChatJob(room, seat) {
    const mention = unanswered(room, seat)[0]
    if (mention) return { mention }
    if (modeFor(seat) !== 'proactive') return null
    const topic = chatTopic(room)
    if (topic && !seat.agentChatTopics?.includes(topic) && !(room.chat || []).some(entry => entry.playerId === seat.id && entry.topic === topic)) return { topic }
    return null
  }

  scheduleAgentChat(room) {
    if (this.closed || !room.players.some(player => !player.isAgent && !player.isBot && this.clients.has(player.id))) return
    for (const seat of room.players) {
      if (!seat.agentManaged || !canReply(modeFor(seat)) || this.agentChatTimers.has(seat.id) || this.agentChatRequests.has(seat.id)) continue
      if (!this.nextChatJob(room, seat)) continue
      const delay = Math.max(this.agentChatDelayMs, (this.agentChatNext.get(seat.id) || 0) - Date.now())
      const timer = setTimeout(() => {
        this.agentChatTimers.delete(seat.id)
        this.automateChat(room.code, seat.id)
      }, delay)
      timer.unref()
      this.agentChatTimers.set(seat.id, timer)
    }
  }

  async automateChat(code, id) {
    const room = this.rooms.get(code)
    const seat = room?.players.find(player => player.id === id && player.agentManaged)
    if (this.closed || !seat || !canReply(modeFor(seat))) return
    const job = this.nextChatJob(room, seat)
    if (!job) return
    let text = localChatReply(room, job.mention)
    const key = this.agentKeys.get(id)
    const controller = new AbortController()
    this.agentChatRequests.set(id, controller)
    try {
      if (seat.agentKind === 'openai' && key && !this.agentPaused.has(id)) {
        const { message, paused } = await askOpenAIChat({ key, request: this.agentFetch, model: this.agentModel,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(this.agentTimeoutMs)]),
          context: { name: seat.name, mode: room.settings.mode, stage: room.stage, mention: job.mention,
            topic: job.topic, recent: (room.chat || []).slice(-8).map(({ name, text, isAgent }) => ({ name, text, isAgent })) } })
        if (key === this.agentKeys.get(id)) {
          if (paused) this.agentPaused.add(id)
          if (message) text = message
        }
      }
    } catch {
      // 局部模型故障时仍可用本机规则回复，牌局进度独立于聊天。
    } finally {
      this.agentChatRequests.delete(id)
    }
    const current = this.rooms.get(code)
    const currentSeat = current?.players.find(player => player.id === id && player.agentManaged)
    if (this.closed || !currentSeat) return
    const sameJob = job.mention ? unanswered(current, currentSeat).some(entry => entry.id === job.mention.id) :
      modeFor(currentSeat) === 'proactive' && chatTopic(current) === job.topic
    if (sameJob && !controller.signal.aborted) {
      this.agentChatNext.set(id, Date.now() + 2300)
      try { this.chat(current, id, { text, replyTo: job.mention?.id }, job.topic) } catch (error) {
        if (!(error instanceof RoomError)) this.onError('Agent 聊天失败', error)
      }
    }
    this.scheduleAgentChat(current)
  }

  create(session, current, payload) {
    requireRoom(!current, '请先退出当前房间。')
    const name = cleanName(payload.name)
    let code
    do {
      code = Array.from({ length: 6 }, () => ROOM_ALPHABET[randomInt(ROOM_ALPHABET.length)]).join('')
    } while (this.rooms.has(code))
    const room = {
      version: 1,
      revision: 0,
      code,
      hostId: session.id,
      stage: 'lobby',
      settings: {
        mode: 'identity',
        packs: this.catalog.packs.filter(pack => pack.default).map(pack => pack.id),
        offerCount: 3,
        doubleOfferCount: 5,
        manual: true,
        manualAccess: 'members',
      },
      players: [{ id: session.id, token: session.token, name, isBot: false, difficulty: null, characterId: null }],
      offers: {},
      records: [],
      game: null,
      matchId: null,
      manualActions: 0,
      undo: null,
    }
    this.commit(room)
    return { code }
  }

  join(session, current, payload) {
    const code = typeof payload.code === 'string' ? payload.code.trim().toUpperCase() : ''
    if (current?.code === code) return { code }
    requireRoom(!current, '请先退出当前房间。')
    const room = structuredClone(this.rooms.get(code))
    requireRoom(room?.hostId, '找不到这个房间，请核对六位房间码。')
    requireRoom(room.stage === 'lobby', '本桌已开局，请等下一局。')
    requireRoom(room.players.length < this.mode(room).maxPlayers, '本桌已满。')
    const name = cleanName(payload.name)
    requireRoom(!room.players.some(player => player.name === name), '这个昵称在房间内已有人使用。')
    room.players.push({ id: session.id, token: session.token, name, isBot: false, difficulty: null, characterId: null })
    this.commit(room)
    return { code }
  }

  mode(room) {
    return this.catalog.modes.find(mode => mode.id === room.settings.mode)
  }

  configure(room, payload) {
    const { mode, packs, offerCount, doubleOfferCount, manual, manualAccess } = payload
    if (mode !== undefined) {
      requireRoom(this.catalog.modes.some(item => item.id === mode), '请选择有效模式。')
      room.settings.mode = mode
    }
    if (packs !== undefined) {
      requireRoom(Array.isArray(packs) && packs.length <= this.catalog.packs.length
        && packs.every(id => this.catalog.packs.some(pack => id === pack.id)), '请选择有效卡包。')
      room.settings.packs = this.catalog.packs.filter(pack => pack.id === 'core' || packs.includes(pack.id)).map(pack => pack.id)
    }
    if (offerCount !== undefined) {
      requireRoom(Number.isInteger(offerCount) && offerCount >= 2 && offerCount <= 6, '候选角色数量需为 2 到 6。')
      room.settings.offerCount = offerCount
    }
    if (doubleOfferCount !== undefined) {
      requireRoom(Number.isInteger(doubleOfferCount) && doubleOfferCount >= 2 && doubleOfferCount <= 6, '候选角色数量需为 2 到 6。')
      room.settings.doubleOfferCount = doubleOfferCount
    }
    if (manualAccess !== undefined) {
      requireRoom(['members', 'host'].includes(manualAccess), '请选择有效的手动裁定范围。')
      room.settings.manualAccess = manualAccess
    }
    if (manual !== undefined) {
      requireRoom(typeof manual === 'boolean', '手动裁定设置无效。')
      room.settings.manual = manual
    }
  }

  setAgentKey(id, input) {
    const key = validateKey(input)
    requireRoom(key, '请输入完整的 OpenAI API Key。')
    this.agentKeys.set(id, key)
    this.agentPaused.delete(id)
  }

  addAgent(room, ownerId, payload) {
    requireRoom(room.stage === 'lobby', '请在等待房间里加入 Agent 席位。')
    requireRoom(room.players.length < this.mode(room).maxPlayers, '本桌已满。')
    const kind = payload.kind || 'external'
    requireRoom(['master', 'openai', 'jev', 'jev-local', 'external'].includes(kind), '请选择有效的 Agent 接入方式。')
    const label = { master: '大师 Agent', openai: 'OpenAI Agent', jev: 'Jev', 'jev-local': 'Jev', external: 'Agent' }[kind]
    let fallback = label
    for (let n = 2; room.players.some(member => member.name === fallback); n++) fallback = label + ' ' + n
    const name = cleanName(payload.name === undefined || payload.name === '' ? fallback : payload.name)
    requireRoom(!room.players.some(member => member.name === name), '这个昵称在房间内已有人使用。')
    const managed = kind === 'master' || kind === 'openai' || kind === 'jev-local'
    const chatMode = payload.chatMode ?? 'reply'
    requireRoom(CHAT_MODES.includes(chatMode), '请选择有效的聊天权限。')
    const seat = { id: randomUUID(), name, isAgent: true, isBot: false, difficulty: 'expert', characterId: null,
      agentOwnerId: ownerId, agentKind: kind, agentManaged: managed, agentChatMode: chatMode }
    if (!managed) seat.agentToken = randomBytes(32).toString('base64url')
    if (kind === 'openai') this.setAgentKey(seat.id, payload.apiKey)
    room.players.push(seat)
    try { this.commit(room) } catch (error) { this.agentKeys.delete(seat.id); throw error }
    const invite = kind === 'jev' ? this.issueJevInvite(room, seat) : {}
    return { room: room.code, playerId: seat.id, kind, ...invite, ...(seat.agentToken ? { agentToken: seat.agentToken } : {}) }
  }

  addBot(room, difficulty) {
    requireRoom(DIFFICULTIES.has(difficulty), '请选择一种机器人难度。')
    requireRoom(room.players.length < this.mode(room).maxPlayers, '本桌已满。')
    let number = 1
    while (room.players.some(player => player.name === '陪练 ' + number)) number++
    room.players.push({
      id: randomUUID(), name: '陪练 ' + number, isBot: true, difficulty, characterId: null,
    })
  }

  assignSelectionDuties(room) {
    const roles = rolesForSelection(room.settings.mode, room.players.length, randomInt(1, 0x100000000))
    room.selectionDuties = Object.fromEntries(room.players.map((player, index) => [player.id, { role: roles[index] }]))
  }

  selectionDuty(room, id) {
    if (room.settings.mode === DOUBLE) return room.doubleAssignments?.[id]
    if (room.auction?.landlordId) return { role: room.auction.landlordId === id ? 'landlord' : 'farmer' }
    return room.selectionDuties?.[id]
  }

  prepare(room) {
    const reason = this.startReason(room)
    requireRoom(!reason, reason)
    const characterIds = shuffled(this.catalog.characters.map(character => character.id))
    const double = room.settings.mode === DOUBLE
    const offerCount = double ? room.settings.doubleOfferCount ?? 5 : room.settings.offerCount
    requireRoom(characterIds.length >= room.players.length * offerCount, '可用的候选角色数量不足。')
    room.stage = 'select'
    room.offers = {}
    if (double) {
      const duties = doubleTeamAssignments(room.players.length, randomInt(1, 0x100000000))
      room.doubleAssignments = Object.fromEntries(room.players.map((player, index) => [player.id, duties[index]]))
    } else if (room.settings.mode !== 'landlord') this.assignSelectionDuties(room)
    for (const player of room.players) {
      const offers = characterIds.splice(0, offerCount)
      room.offers[player.id] = offers
      if (double && player.isBot) {
        const select = this.engine.chooseDoubleTeamLineup
        player.lineup = select?.(offers, { ...room.doubleAssignments[player.id], difficulty: player.difficulty }) || offers.slice(0, 2)
        player.characterId = player.lineup[0]
      } else player.characterId = player.isBot && room.settings.mode !== 'landlord' ? this.pickBotHero(room, player) : null
    }
    if (room.settings.mode === 'landlord') {
      const first = randomInt(room.players.length)
      const ids = room.players.map(player => player.id)
      room.auction = { order: [...ids.slice(first), ...ids.slice(0, first)], calls: [], points: 0, landlordId: null }
      room.stage = 'bid'
    }
  }

  pickBotHero(room, player) {
    const role = this.selectionDuty(room, player.id)?.role
    const select = this.engine.chooseTrainedBotHero || this.engine.chooseBotHero
    return select?.(room.offers[player.id], { mode: room.settings.mode, role, difficulty: player.difficulty }) || room.offers[player.id][0]
  }

  bid(room, id, points) {
    const auction = room.auction
    requireRoom(room.stage === 'bid' && auction?.order[auction.calls.length] === id, '当前没有轮到你叫分。')
    requireRoom(Number.isInteger(points) && (points === 0 || points > auction.points && points <= 3), '请选择不叫或高于当前叫分的分数。')
    if (recordBid(auction, id, points)) {
      room.stage = 'select'
      for (const player of room.players.filter(player => player.isBot)) player.characterId = this.pickBotHero(room, player)
    }
  }

  select(room, player, payload) {
    requireRoom(room.stage === 'select', '当前无须选将。')
    requireRoom(!player.characterId, '你已选定角色。')
    if (room.settings.mode === DOUBLE) {
      const ids = payload.lineup
      requireRoom(Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1] &&
        ids.every(id => room.offers[player.id]?.includes(id)), '请从自己的候选中选择两名不同角色，并确认出场顺序。')
      player.lineup = [...ids]
      player.characterId = ids[0]
    } else {
      requireRoom(room.offers[player.id]?.includes(payload.characterId), '请选择本局分给你的候选角色。')
      player.characterId = payload.characterId
    }
    this.beginIfReady(room)
  }

  beginIfReady(room) {
    if (room.players.some(player => !player.characterId)) return
    const players = room.players.map(({ id, name, isBot, difficulty, characterId, lineup }) => ({
      id, name, isBot, difficulty, characterId,
      ...this.selectionDuty(room, id),
      ...(room.settings.mode === DOUBLE ? { lineup } : {}),
    }))
    room.game = this.engine.createGame({
      players,
      mode: room.settings.mode,
      packs: room.settings.packs,
      seed: randomInt(1, 0x100000000), bid: room.auction?.points,
    })
    room.stage = 'playing'
    room.matchId = randomUUID()
    room.offers = {}
    room.manualActions = 0
    room.undo = null
    if (room.game.result) {
      room.stage = 'finished'
      room.records.push(createRecord(room, this.characterNames))
    }
  }

  resetLobby(room) {
    room.stage = 'lobby'
    delete room.auction
    delete room.doubleAssignments
    delete room.selectionDuties
    room.offers = {}
    room.game = null
    room.matchId = null
    room.manualActions = 0
    room.undo = null
    for (const player of room.players) {
      player.characterId = null
      delete player.lineup
    }
  }

  unseat(room, player, notice) {
    const id = player.id
    this.chatRates.delete(id)
    const isAgent = player.isAgent
    if (room.stage === 'playing') {
      delete player.isAgent
      delete player.agentToken
      delete player.agentKind
      delete player.agentManaged
      delete player.agentOwnerId
      delete player.agentChatMode
      delete player.agentChatSince
      delete player.agentChatTopics
      player.isBot = true
      player.difficulty = 'normal'
      delete player.token
      const combatant = room.game.players.find(member => member.id === id)
      if (combatant) Object.assign(combatant, { isBot: true, difficulty: 'normal' })
      room.undo = null
    } else {
      room.players = room.players.filter(member => member.id !== id)
      room.undo = null
      if (['bid', 'select'].includes(room.stage)) this.resetLobby(room)
    }
    if (room.hostId === id) {
      const humans = room.players.filter(member => !member.isBot && !member.isAgent)
      room.hostId = (humans.find(member => this.clients.has(member.id)) || humans[0])?.id || null
    }
    this.commit(room)
    this.agentKeys.delete(id)
    this.agentPaused.delete(id)
    this.agentPolls.delete(id)
    this.agentChatRequests.get(id)?.abort()
    clearTimeout(this.agentChatTimers.get(id))
    this.agentChatTimers.delete(id)
    this.agentChatNext.delete(id)
    for (const [key, invite] of this.agentInvites) if (invite.id === id) this.agentInvites.delete(key)
    this.notifyUnseated(id, notice)
    if (isAgent) for (const client of this.clients.get(id) || []) client.socket.disconnect(true)
  }

  act(current, id, action, revision) {
    requireRoom(action && typeof action === 'object' && !Array.isArray(action) && typeof action.type === 'string', '牌局操作无效。')
    requireRoom(revision === undefined || revision === current.revision, '牌局已有更新，请按当前提示操作。')
    if (action.type === 'force') {
      requireRoom(this.canReferee(current, id), '当前房间的设置未授予你手动裁定权限。')
      if (action.operation === 'undo') return this.undo(current, id, action.reason)
    }
    requireRoom(current.stage === 'playing', '当前没有进行中的对局。')
    const room = structuredClone(current)
    room.undo = current.settings.manual ? {
      game: structuredClone(current.game),
      manualActions: current.manualActions,
      recordCount: current.records.length,
    } : null
    try {
      this.engine.applyAction(room.game, id, action, {
        hostId: action.type === 'force' ? id : null,
      })
    } catch (error) {
      if (error.name === 'RuleError') throw new RoomError(error.message)
      throw error
    }
    if (action.type === 'force') room.manualActions++
    if (room.game.result) {
      room.stage = 'finished'
      room.records.push(createRecord(room, this.characterNames))
    }
    this.commit(room)
  }

  undo(current, id, reason) {
    requireRoom(current.undo, '没有可以撤销的操作。')
    requireRoom(reason === undefined || (typeof reason === 'string' && reason.length <= 100), '裁定备注最长 100 字。')
    const room = structuredClone(current)
    const previous = room.undo
    room.game = previous.game
    room.game.lastLogId = Math.max(room.game.lastLogId || 0, current.game.lastLogId || 0) + 1
    const host = room.players.find(player => player.id === id)
    room.game.log.push({
      id: room.game.lastLogId,
      type: 'manual',
      message: host.name + '撤销了上一项操作。' + (reason?.trim() ? ' 备注：' + reason.trim() : ''),
      actorId: id,
      time: new Date().toISOString(),
    })
    room.records.length = previous.recordCount
    room.manualActions = Math.max(previous.manualActions, current.manualActions) + 1
    room.stage = 'playing'
    room.undo = null
    this.commit(room)
  }

  automationSeat(room) {
    if (room.stage === 'select') {
      return room.players.find(player => !player.characterId && player.agentManaged) ||
        room.players.find(player => !player.characterId && player.isAgent && !this.clients.has(player.id))
    }
    const id = room.stage === 'bid' ? room.auction.order[room.auction.calls.length] :
      room.game.pending?.playerId || room.game.turn.playerId
    return room.players.find(player => player.id === id)
  }

  draftFor(room, actor) {
    const offers = room.offers[actor.id]
    if (room.settings.mode !== DOUBLE) return { characterId: this.pickBotHero(room, actor) }
    const select = this.engine.chooseDoubleTeamLineup
    return { lineup: select?.(offers, { ...this.selectionDuty(room, actor.id), difficulty: actor.difficulty }) || offers.slice(0, 2) }
  }

  automationDecision(room, actor) {
    const id = actor.id
    if (room.stage === 'bid') {
      const policy = this.engine.chooseTrainedBotBid || this.engine.chooseBotBid
      return { fallback: { points: policy?.(room.offers[id], room.auction.points, actor.difficulty) || 0 },
        choices: [0, ...[1, 2, 3].filter(points => points > room.auction.points)].map(points => ({ points })) }
    }
    if (room.stage === 'select') {
      const fallback = this.draftFor(room, actor)
      const offers = room.offers[id]
      const choices = room.settings.mode === DOUBLE ? offers.flatMap(first =>
        offers.filter(second => second !== first).map(second => ({ lineup: [first, second] }))) :
        offers.map(characterId => ({ characterId }))
      return { fallback, choices }
    }
    const policy = this.engine.chooseTrainedBotAction || this.engine.chooseBotAction
    const action = policy(room.game, id)
    if (!action) return { fallback: null, choices: [] }
    if (actor.agentKind !== 'openai' || !this.agentKeys.has(id) || this.agentPaused.has(id)) return { fallback: action, choices: [] }
    return { fallback: action, choices: decisionCandidates(room.game, id, this.engine.getLegalActions(room.game, id), action) }
  }

  scheduleBot(room) {
    clearTimeout(this.timers.get(room.code))
    this.timers.delete(room.code)
    const active = this.agentRequests.get(room.code)
    if (active && active.room !== room) active.controller.abort()
    if (this.closed || !room.hostId || !['bid', 'select', 'playing'].includes(room.stage)) return
    if (!room.players.some(player => !player.isBot && !player.isAgent && this.clients.has(player.id))) return
    if (active) return

    const actor = this.automationSeat(room)
    if (!actor || (!actor.isBot && !actor.agentManaged && this.clients.has(actor.id))) return
    const seen = this.agentPolls.get(actor.id)?.seen || this.offlineSince.get(actor.id) || Date.now()
    const delay = actor.isBot || actor.agentManaged ? this.botDelayMs :
      Math.max(this.botDelayMs, this.offlineDelayMs - (Date.now() - seen))
    const timer = setTimeout(() => {
      this.timers.delete(room.code)
      if (this.rooms.get(room.code) !== room) return
      if (!actor.isBot && !actor.agentManaged &&
          (this.clients.has(actor.id) || Date.now() - (this.agentPolls.get(actor.id)?.seen || 0) < this.offlineDelayMs)) {
        this.scheduleBot(room)
        return
      }
      this.automate(room, actor)
    }, delay)
    timer.unref()
    this.timers.set(room.code, timer)
  }

  async automate(room, actor) {
    const { id } = actor
    try {
      const { fallback, choices } = this.automationDecision(room, actor)
      if (!fallback) return
      let action = fallback
      const key = this.agentKeys.get(id)
      if (actor.agentKind === 'openai' && key && !this.agentPaused.has(id) && choices.length > 1) {
        const controller = new AbortController()
        this.agentRequests.set(room.code, { room, controller })
        try {
          const game = this.gameView(room, id)
          const context = agentContext(this.catalog, room, game, id, this.selectionDuty(room, id), modeFor(actor))
          const selected = await askOpenAI({ key, context, choices: agentChoices(this.catalog, game, choices),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(this.agentTimeoutMs)]),
            request: this.agentFetch, model: this.agentModel })
          if (selected.paused && this.agentKeys.get(id) === key) this.agentPaused.add(id)
          if (Number.isInteger(selected.index) && this.agentKeys.get(id) === key) action = choices[selected.index]
        } catch {
          // A timeout or unavailable provider leaves the local legal decision in place.
        } finally {
          this.agentRequests.delete(room.code)
        }
      }
      const current = this.rooms.get(room.code)
      if (this.closed) return
      if (current !== room) {
        if (current) this.scheduleBot(current)
        return
      }
      if (!actor.agentManaged && !actor.isBot && this.seatOnline(actor)) return
      if (room.stage === 'playing') this.act(room, id, action, room.revision)
      else {
        const next = structuredClone(room)
        if (room.stage === 'bid') this.bid(next, id, action.points)
        else this.select(next, next.players.find(member => member.id === id), action)
        this.commit(next)
      }
    } catch (error) {
      this.onError('房间 ' + room.code + ' 的 Agent 或陪练执行失败', error)
      for (const player of room.players) {
        for (const client of this.clients.get(player.id) || []) {
          client.socket.emit('notice', { message: '自动操作暂停。有裁定权限的玩家可继续处理牌局。' })
        }
      }
    }
  }

  close() {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const task of this.agentRequests.values()) task.controller.abort()
    this.agentRequests.clear()
    for (const timer of this.agentChatTimers.values()) clearTimeout(timer)
    this.agentChatTimers.clear()
    for (const controller of this.agentChatRequests.values()) controller.abort()
    this.agentChatRequests.clear()
    this.agentInvites.clear()
    this.agentKeys.clear()
  }
}

module.exports = { RoomService, RoomError }
