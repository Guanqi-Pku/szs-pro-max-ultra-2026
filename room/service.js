const { randomBytes, randomInt, randomUUID } = require('node:crypto')
const { createRoomStorage } = require('./storage')
const { createRecord, exportRecords } = require('./records')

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
    this.timers = new Map()
    this.closed = false

    for (const room of this.storage.load()) {
      this.rooms.set(room.code, room)
      for (const player of room.players) {
        if (player.isBot) continue
        this.membership.set(player.id, room.code)
        this.sessions.set(player.token, { id: player.id, touchedAt: Date.now() })
        this.offlineSince.set(player.id, Date.now())
      }
    }
  }

  attach(socket, previewOrigins) {
    const token = socket.handshake.auth?.token
    let session = typeof token === 'string' && this.sessions.get(token)
    if (!session) {
      const now = Date.now()
      for (const [key, inactive] of this.sessions) {
        if (!this.membership.has(inactive.id) && !this.clients.has(inactive.id)
          && now - inactive.touchedAt > SESSION_GRACE_MS) this.sessions.delete(key)
      }
      session = { id: randomUUID(), token: randomBytes(32).toString('base64url'), touchedAt: now }
      this.sessions.set(session.token, session)
    } else if (!session.token) {
      session.token = token
    }
    session.touchedAt = Date.now()
    const client = { socket, previewOrigins, session }
    const connections = this.clients.get(session.id) || new Set()
    connections.add(client)
    this.clients.set(session.id, connections)
    this.offlineSince.delete(session.id)

    socket.emit('session', { token: session.token, playerId: session.id })
    const room = this.roomFor(session.id)
    if (room) this.broadcast(room)
    else this.push(client, null)
    return client
  }

  detach(client) {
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
    if (room.players.some(player => !player.isBot && !this.clients.has(player.id))) {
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
    const id = client.session.id
    const startReason = this.startReason(room)
    const view = {
      code: room.code,
      revision: room.revision,
      stage: room.stage,
      hostId: room.hostId,
      settings: room.settings,
      players: room.players.map(player => ({
        id: player.id,
        name: player.name,
        isBot: player.isBot,
        difficulty: player.difficulty,
        connected: player.isBot || this.clients.has(player.id),
        ready: Boolean(player.characterId),
        characterId: room.stage === 'select' && player.id !== id ? null : player.characterId,
      })),
      choices: room.stage === 'select' ? room.offers[id] || [] : [],
      canStart: !startReason && room.hostId === id,
      startReason,
      recordCount: room.records.length,
      canUndo: room.hostId === id && room.settings.manual && Boolean(room.undo),
      ...client.previewOrigins(),
    }
    const game = preparedGameView ?? this.gameView(room, id)
    client.socket.emit('state', { room: view, game })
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
    if (event === 'room:create') return this.create(session, current, payload)
    if (event === 'room:join') return this.join(session, current, payload)
    requireRoom(current, '请先加入一个房间。')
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
    if (event === 'room:select') {
      requireRoom(room.stage === 'select', '当前无须选将。')
      requireRoom(!player.characterId, '你已选定角色。')
      requireRoom(room.offers[player.id]?.includes(payload.characterId), '请选择本局分给你的候选角色。')
      player.characterId = payload.characterId
      this.beginIfReady(room)
      this.commit(room)
      return
    }

    requireRoom(room.hostId === session.id, '只有房主可以执行此操作。')
    if (event === 'room:reset') {
      requireRoom(room.stage === 'finished', '当前对局尚未结束。')
      this.resetLobby(room)
    } else if (event === 'room:kick') {
      requireRoom(room.stage === 'lobby' || room.stage === 'select' || room.stage === 'finished', '请在对局外移除玩家。')
      const target = room.players.find(member => member.id === payload.playerId)
      requireRoom(target && !target.isBot && target.id !== session.id, '请选择其他真人玩家。')
      return this.unseat(room, target, '房主已将你移出房间。')
    } else if (event === 'room:cancelStart') {
      requireRoom(room.stage === 'select', '当前没有待开始的对局。')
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
        manual: true,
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
    const { mode, packs, offerCount, manual } = payload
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
    if (manual !== undefined) {
      requireRoom(typeof manual === 'boolean', '手动裁定设置无效。')
      room.settings.manual = manual
    }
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

  prepare(room) {
    const reason = this.startReason(room)
    requireRoom(!reason, reason)
    const characterIds = shuffled(this.catalog.characters.map(character => character.id))
    const offerCount = room.settings.offerCount
    requireRoom(characterIds.length >= room.players.length * offerCount, '可用的候选角色数量不足。')
    room.stage = 'select'
    room.offers = {}
    for (const player of room.players) {
      const offers = characterIds.splice(0, offerCount)
      room.offers[player.id] = offers
      player.characterId = player.isBot ? offers[0] : null
    }
  }

  beginIfReady(room) {
    if (room.players.some(player => !player.characterId)) return
    const players = room.players.map(({ id, name, isBot, difficulty, characterId }) => ({
      id, name, isBot, difficulty, characterId,
    }))
    room.game = this.engine.createGame({
      players,
      mode: room.settings.mode,
      packs: room.settings.packs,
      seed: randomInt(1, 0x100000000),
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
    room.offers = {}
    room.game = null
    room.matchId = null
    room.manualActions = 0
    room.undo = null
    for (const player of room.players) player.characterId = null
  }

  unseat(room, player, notice) {
    const id = player.id
    if (room.stage === 'playing') {
      player.isBot = true
      player.difficulty = 'normal'
      delete player.token
      const combatant = room.game.players.find(member => member.id === id)
      if (combatant) Object.assign(combatant, { isBot: true, difficulty: 'normal' })
      room.undo = null
    } else {
      room.players = room.players.filter(member => member.id !== id)
      room.undo = null
      if (room.stage === 'select') this.resetLobby(room)
    }
    if (room.hostId === id) {
      const humans = room.players.filter(member => !member.isBot)
      room.hostId = (humans.find(member => this.clients.has(member.id)) || humans[0])?.id || null
    }
    this.commit(room)
    this.notifyUnseated(id, notice)
  }

  act(current, id, action, revision) {
    requireRoom(action && typeof action === 'object' && !Array.isArray(action) && typeof action.type === 'string', '牌局操作无效。')
    requireRoom(revision === undefined || revision === current.revision, '牌局已有更新，请按当前提示操作。')
    if (action.type === 'force') {
      requireRoom(current.settings.manual && current.hostId === id, '本桌的手动裁定仅在房主开启后可用。')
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
        hostId: room.settings.manual ? room.hostId : null,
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

  scheduleBot(room) {
    clearTimeout(this.timers.get(room.code))
    this.timers.delete(room.code)
    if (this.closed || !room.hostId || room.stage !== 'playing') return
    if (!room.players.some(player => !player.isBot && this.clients.has(player.id))) return

    const actorId = room.game.pending?.playerId || room.game.turn.playerId
    const actor = room.players.find(player => player.id === actorId)
    if (!actor || (!actor.isBot && this.clients.has(actor.id))) return
    const offlineTime = Date.now() - (this.offlineSince.get(actorId) || Date.now())
    const delay = actor.isBot ? this.botDelayMs : Math.max(this.botDelayMs, this.offlineDelayMs - offlineTime)
    const timer = setTimeout(() => {
      this.timers.delete(room.code)
      const current = this.rooms.get(room.code)
      if (current !== room || (!actor.isBot && this.clients.has(actor.id))) return
      try {
        const action = this.engine.chooseBotAction(current.game, actorId)
        if (action) this.act(current, actorId, action)
      } catch (error) {
        this.onError('房间 ' + room.code + ' 的机器人执行失败', error)
        for (const player of room.players) {
          for (const client of this.clients.get(player.id) || []) {
            client.socket.emit('notice', { message: '陪练暂停。房主可以用手动裁定继续对局。' })
          }
        }
      }
    }, delay)
    timer.unref()
    this.timers.set(room.code, timer)
  }

  close() {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}

module.exports = { RoomService, RoomError }
