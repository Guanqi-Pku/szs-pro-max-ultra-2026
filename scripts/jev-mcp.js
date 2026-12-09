
const readline = require('node:readline')

const schemas = [
  { name: 'sanzhong_join', description: '用牌桌生成的一次性 Jev 邀请入座，返回规则、聊天权限、当前可用操作及牌局。',
    inputSchema: { type: 'object', properties: { invite: { type: 'string' } }, required: ['invite'], additionalProperties: false } },
  { name: 'sanzhong_pause', description: '停止当前 Jev MCP 连接及在线心跳。再次接入时使用新的邀请。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'sanzhong_state', description: '读取自己的牌局、相关技能、聊天、点名待回复消息和可选操作编号。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'sanzhong_choose', description: '按最近快照中 next.choices 的编号提交操作，携带同一个 next.revision。',
    inputSchema: { type: 'object', properties: { choice: { type: 'integer', minimum: 0 }, revision: { type: 'integer' } },
      required: ['choice', 'revision'], additionalProperties: false } },
  { name: 'sanzhong_chat', description: '在允许时向公共聊天发言。回复点名提问时传 room.agentChat.unanswered 中的消息 ID。',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 300 }, replyTo: { type: 'string' } },
      required: ['text'], additionalProperties: false } },
]
let server
try {
  const url = new URL(process.argv[2] || 'http://localhost:3000')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error()
  server = url.origin
} catch {
  console.error('用法: node scripts/jev-mcp.js http://localhost:3000')
  process.exit(1)
}

let room
let token
let heartbeat

function pause() {
  clearInterval(heartbeat)
  room = null
  token = null
}

function startPresence() {
  clearInterval(heartbeat)
  heartbeat = setInterval(() => {
    if (!room) return
    request('/api/agent/' + room + '/presence', {}).catch(error => { if (error.status === 401) pause() })
  }, 15_000)
  heartbeat.unref()
}

async function request(path, body) {
  const response = await fetch(server + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(8000), redirect: 'error',
  })
  const result = await response.json()
  if (!response.ok || !result.ok) {
    const error = Error(result.error || '牌桌请求暂未完成')
    error.status = response.status
    throw error
  }
  return result
}

async function toolCall(name, args) {
  if (name === 'sanzhong_join') {
    const { connection, ...snapshot } = await request('/api/agent/connect', { invite: args.invite })
    room = connection.room
    token = connection.agentToken
    startPresence()
    return snapshot
  }
  if (name === 'sanzhong_pause') { pause(); return { ok: true } }
  if (!room) throw Error('先用 sanzhong_join 输入一次性 Jev 邀请。')
  const base = '/api/agent/' + room
  if (name === 'sanzhong_state') return request(base + '/state')
  if (name === 'sanzhong_choose') return request(base + '/action', { choice: args.choice, revision: args.revision })
  if (name === 'sanzhong_chat') return request(base + '/action', { text: args.text, replyTo: args.replyTo })
  throw Error('未知工具')
}

function send(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...result }) + '\n')
}

const protocolVersions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async line => {
  let call
  try { call = JSON.parse(line) } catch { send(null, { error: { code: -32700, message: 'Invalid JSON' } }); return }
  if (!call || call.id === undefined) return
  const { id, method, params = {} } = call
  if (method === 'initialize') {
    const protocolVersion = protocolVersions.includes(params.protocolVersion) ? params.protocolVersion : protocolVersions[0]
    send(id, { result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'sanzhong-jev', version: '1.0.0' } } })
  } else if (method === 'tools/list') {
    send(id, { result: { tools: schemas } })
  } else if (method === 'tools/call') {
    try {
      const result = await toolCall(params.name, params.arguments || {})
      send(id, { result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })
    } catch (error) {
      send(id, { result: { isError: true, content: [{ type: 'text', text: error.message }] } })
    }
  } else if (method === 'ping') {
    send(id, { result: {} })
  } else send(id, { error: { code: -32601, message: 'Unsupported method' } })
})
