const fs = require('node:fs')
const path = require('node:path')
const { createGame, applyAction, getLegalActions, chooseBotAction, getCatalog } = require('../game')

const catalog = getCatalog()
const argumentsGiven = process.argv.slice(2)
const varied = argumentsGiven.includes('--varied')
const modes = varied
  ? [['identity', 3], ['identity', 10], ['teams', 6], ['free', 2], ['free', 10]]
  : [['duel', 2], ['teams', 4], ['identity', 5], ['free', 4]]
const seeds = [1, 48, 77, 673, 12345, 987654, 4294967295]
const difficulties = ['easy', 'normal', 'hard']
const allPacks = catalog.packs.map(pack => pack.id)
const [selectedCharacter, selectedSeed, stepsArgument] = argumentsGiven.filter(arg => arg !== '--varied')
const maxActions = Number(stepsArgument ?? (varied ? 5000 : 2500))

function inBounds(input, min, max) {
  return input === undefined || Number.isInteger(Number(input)) && Number(input) >= min && Number(input) <= max
}

if (!inBounds(selectedCharacter, 1, catalog.characters.length) ||
  !inBounds(selectedSeed, 0, seeds.length - 1) || !inBounds(stepsArgument, 1, Number.MAX_SAFE_INTEGER)) {
  console.error('node scripts/stress.js [角色序号 1–77] [预设种子序号 0–6] [每局最多操作数] [--varied]')
  process.exit(1)
}

function checkCards(state) {
  const zones = [
    state.deck, state.discard,
    ...state.players.flatMap(player => [player.hand, player.equipment, player.judgment, player.sideCards]),
  ]
  const ids = new Set()
  for (const zone of zones) {
    for (const card of zone) {
      if (!card.id || ids.has(card.id)) throw new Error('实体牌缺少编号或编号重复：' + card.id)
      ids.add(card.id)
    }
  }
}

const failures = []
const completedByCharacter = new Map()
const actionCounts = {}
let completed = 0
let totalActions = 0
let longestMatch = 0

for (const [index] of catalog.characters.entries()) {
  if (selectedCharacter !== undefined && index !== Number(selectedCharacter) - 1) continue
  for (const [variant, seed] of seeds.entries()) {
    if (selectedSeed !== undefined && variant !== Number(selectedSeed)) continue
    const [mode, count] = modes[(index + variant) % modes.length]
    const lineup = Array.from({ length: count }, (_, offset) =>
      catalog.characters[(index + offset * (13 + variant)) % catalog.characters.length].id)
    const players = lineup.map((characterId, offset) => ({
      id: 'seat-' + offset,
      name: '测试席 ' + (offset + 1),
      characterId,
      isBot: true,
      difficulty: difficulties[(index + variant + offset) % difficulties.length],
    }))
    const packs = variant % 3 === 1 ? ['core'] : allPacks
    const recent = []
    const acted = new Set()
    let state
    let steps = 0
    try {
      state = createGame({ players, mode, packs, seed })
      while (!state.result && steps < maxActions) {
        const actor = state.players.find(player => getLegalActions(state, player.id).length)
        if (!actor) throw new Error('没有可以行动的角色。')
        const action = chooseBotAction(state, actor.id)
        if (!action) throw new Error('陪练未生成操作。')
        steps++
        recent.push({ step: steps, turn: state.turn.number, actor: actor.characterId, action })
        if (recent.length > 10) recent.shift()
        actionCounts[action.type] = (actionCounts[action.type] || 0) + 1
        acted.add(actor.characterId)
        applyAction(state, actor.id, action)
        checkCards(state)
      }
      if (!state.result) throw new Error('达到最大操作数后仍未结算。')
      if (state.result.side !== 'draw' && !state.result.winnerIds.length) throw new Error('结算缺少获胜玩家。')
      for (const id of acted) completedByCharacter.set(id, (completedByCharacter.get(id) || 0) + 1)
      completed++
      totalActions += steps
      longestMatch = Math.max(longestMatch, steps)
    } catch (error) {
      const failure = {
        characterIndex: index + 1, variant, mode, seed, lineup, steps,
        turn: state?.turn, pending: state?.pending, recent, error: error.stack,
      }
      failures.push(failure)
      console.error(JSON.stringify(failure))
    }
  }
}

const overview = {
  completed, failed: failures.length, totalActions, longestMatch,
  charactersTookAction: completedByCharacter.size,
  fewestCompletedMatchesPerCharacter: completedByCharacter.size ? Math.min(...completedByCharacter.values()) : 0,
  modes, seeds, actionCounts,
}
const output = path.join(__dirname, '../runtime')
fs.mkdirSync(output, { recursive: true })
const reportName = varied ? 'stress-summary-varied-tables.json' : 'stress-summary.json'
fs.writeFileSync(path.join(output, reportName), JSON.stringify({ overview, failures }, null, 2))
console.log(JSON.stringify(overview))
process.exitCode = failures.length ? 1 : 0
