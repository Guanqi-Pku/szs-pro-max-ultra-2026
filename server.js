const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const express = require('express')
const { Server } = require('socket.io')
const { AGENT_RULES, relevantHeroes, quickOptions, agentChoices } = require('./room/agent')
const { RoomService, RoomError } = require('./room/service')

const DEFAULT_DATA_DIR = path.join(__dirname, 'runtime', 'rooms')
const COMMANDS = [
  'room:create', 'room:join', 'room:leave', 'room:configure',
  'room:addBot', 'room:removeBot', 'room:kick', 'room:start', 'room:select',
  'room:cancelStart', 'room:bid', 'room:reset', 'room:chat', 'room:addAgent', 'room:revokeAgent', 'room:updateAgentKey', 'room:agentChat', 'room:jevInvite', 'game:act', 'game:export',
]

function normalizePublicOrigin(value) {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin
  } catch {}
  return null
}

function lanAddress() {
  const interfaces = Object.entries(os.networkInterfaces()).filter(([name]) => (
    !/virtual|vEthernet|Hyper-V|loopback|wsl|VMware|VirtualBox|docker|tailscale|tun/i.test(name)
  ))
  return interfaces.flatMap(([, addresses]) => addresses).find(address => (
    address.family === 'IPv4' && !address.internal
    && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address.address)
  ))?.address || null
}

function createServer(options = {}) {
  const game = options.engine ?? require('./game')
  const app = express()
  const httpServer = http.createServer(app)
  const publicOrigin = normalizePublicOrigin(options.publicOrigin ?? process.env.PUBLIC_ORIGIN)
  const onError = options.onError || console.error
  const roomService = new RoomService(game, {
    ...options,
    dataDir: options.dataDir === undefined ? process.env.SZS_DATA_DIR || DEFAULT_DATA_DIR : options.dataDir,
  })
  const io = new Server(httpServer, {
    maxHttpBufferSize: 24 * 1024,
    perMessageDeflate: false,
    allowRequest(request, callback) {
      const origin = request.headers.origin
      if (!origin) return callback(null, true)
      let sameOrigin = false
      try {
        const url = new URL(origin)
        sameOrigin = url.host === request.headers.host || url.origin === publicOrigin
      } catch {}
      callback(null, sameOrigin)
    },
  })

  function origins(request) {
    const host = request.headers.host || ''
    const localBrowser = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
    const address = localBrowser ? lanAddress() : null
    const listeningPort = httpServer.address()?.port
    let shareOrigin = publicOrigin
    if (localBrowser && !shareOrigin && options.publicUrlFile) {
      try {
        shareOrigin = normalizePublicOrigin(fs.readFileSync(options.publicUrlFile, 'utf8').trim())
      } catch {}
    }
    return {
      shareOrigin,
      lanOrigin: address && listeningPort ? 'http://' + address + ':' + listeningPort : null,
    }
  }

  app.disable('x-powered-by')
  app.use((request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'same-origin')
    response.setHeader('X-Frame-Options', 'DENY')
    next()
  })
  app.get('/healthz', (request, response) => response.json({ status: 'ok' }))
  app.get('/api/catalog', (request, response) => response.json(roomService.catalog))
  app.get('/api/share', (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.json(origins(request))
  })
  app.get('/api/agent/rules', (request, response) => response.json({ rules: AGENT_RULES, catalog: '/api/catalog' }))
  function agentApi(handler) {
    return (request, response) => {
      response.setHeader('Cache-Control', 'no-store')
      try {
        const token = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/i)?.[1]
        if (!roomService.agentSeat({ room: request.params.code, agentToken: token })) {
          return response.status(401).json({ ok: false, error: 'Agent 席位凭证无效或已撤销。' })
        }
        const client = roomService.agentHttpClient(request.params.code, token)
        return handler(request, response, client)
      } catch (error) {
        if (error instanceof RoomError) return response.status(400).json({ ok: false, error: error.message })
        onError('Agent 请求处理失败', error)
        return response.status(500).json({ ok: false, error: '操作暂未完成，请稍后再试。' })
      }
    }
  }
  function agentSnapshot(client) {
    const { id } = client.session
    const view = roomService.stateView(client.room, id)
    const heroes = relevantHeroes(roomService.catalog, client.room, view.game, id)
    const next = quickOptions(view, id)
    return { ok: true, playerId: id, ...view, guide: { heroes },
      next: { event: next.event, revision: view.room.revision, choices: agentChoices(roomService.catalog, view.game, next.choices) } }
  }

  app.post('/api/agent/connect', express.json({ limit: '2kb' }), (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    try {
      const { client, agentToken } = roomService.claimJevInvite(request.body?.invite)
      const code = client.room.code
      return response.json({ connection: { room: code, agentToken, state: '/api/agent/' + code + '/state',
        action: '/api/agent/' + code + '/action' }, rules: AGENT_RULES, ...agentSnapshot(client) })
    } catch (error) {
      if (error instanceof RoomError) return response.status(400).json({ ok: false, error: error.message })
      onError('Jev 邀请处理失败', error)
      return response.status(500).json({ ok: false, error: '暂时无法领取邀请。' })
    }
  })
  app.post('/api/agent/:code/presence', agentApi((request, response) => response.json({ ok: true })))
  app.get('/api/agent/:code/state', agentApi((request, response, client) => response.json(agentSnapshot(client))))
  app.post('/api/agent/:code/action', express.json({ limit: '24kb' }), agentApi((request, response, client) => {
    const body = request.body || {}
    let { event, payload } = body
    if (Object.hasOwn(body, 'choice')) {
      const { choice, revision } = body
      if (!Number.isInteger(revision) || revision !== client.room.revision) {
        return response.status(409).json({ ok: false, error: '牌局已更新，请从新快照重新选择。' })
      }
      const next = quickOptions(roomService.stateView(client.room, client.session.id), client.session.id)
      if (!Number.isInteger(choice) || !next.choices[choice]) {
        return response.status(400).json({ ok: false, error: '请选择 next.choices 里的操作编号。' })
      }
      event = next.event
      payload = event === 'game:act' ? { action: next.choices[choice], revision } : { ...next.choices[choice], revision }
    } else if (Object.hasOwn(body, 'text')) {
      event = 'room:chat'
      payload = { text: body.text, replyTo: body.replyTo }
    }
    if (!['room:bid', 'room:select', 'room:chat', 'game:act'].includes(event)) {
      return response.status(400).json({ ok: false, error: '请提交 Agent 席位可用的事件、操作编号或聊天内容。' })
    }
    const result = roomService.dispatch(client, event, payload)
    return response.json({ ok: true, ...(event === 'room:chat' ? { message: result } : {}) })
  }))
  app.use(express.static(path.join(__dirname, 'public')))

  io.use((socket, next) => {
    const auth = socket.handshake.auth || {}
    if (auth.agentToken !== undefined && !roomService.agentSeat(auth)) return next(new Error('Agent 席位凭证无效或已撤销。'))
    next()
  })

  io.on('connection', socket => {
    const client = roomService.attach(socket, () => origins(socket.request))
    if (!client) return
    let started = 0
    let used = 0
    for (const event of COMMANDS) {
      socket.on(event, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : value => {
          if (!value.ok) socket.emit('notice', { message: value.error })
        }
        const now = Date.now()
        if (now - started >= 1000) {
          started = now
          used = 0
        }
        if (++used > 45) return reply({ ok: false, error: '操作过快，请稍候再试。' })
        try {
          const data = roomService.dispatch(client, event, payload)
          reply({ ok: true, data })
        } catch (error) {
          if (error instanceof RoomError) return reply({ ok: false, error: error.message })
          onError('处理 ' + event + ' 时失败', error)
          reply({ ok: false, error: '操作暂未完成，请稍后再试。' })
        }
      })
    }
    socket.on('disconnect', () => roomService.detach(client))
  })

  return {
    app,
    httpServer,
    io,
    close: () => {
      roomService.close()
      return new Promise(resolve => io.close(resolve))
    },
  }
}

if (require.main === module) {
  const instance = createServer({ publicUrlFile: process.env.SZS_PUBLIC_URL_FILE })
  const port = Number(process.env.PORT || 3000)
  instance.httpServer.listen(port, process.env.HOST || '0.0.0.0', () => {
    const actualPort = instance.httpServer.address().port
    console.log('三中杀已准备好 · http://localhost:' + actualPort)
    if (process.send) process.send({ port: actualPort })
  })
  const stop = () => instance.close().then(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  if (process.send) process.on('disconnect', stop)
}

module.exports = { createServer }
