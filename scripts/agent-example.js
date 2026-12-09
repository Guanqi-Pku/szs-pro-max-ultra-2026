const { readFileSync } = require('node:fs')
const { io } = require('socket.io-client')

if (!process.argv[2]) {
  console.error('用法: node scripts/agent-example.js path/to/agent-config.json')
  process.exit(1)
}

const { server, room: code, agentToken } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const socket = io(server, { auth: { room: code, agentToken } })
let playerId
let lastDecision = ''

socket.on('session', session => { playerId = session.playerId })
socket.on('notice', notice => console.error(notice.message))
socket.on('connect_error', error => console.error(error.message))
socket.on('disconnect', () => { lastDecision = '' })

function decide(room, game) {
  const seat = room.players.find(player => player.id === playerId)
  if (room.stage === 'bid' && room.auction.actorId === playerId) {
    return ['room:bid', { points: 0, revision: room.revision }]
  }
  if (room.stage === 'select' && !seat?.ready && room.choices.length) {
    const selection = room.settings.mode === 'doubleTeams'
      ? { lineup: room.choices.slice(0, 2) } : { characterId: room.choices[0] }
    return ['room:select', selection]
  }
  if (room.stage !== 'playing' || !game?.legalActions.length) return null
  const action = game.legalActions.find(item => ['play', 'respond', 'discard'].includes(item.type)) ||
    game.legalActions.find(item => ['end', 'pass'].includes(item.type)) || game.legalActions[0]
  return ['game:act', { action, revision: room.revision }]
}

socket.on('state', async ({ room, game }) => {
  if (!room || !playerId) return
  const command = decide(room, game)
  const key = room.code + ':' + room.revision
  if (!command || key === lastDecision) return
  lastDecision = key
  try {
    const result = await socket.timeout(8000).emitWithAck(...command)
    if (!result.ok) console.error(result.error)
  } catch (error) {
    console.error(error.message)
  }
})
