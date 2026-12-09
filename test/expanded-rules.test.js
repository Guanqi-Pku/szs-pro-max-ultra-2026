
const test = require('node:test')
const assert = require('node:assert/strict')
const { createGame, applyAction, getLegalActions, getPlayerView, chooseBotAction, explainBotAction } = require('../game')
const { makeCard } = require('../game/cards')
const { api } = require('../game/state')

function match(ids, mode = 'free', roles = []) {
  return createGame({
    mode, seed: 'review-v3', packs: ['core', 'storm', 'equipment', 'campus'],
    players: ids.map((characterId, index) => ({ id: String(index), name: String(index), characterId, role: roles[index], difficulty: 'expert' })),
  })
}

function play(state, filter, id = state.pending?.playerId || state.turn.playerId) {
  const options = getLegalActions(state, id)
  const action = options.find(filter)
  assert.ok(action, JSON.stringify({ id, pending: state.pending, options }))
  applyAction(state, id, action)
}

function force(state, action) {
  applyAction(state, '0', { type: 'force', ...action }, { hostId: '0' })
}

const pass = state => play(state, action => action.type === 'pass')
const card = (kind, id, suit = 'spade', rank = '5') => makeCard(kind, id, suit, rank)

test('斗地主的地主公开、先行动、体力与上限各加一，跋扈先摸并可再出一张杀', () => {
  const state = match(['hero_002', 'hero_017', 'hero_041'], 'landlord', ['farmer', 'farmer', 'landlord'])
  const landlord = state.players[2]
  assert.equal(state.firstPlayerId, landlord.id)
  assert.equal(state.turn.playerId, landlord.id)
  assert.equal(landlord.hp, 4)
  assert.equal(landlord.maxHp, 4)
  assert.equal(landlord.hand.length, 7)
  assert.equal(api.attackLimit(state, landlord), 2)
  assert.deepEqual(getPlayerView(state, '0').players.map(p => p.role), ['farmer', 'farmer', 'landlord'])
})

test('飞扬以两张手牌和任意一张判定牌为一次可确认操作', () => {
  const state = match(['hero_041', 'hero_002', 'hero_017'], 'landlord', ['landlord', 'farmer', 'farmer'])
  const actor = state.players[0]
  actor.hand = [card('dodge', 'left'), card('attack', 'right')]
  actor.judgment = [card('skipPlay', 'delay'), card('skipDraw', 'other-delay')]
  state.turn.phase = 'start'
  state.effects = [{ type: 'judgeTurn' }]
  force(state, { operation: 'log', reason: '检验判定入口' })
  assert.equal(state.pending.effect.selection, 'landlordFeiyang')
  const options = getLegalActions(state, actor.id)
  assert.ok(options.some(a => a.cardIds?.includes('other-delay')))
  assert.throws(() => applyAction(state, actor.id, { type: 'respond', cardIds: ['left', 'delay', 'other-delay'] }))
  play(state, action => action.cardIds?.includes('delay'))
  assert.ok(state.discard.some(card => card.id === 'left'))
  assert.ok(state.discard.some(card => card.id === 'right'))
  assert.ok(state.discard.some(card => card.id === 'delay'))
})

test('农民阵亡后只由存活队友选择补偿，地主阵亡则两农民均记胜', () => {
  const state = match(['hero_041', 'hero_002', 'hero_017'], 'landlord', ['landlord', 'farmer', 'farmer'])
  const [landlord, first, second] = state.players
  for (const p of state.players) p.hand = []
  first.hp = 1
  second.hp = 1
  force(state, { operation: 'damage', targetId: first.id, sourceId: landlord.id })
  while (state.pending?.kind === 'rescue') pass(state)
  assert.equal(state.pending.effect.selection, 'landlordCompensate')
  assert.equal(state.pending.playerId, second.id)
  assert.equal(chooseBotAction(state, second.id).value, 'heal')
  play(state, action => action.value === 'heal')
  assert.equal(second.hp, 2)
  landlord.characterId = 'hero_047'
  landlord.hp = 1
  force(state, { operation: 'damage', targetId: landlord.id, sourceId: second.id })
  while (state.pending) pass(state)
  assert.equal(state.result.side, 'farmer')
  assert.deepEqual(state.result.winnerIds, [first.id, second.id])
})

test('染发在杀生效前更改公开牌面，弃牌中的实体恢复原花色', () => {
  const state = match(['hero_028', 'hero_002'])
  while (state.pending) pass(state)
  const [owner, peer] = state.players
  owner.markers.hair = 2
  owner.hand = [card('attack', 'dye-me')]
  peer.hand = []
  play(state, action => action.cardId === 'dye-me')
  assert.equal(state.pending.skillId, 'hero_028:头发护理系列')
  play(state, action => action.value === 'suit:heart')
  assert.equal(state.log.at(-1).card.suit, 'heart')
  pass(state)
  while (state.pending) pass(state)
  assert.equal(state.discard.find(card => card.id === 'dye-me').suit, 'spade')
  assert.equal(owner.markers.hair, 1)
})

test('对骂允许批量选目标，拼点只在两人选好后公开且奖励实际胜者', () => {
  const state = match(['hero_032', 'hero_002', 'hero_041'])
  const [owner, first, other] = state.players
  owner.hand = [card('dodge', 'own-point', 'heart', 'K'), card('heal', 'reserve')]
  first.hand = [card('dodge', 'first-point', 'club', '2'), card('heal', 'first-prize')]
  other.hand = [card('dodge', 'other-point', 'spade', 'J')]
  play(state, action => action.skillId === 'hero_032:对骂' && action.targetIds?.length === 2)
  play(state, action => action.cardIds?.[0] === 'own-point')
  assert.equal(getPlayerView(state, first.id).pending.cards, undefined)
  assert.ok(!state.log.some(entry => entry.cards?.some(card => card.id === 'own-point')))
  play(state, action => action.cardIds?.[0] === 'first-point')
  while (state.pending && state.pending.skillId !== 'hero_032:对骂') pass(state)
  if (state.pending?.prompt.includes('败者')) play(state, action => action.value === 'hand')
  assert.equal(first.hp, 5)
  assert.ok(state.log.some(entry => entry.cards?.map(card => card.id).join(',') === 'own-point,first-point'))
})

test('分贝在候选手牌离开后按现有手牌提供拼点选项，自动选择仍然有效', () => {
  const state = match(['hero_045', 'hero_041'], 'duel')
  const [owner, other] = state.players
  owner.hand = [card('attack', 'owner-compare', 'spade', 'K')]
  other.hand = [card('dodge', 'old-compare'), card('heal', 'new-compare')]
  play(state, action => action.skillId === 'hero_045:分贝' && action.cardIds?.[0] === 'owner-compare')
  const stale = getLegalActions(state, other.id).find(action => action.cardIds?.[0] === 'old-compare')
  force(state, { operation: 'discard', targetId: other.id, cardId: 'old-compare' })
  assert.ok(!getLegalActions(state, other.id).some(action => action.cardIds?.[0] === 'old-compare'))
  assert.equal(chooseBotAction(state, other.id).cardIds?.[0], 'new-compare')
  assert.throws(() => applyAction(state, other.id, stale))
  pass(state)
  assert.ok(state.discard.some(card => card.id === 'owner-compare'))
  assert.ok(state.discard.some(card => card.id === 'new-compare'))
})

test('分贝发动者选择的牌离开手牌后，拼点不会单独移走对方的选择', () => {
  const state = match(['hero_045', 'hero_041'], 'duel')
  const [owner, other] = state.players
  owner.hand = [card('attack', 'owner-compare')]
  other.hand = [card('heal', 'other-compare')]
  play(state, action => action.skillId === 'hero_045:分贝' && action.cardIds?.[0] === 'owner-compare')
  force(state, { operation: 'discard', targetId: owner.id, cardId: 'owner-compare' })
  assert.deepEqual(getLegalActions(state, other.id), [{ type: 'pass' }])
  pass(state)
  assert.ok(other.hand.some(card => card.id === 'other-compare'))
  assert.ok(!owner.flags.decibel)
})

test('精工的无点数代打遇到借来的奇算时仍受正常出杀次数限制', () => {
  const state = match(['hero_028', 'hero_041'], 'duel')
  while (state.pending) pass(state)
  const [owner, other] = state.players
  owner.flags.automaton = other.id
  owner.flags.number = 2
  owner.extraSkills.push('hero_016:奇算')
  const available = () => getLegalActions(state, owner.id).some(action => action.skillId === 'hero_028:精工' && action.value === 'attack')
  assert.equal(available(), true)
  state.turn.attacks = 1
  assert.equal(available(), false)
})

test('踢球印制独立延时锦囊，原来的实体和 Phys 记号各自存在', () => {
  const state = match(['hero_060', 'hero_073'])
  const [owner, peer] = state.players
  owner.flags.fit = true
  owner.disabledSkills.push('hero_060:瘦身')
  play(state, action => action.skillId === 'hero_060:踢球' && action.value === 'skipPlay')
  assert.ok(peer.judgment[0].id.startsWith('virtual-'))
  assert.equal(peer.judgment[0].suit, null)
  assert.equal(peer.markers.Phys, 1)
  assert.ok(state.deck.some(card => card.kind === 'skipPlay'))
})

test('落马之外印出的赃物可直接打出并产生弃牌堆代价', () => {
  const state = match(['hero_072', 'hero_002'])
  const owner = state.players[0]
  owner.hand = [card('contraband', 'token'), card('dodge', 'payment')]
  play(state, action => action.cardId === 'token')
  assert.equal(state.pending.skillId, 'hero_072:贪赃')
  play(state, action => action.value === 'discard')
  assert.ok(state.discard.some(card => card.id === 'token'))
  assert.ok(state.discard.some(card => card.id === 'payment'))
})

test('攻击榜样和攻击召唤者是不同合法选择，打中榜样只解除其借来的技能', () => {
  const state = match(['hero_002', 'hero_018'])
  const [source, owner] = state.players
  source.hand = [card('attack', 'model-target')]
  owner.flags.roleModelFigure = { characterId: 'hero_013', hp: 1, skillId: 'hero_013:卓越', borrowed: true }
  owner.flags.roleModel = 'hero_013:卓越'
  owner.extraSkills.push('hero_013:卓越')
  const hp = owner.hp
  play(state, action => action.cardId === 'model-target' && action.value === 'roleModel')
  assert.equal(owner.hp, hp)
  assert.equal(owner.flags.roleModelFigure, undefined)
  assert.ok(!owner.extraSkills.includes('hero_013:卓越'))
})

test('美食只在防具与免伤已确定后征询大于一点的伤害', () => {
  const state = match(['hero_076', 'hero_002', 'hero_017'])
  const [chef, victim, source] = state.players
  chef.hand = [card('dodge', 'chef-card', 'heart', '2')]
  victim.hand = [card('heal', 'higher', 'heart', 'K')]
  victim.equipment = [card('barrier', 'lion')]
  force(state, { operation: 'damage', targetId: victim.id, sourceId: source.id, amount: 2 })
  assert.notEqual(state.pending?.skillId, 'hero_076:美食')
  victim.equipment = []
  const hp = victim.hp
  force(state, { operation: 'damage', targetId: victim.id, sourceId: source.id, amount: 2 })
  play(state, a => a.cardIds?.[0] === 'chef-card')
  play(state, a => a.cardIds?.[0] === 'higher')
  assert.equal(victim.hp, hp - 1)
})

test('伤害决策解释与运行时选择使用同一套候选评分', () => {
  const state = match(['hero_041', 'hero_002'])
  const [source, target] = state.players
  source.hand = [card('attack', 'real')]
  target.hand = []
  const explanation = explainBotAction(state, source.id)
  assert.deepEqual(explanation.choice, chooseBotAction(state, source.id))
  assert.ok(explanation.candidates[0].score > 0)
  assert.equal(explanation.candidates[0].action.cardId, 'real')
})


test('被扣置的求援牌既不显示也不能作为合法用牌提交', () => {
  const state = match(['hero_002', 'hero_070'])
  const owner = state.players[0]
  owner.sideCards.push({ ...card('longbow', 'sealed-aid'), playableSide: true, public: true,
    aidFrom: '1', hidden: true, returnToHandAtTurnClose: state.turn.number })
  assert.ok(!getPlayerView(state, owner.id).players[0].sideCards.some(card => card.id === 'sealed-aid'))
  assert.ok(!getLegalActions(state, owner.id).some(action => action.cardId === 'sealed-aid'))
  assert.doesNotThrow(() => chooseBotAction(state, owner.id))
  assert.throws(() => applyAction(state, owner.id, { type: 'play', cardId: 'sealed-aid' }))
})

test('统筹允许无实体杀，对方空手拒绝后不会重复给出相同无收益命令', () => {
  const state = match(['hero_018', 'hero_056', 'hero_002'])
  const [commander, user, target] = state.players
  user.hand = []
  play(state, action => action.skillId === 'hero_018:统筹' && action.targetIds?.join() === [user.id, target.id].join())
  assert.ok(getLegalActions(state, user.id).some(action => action.virtualProvider?.skillId === 'hero_056:蛰伏'))
  pass(state)
  assert.ok(!getLegalActions(state, commander.id).some(action => action.skillId === 'hero_018:统筹' &&
    action.targetIds?.join() === [user.id, target.id].join()))
})

test('执教把救援桃转给另一老师后，原濒死者仍可获得后续救援', () => {
  const state = match(['hero_002', 'hero_071', 'hero_007', 'hero_017'])
  while (state.pending) pass(state)
  const [rescuer, principal, teacher, source] = state.players
  rescuer.hand = [card('heal', 'first-peach', 'heart'), card('heal', 'second-peach', 'heart')]
  principal.hand = [card('dodge', 'black-teaching', 'club'), card('heal', 'self-peach', 'heart')]
  teacher.hand = []
  source.hand = []
  principal.hp = 1
  teacher.hp = 1
  force(state, { operation: 'damage', targetId: principal.id, sourceId: source.id })
  play(state, action => action.cardId === 'first-peach')
  assert.equal(state.pending.skillId, 'hero_071:执教')
  play(state, action => action.targetIds?.[0] === teacher.id)
  assert.equal(teacher.hp, 2)
  assert.equal(principal.hp, 0)
  assert.equal(state.pending.kind, 'rescue')
  play(state, action => action.cardId === 'second-peach')
  assert.equal(principal.hp, 1)
})

test('批次的捡垃圾只询问一次，可以指定不同废牌', () => {
  const state = match(['hero_002', 'hero_040'])
  const [actor, collector] = state.players
  actor.characterId = 'hero_041'
  actor.hp = 1
  actor.hand = [card('attack', 'discard-a'), card('dodge', 'discard-b'), card('heal', 'keep')]
  play(state, action => action.type === 'end')
  applyAction(state, actor.id, { type: 'discard', cardIds: ['discard-a', 'discard-b'] })
  assert.equal(state.pending.playerId, collector.id)
  assert.equal(state.pending.skillId, 'hero_040:捡垃圾')
  assert.ok(getLegalActions(state, collector.id).some(action => action.cardIds?.includes('discard-a')))
  assert.ok(getLegalActions(state, collector.id).some(action => action.cardIds?.includes('discard-b')))
  pass(state)
  assert.notEqual(state.pending?.skillId, 'hero_040:捡垃圾')
})

