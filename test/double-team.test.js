const test = require('node:test')
const assert = require('node:assert/strict')
const { createGame, applyAction, getPlayerView, chooseDoubleTeamLineup, getCatalog, getLegalActions } = require('../game')
const { makeCard } = require('../game/cards')
const { doubleTeamAssignments } = require('../game/double-team')
const { rankTreeOptions } = require('../game/bots')

const players = [
  ['hero_041', 'hero_014', 'red', 'captain'],
  ['hero_007', 'hero_003', 'blue', 'deputy'],
  ['hero_013', 'hero_021', 'red', 'deputy'],
  ['hero_002', 'hero_016', 'blue', 'captain'],
].map(([characterId, second, team, role], index) => ({
  id: String(index), name: '席' + index, team, role, characterId, lineup: [characterId, second], difficulty: 'expert',
}))

function game() {
  return createGame({ mode: 'doubleTeams', seed: 'life-regression', players })
}

function loseLife(state, targetId, sourceId = '2') {
  applyAction(state, '0', { type: 'force', operation: 'damage', amount: 12, targetId, sourceId }, { hostId: '0' })
  for (let i = 0; state.pending && i < 60; i++) {
    if (!getLegalActions(state, state.pending.playerId).some(a => a.type === 'pass')) break
    applyAction(state, state.pending.playerId, { type: 'pass' })
  }
}

test('四人与六人各有两方、每方恰一主将，默认陪练从五名中选两名并排序', () => {
  for (const count of [4, 6]) {
    const duties = doubleTeamAssignments(count, 20261208)
    for (const team of ['red', 'blue']) {
      assert.equal(duties.filter(p => p.team === team).length, count / 2)
      assert.equal(duties.filter(p => p.team === team && p.role === 'captain').length, 1)
    }
  }
  const offers = getCatalog().characters.slice(11, 16).map(p => p.id)
  const order = chooseDoubleTeamLineup(offers, { role: 'captain', difficulty: 'expert' })
  assert.equal(new Set(order).size, 2)
  assert.ok(order.every(id => offers.includes(id)))
  assert.throws(() => createGame({ mode: 'doubleTeams', players: players.map(p => ({ ...p, lineup: [p.characterId] })) }))
})

test('第一命只展示自己的阵营和副将备选，公开身份只在换命后出现', () => {
  const state = game()
  const before = getPlayerView(state, '2')
  assert.deepEqual(before.players.map(p => [p.role, p.team]), [[null, null], [null, null], ['deputy', 'red'], [null, null]])
  assert.equal(before.players[0].lineup, undefined)
  assert.deepEqual(before.players[2].lineup, ['hero_013', 'hero_021'])
  loseLife(state, '0')
  const next = getPlayerView(state, '2').players[0]
  assert.equal(next.role, 'captain')
  assert.equal(next.team, 'red')
  assert.equal(next.life, 2)
  assert.equal(next.characterId, 'hero_014')
  assert.equal(state.result, null)
})

test('换命弃掉手牌、装备、判定和角色旁牌，重置上一命状态并结束旧回合', () => {
  const state = game()
  const captain = state.players[0]
  const cards = [
    makeCard('dodge', 'history-hand', 'club', '2'), makeCard('warAxe', 'history-gear', 'diamond', '8'),
    makeCard('skipDraw', 'history-delay', 'club', '5'), makeCard('heal', 'history-side', 'heart', 'A'),
  ]
  const [hand, weapon, delay, removed] = cards
  hand.originalFace = { suit: 'spade', rank: 'Q' }
  Object.assign(captain, { hand: [hand], equipment: [weapon], judgment: [delay], sideCards: [{ ...removed, physicallyRemoved: true }],
    markers: { unusedMark: 2 }, linked: true, flipped: true })
  loseLife(state, '0')
  const changed = state.log.find(e => e.type === 'lifeChange')
  assert.deepEqual(changed.cards.map(c => c.id), cards.map(c => c.id))
  assert.ok(cards.every(card => state.discard.some(c => c.id === card.id && !c.physicallyRemoved)))
  assert.equal(state.discard.find(c => c.id === hand.id).rank, 'Q')
  assert.equal(captain.hand.length, 4)
  assert.equal(captain.flags.ghost, undefined)
  assert.equal(captain.markers.unusedMark, undefined)
  assert.equal(captain.linked, false)
  assert.equal(captain.flipped, false)
  assert.equal(state.turn.playerId, '1')
})

test('副将失去两条命不终局，对方主将第二命阵亡时立即结算同阵营胜利', () => {
  const state = game()
  loseLife(state, '1')
  loseLife(state, '1')
  assert.equal(state.players[1].alive, false)
  assert.equal(state.result, null)
  loseLife(state, '3')
  assert.equal(state.players[3].life, 2)
  assert.equal(state.result, null)
  loseLife(state, '3')
  assert.equal(state.result.side, 'red')
  assert.deepEqual(state.result.winnerIds, ['0', '2'])
})

test('双命大师的候选对尚未公开的阵营和主副将安排保持一致', () => {
  const state = game()
  const id = state.pending?.playerId || state.turn.playerId
  const baseline = rankTreeOptions(state, id)
  const hidden = state.players.filter(p => p.id !== id)
  const traits = hidden.map(p => [p.team, p.role])
  hidden.forEach((p, index) => { [p.team, p.role] = traits[(index + 1) % traits.length] })
  assert.deepEqual(rankTreeOptions(state, id), baseline)
})

test('同样可以出杀时对已明置的敌方第二命主将优先集火', () => {
  const state = game()
  state.pending = null
  state.turn.phase = 'play'
  state.players[0].hand = [makeCard('attack', 'target-test', 'spade', '7')]
  for (const peer of [state.players[1], state.players[3]]) {
    Object.assign(peer, { life: 2, hp: 1, hand: [], equipment: [], characterId: 'hero_041' })
  }
  const ranked = rankTreeOptions(state, '0')
  assert.ok(ranked.legal.some(action => action.targetIds?.[0] === '1'))
  assert.deepEqual(ranked.base.targetIds, ['3'])
})

test('狂暴导致另一席换命后，结清延迟的主将阵亡并正常终局', () => {
  const catalog = getCatalog().characters
  const roster = Array.from({ length: 4 }, (_, i) => ({
    id: String(i), name: String(i), characterId: catalog[i + 10].id,
    lineup: [catalog[i + 10].id, catalog[i + 38].id], difficulty: 'expert',
  }))
  const state = createGame({ mode: 'doubleTeams', players: roster, seed: 'smoke37', simulation: true })
  const { evaluateTrainedBotTurn } = require('../game/trained-bots')
  for (let i = 0; !state.result && i < 500; i++) {
    const actor = state.pending?.playerId || state.turn.playerId
    const { action, legal } = evaluateTrainedBotTurn(state, actor)
    applyAction(state, actor, action, { legalOptions: legal })
  }
  assert.equal(state.result?.side, 'red')
  assert.deepEqual(state.result.winnerIds, ['1', '3'])
})
