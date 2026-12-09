const assert = require('node:assert/strict')
const test = require('node:test')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createGame, applyAction, getLegalActions, getPlayerView } = require('../game')
const { buildDeck, makeCard, rulesCardName, isRed } = require('../game/cards')

const card = (kind, id, suit = 'heart') => makeCard(kind, id, suit, '5')
const game = (heroes, mode = 'duel') => createGame({ mode, seed: 7,
  players: heroes.map((characterId, index) => ({ id: String(index), name: '玩家' + index, characterId })) })

function choice(state, id, predicate) {
  const legal = getLegalActions(state, id)
  const action = legal.find(predicate)
  assert.ok(action, JSON.stringify({ pending: state.pending?.prompt, legal }))
  return applyAction(state, id, action)
}

test('默认实牌与 CSV 逐张相同，实体坐骑保留原名，开局不共享牌对象', () => {
  const expected = readFileSync(join(__dirname, '../data/cards.csv'), 'utf8').trim().split(/\r?\n/).slice(1)
    .map(row => row.split(',').slice(0, 4))
  const packs = ['core', 'storm', 'equipment']
  const deck = buildDeck(packs)
  assert.deepEqual(deck.map(item => [item.id, rulesCardName(item), item.suit, item.rank]), expected)
  assert.equal(deck.length, 160)
  assert.ok(deck.filter(item => ['heal', 'drawTwo'].includes(item.kind)).every(isRed))
  deck[0].rank = 'X'
  assert.equal(buildDeck(packs)[0].rank, expected[0][3])
})

test('致命伤害的巧克力可先摸到桃，结算后才开放救援，并保留智顶窗口', () => {
  const state = game(['hero_041', 'hero_006'])
  const [source, target] = state.players
  source.hand = [card('attack', 'attack')]
  target.hand = []
  target.hp = 1
  target.extraSkills = ['hero_029:智顶']
  state.deck.push(card('dodge', 'chocolate-dodge'), card('heal', 'chocolate-peach'))
  choice(state, source.id, action => action.cardId === 'attack')
  choice(state, target.id, action => action.type === 'pass')
  assert.equal(state.pending.skillId, 'hero_029:智顶')
  assert.equal(target.hp, 0)
  assert.ok(!state.log.some(entry => entry.type === 'dying'))
  choice(state, target.id, action => action.type === 'pass')
  assert.equal(state.pending.skillId, 'hero_006:巧克力')
  choice(state, target.id, action => action.type === 'skill')
  while (state.pending?.skillId === 'hero_006:巧克力') choice(state, target.id, action => action.type === 'pass')
  assert.equal(state.pending.kind, 'rescue')
  choice(state, source.id, action => action.type === 'pass')
  choice(state, target.id, action => action.cardId === 'chocolate-peach')
  assert.equal(target.hp, 1)
  assert.equal(state.log.filter(entry => entry.type === 'dying').length, 1)
})

test('伤害来源的胜利可在目标进入濒死之前回复体力', () => {
  const state = game(['hero_042', 'hero_041'])
  const [source, target] = state.players
  source.hp = target.hp = 1
  source.hand = [card('duel', 'duel')]
  target.hand = []
  choice(state, source.id, action => action.cardId === 'duel')
  choice(state, target.id, action => action.type === 'pass')
  assert.equal(state.pending.skillId, 'hero_042:胜利')
  choice(state, source.id, action => action.type === 'skill')
  const logs = state.log.slice(-8)
  assert.ok(logs.findIndex(entry => entry.type === 'heal') < logs.findIndex(entry => entry.type === 'dying'))
})

test('角色旁按技能给出张数，只有理财和发型各自的牌堆顶向其他座位公开', () => {
  const state = game(['hero_041', 'hero_007'])
  const [owner, other] = state.players
  owner.sideCards = [
    { ...card('attack', 'fund-down'), funds: true, public: true },
    { ...card('dodge', 'hair-down'), hair: true, public: true },
    { ...card('drawTwo', 'fund-top'), funds: true },
    { ...card('heal', 'hair-top'), hair: true },
    { ...card('heal', 'hidden-poison'), poison: true, hidden: true },
    { ...card('skipPlay', 'study'), study: true, public: true },
    { ...card('attack', 'owner-only'), urge: true },
  ]
  const visible = getPlayerView(state, other.id).players[0]
  const self = getPlayerView(state, owner.id).players[0]
  assert.deepEqual(visible.sidePiles.map(p => [p.id, p.count, p.faceUp, p.cards.map(item => item.id)]), [
    ['funds', 2, 1, ['fund-top']], ['hair', 2, 1, ['hair-top']], ['poison', 1, 0, []],
    ['study', 1, 1, ['study']], ['urge', 1, 0, []],
  ])
  assert.ok(self.sideCards.some(item => item.id === 'owner-only'))
  assert.doesNotMatch(JSON.stringify(visible), /fund-down|hair-down|hidden-poison|owner-only/)
})

test('丈八蛇矛指定两张材料、仁王盾免疫黑色杀、寒冰剑依次弃两张且防止伤害', () => {
  const state = game(['hero_041', 'hero_007'])
  const [source, target] = state.players
  source.equipment = [card('spear', 'spear')]
  source.hand = [card('heal', 'material-1', 'spade'), card('heal', 'material-2', 'club')]
  target.equipment = [card('blackShield', 'blackShield')]
  target.hand = []
  const hp = target.hp
  choice(state, source.id, action => action.equipment === 'spear')
  assert.equal(target.hp, hp)
  assert.ok(!state.pending)
  assert.equal(state.discard.filter(item => item.id.startsWith('material')).length, 2)
  source.equipment = [card('iceSword', 'sword')]
  source.hand = [card('attack', 'ice-kill')]
  state.turn.attacks = 0
  target.hand = [card('heal', 'discarded-hand')]
  choice(state, source.id, action => action.cardId === 'ice-kill')
  choice(state, target.id, action => action.type === 'pass')
  choice(state, source.id, action => action.value === 'hand')
  choice(state, source.id, action => action.cardId === 'blackShield')
  assert.equal(target.hp, hp)
  assert.deepEqual(target.hand, [])
  assert.deepEqual(target.equipment, [])
})

test('借刀杀人的两个目标有顺序，持武器者可出杀或移交武器', () => {
  const state = game(['hero_041', 'hero_007', 'hero_002'], 'free')
  const [source, holder, victim] = state.players
  const weapon = card('fan', 'fan')
  source.hand = [card('collateral', 'borrow')]
  holder.hand = [card('attack', 'forced')]
  holder.equipment = [weapon]
  victim.hand = []
  assert.throws(() => applyAction(state, source.id, { type: 'play', cardId: 'borrow', targetIds: [victim.id, holder.id] }))
  choice(state, source.id, action => action.targetIds?.join() === [holder.id, victim.id].join())
  choice(state, holder.id, action => action.as === 'fireAttack')
  assert.equal(state.pending.playerId, victim.id)
  assert.equal(state.pending.effect.sourceId, holder.id)
  assert.equal(state.pending.effect.element, 'fire')
  choice(state, victim.id, action => action.type === 'pass')
  assert.equal(victim.hp, victim.maxHp - 1)
  assert.ok(holder.equipment.includes(weapon))
  source.hand = [card('collateral', 'borrow-again')]
  choice(state, source.id, action => action.targetIds?.join() === [holder.id, victim.id].join())
  assert.ok(source.hand.includes(weapon))
  assert.equal(holder.equipment.length, 0)
})

test('反咬先于濒死结算，红桃判定正好回到一点体力', () => {
  const state = game(['hero_041', 'hero_017'])
  const [source, target] = state.players
  source.hand = [card('attack', 'lethal')]
  target.hand = []
  target.hp = 1
  state.deck.push(card('drawTwo', 'verdict'))
  choice(state, source.id, action => action.cardId === 'lethal')
  choice(state, target.id, action => action.type === 'pass')
  choice(state, target.id, action => action.skillId === 'hero_017:反咬')
  assert.equal(target.hp, 1)
  assert.equal(state.pending, null)
  assert.equal(state.log.some(entry => entry.type === 'dying'), false)
})

test('隐忍先屯本次掉血牌，再觉醒取回，致命一伤只屯一次', () => {
  const state = game(['hero_041', 'hero_056'])
  const [source, target] = state.players
  source.hand = [card('attack', 'hit')]
  target.hand = []
  target.hp = 1
  target.flipped = true
  state.deck.push(card('heal', 'store-once'))
  choice(state, source.id, action => action.cardId === 'hit')
  choice(state, target.id, action => action.type === 'pass')
  assert.equal(target.hp, 1)
  assert.equal(target.flags.awoken, true)
  assert.deepEqual(target.hand.map(item => item.id), ['store-once'])
  assert.equal(target.sideCards.length, 0)
})

test('方天画戟最后一张杀可以选三名角色，手中仍有其他牌时恢复单目标', () => {
  const state = game(['hero_041', 'hero_002', 'hero_007', 'hero_014'], 'free')
  const [source] = state.players
  source.equipment = [card('halberd', 'halberd')]
  source.hand = [card('attack', 'last-slash')]
  assert.ok(getLegalActions(state, source.id).some(action => action.targetIds?.length === 3))
  source.hand.push(card('heal', 'keep'))
  assert.ok(getLegalActions(state, source.id).filter(action => action.cardId === 'last-slash')
    .every(action => action.targetIds.length === 1))
})

test('青龙偃月刀可在闪后继续对同一目标出杀，麒麟弓在伤害后只允许弃坐骑', () => {
  const state = game(['hero_041', 'hero_002'])
  const [source, target] = state.players
  source.equipment = [card('greenDragon', 'green-dragon')]
  source.hand = [card('attack', 'opening-slash'), card('thunderAttack', 'next-slash')]
  target.hand = [card('dodge', 'evade')]
  choice(state, source.id, action => action.cardId === 'opening-slash')
  choice(state, target.id, action => action.cardId === 'evade')
  assert.equal(state.pending.effect.selection, 'greenDragon')
  choice(state, source.id, action => action.cardIds?.includes('next-slash'))
  assert.equal(state.pending.playerId, target.id)
  assert.equal(state.pending.effect.element, 'thunder')
  choice(state, target.id, action => action.type === 'pass')
  assert.equal(target.hp, target.maxHp - 1)

  source.equipment = [card('qilinBow', 'qilin')]
  source.hand = [card('attack', 'qilin-slash')]
  state.turn.attacks = 0
  target.equipment = [card('boots', 'mount'), card('fan', 'weapon')]
  choice(state, source.id, action => action.cardId === 'qilin-slash')
  choice(state, target.id, action => action.type === 'pass')
  assert.equal(state.pending.effect.selection, 'qilinBow')
  assert.deepEqual(getLegalActions(state, source.id).map(action => action.cardId).filter(Boolean), ['mount'])
  choice(state, source.id, action => action.cardId === 'mount')
  assert.deepEqual(target.equipment.map(item => item.id), ['weapon'])
})

test('大师反贼会针对有主标记的目标破解主公禅让免伤', () => {
  const { chooseTrainedBotAction } = require('../game')
  const state = createGame({ mode: 'identity', seed: 13, players: [
    { id: 'lord', name: '主公', characterId: 'hero_065', role: 'lord' },
    { id: 'rebel', name: '反贼', characterId: 'hero_041', role: 'rebel', difficulty: 'expert' },
    { id: 'marked', name: '接班者', characterId: 'hero_002', role: 'rebel', difficulty: 'expert' },
  ] })
  const [lord, rebel, marked] = state.players
  state.pending = null
  state.effects = []
  Object.assign(state.turn, { phase: 'play', playerId: rebel.id, attacks: 0 })
  lord.hp = marked.hp = 1
  lord.flags.abdicated = marked.id
  marked.markers.lord = 1
  rebel.hand = [card('attack', 'rebel-slash')]
  marked.hand = [card('dodge', 'marked-dodge')]
  const action = chooseTrainedBotAction(state, rebel.id)
  assert.deepEqual(action.targetIds, [marked.id])
  applyAction(state, rebel.id, action)
  assert.equal(chooseTrainedBotAction(state, marked.id).type, 'pass')
  applyAction(state, marked.id, { type: 'pass' })
  while (state.pending) applyAction(state, state.pending.playerId, { type: 'pass' })
  assert.equal(state.result.side, 'rebel')
})
