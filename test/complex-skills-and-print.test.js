
const test = require('node:test')
const assert = require('node:assert/strict')
const { createGame, applyAction, getLegalActions, getPlayerView, chooseBotAction, getCatalog } = require('../game')
const { makeCard, rulesCardName } = require('../game/cards')

function table(ids, options = {}) {
  return createGame({ mode: 'free', packs: ['core', 'storm', 'equipment'], seed: 340,
    ...options, players: ids.map((characterId, i) => ({ id: String(i), name: String(i), characterId, difficulty: 'expert' })) })
}

function legal(state, predicate, id = state.pending?.playerId ?? state.turn.playerId) {
  const action = getLegalActions(state, id).find(predicate)
  assert.ok(action, JSON.stringify({ id, pending: state.pending, legal: getLegalActions(state, id) }))
  applyAction(state, id, action)
}

const make = (kind, id, suit = 'spade', rank = '4') => makeCard(kind, id, suit, rank)
const pass = state => legal(state, action => action.type === 'pass')
function force(state, action) {
  return applyAction(state, '0', { type: 'force', ...action }, { hostId: '0' })
}

test('绝顶只向发动者公开，允许任意拆分及排序，并拒绝重复牌和越权提交', () => {
  const state = table(['hero_008', 'hero_002'])
  const prompt = getPlayerView(state, '0').pending
  assert.equal(prompt.arrangeDeck, true)
  assert.equal(getPlayerView(state, '1').pending.cards, undefined)
  const [first, second, third] = prompt.cards.map(card => card.id)
  const choice = { type: 'skill', skillId: 'hero_008:绝顶', value: 'arrange', topIds: [second], bottomIds: [third, first] }
  assert.throws(() => applyAction(state, '1', choice))
  assert.throws(() => applyAction(state, '0', { ...choice, bottomIds: [second, first] }))
  const handSize = state.players[0].hand.length
  applyAction(state, '0', choice)
  assert.equal(state.players[0].hand[handSize].id, second)
  assert.deepEqual(state.deck.slice(0, 2).map(card => card.id), [third, first])
})

test('大师绝顶使用公开判定条件选红桃置顶', () => {
  const state = table(['hero_008', 'hero_002'])
  state.players[0].judgment = [make('skipPlay', 'delayed')]
  const cards = [make('drawTwo', 'good'), make('dodge', 'verdict', 'heart'), make('attack', 'ordinary', 'club')]
  state.deck.splice(-3, 3, ...cards)
  state.pending.data.cards = [...cards].reverse()
  const action = chooseBotAction(state, '0')
  assert.equal(action.topIds[0], 'verdict')
  applyAction(state, '0', action)
  while (state.pending?.kind === 'counter') pass(state)
  assert.equal(state.turn.phase, 'play')
  assert.equal(state.turn.skipPlay, false)
})

test('背书由两人依次选牌，同花色牌仅展示，第一张进入弃牌堆', () => {
  const state = table(['hero_008', 'hero_002', 'hero_020'])
  if (state.pending) pass(state)
  state.players[1].hand = [make('dodge', 'show'), make('attack', 'other', 'heart')]
  state.players[2].hand = [make('heal', 'match')]
  legal(state, action => action.skillId === 'hero_008:背书' && action.targetIds.join() === '1,2')
  legal(state, action => action.cardIds?.[0] === 'show')
  assert.equal(state.pending.playerId, '2')
  legal(state, action => action.cardIds?.[0] === 'match')
  assert.equal(state.players[2].hand[0].id, 'match')
  assert.ok(state.discard.some(card => card.id === 'show'))
})

test('选拔开局允许交换不同学生，不重复交换本窗口已经换过的牌', () => {
  const state = table(['hero_023', 'hero_002'])
  assert.equal(state.pending.skillId, 'hero_023:选拔')
  const before = state.players[0].sideCards.map(card => card.id)
  const exchange = getLegalActions(state, '0').find(action => action.cardIds?.includes(before[1]))
  applyAction(state, '0', exchange)
  assert.ok(state.players[0].hand.some(card => card.id === before[1]))
  assert.ok(state.players[0].sideCards.some(card => card.id === exchange.cardIds[0] && card.student))
  assert.ok(getLegalActions(state, '0').some(action => action.value === 'exchange'))
  assert.ok(getLegalActions(state, '0').every(action => !action.cardIds?.includes(before[1])))
})

test('理财少摸一张并把牌存到堆底，只对外公开新的堆顶', () => {
  const state = table(['hero_026', 'hero_002'])
  assert.equal(state.pending.skillId, 'hero_026:理财')
  const first = make('heal', 'fund-first', 'heart', 'K')
  state.deck.push(make('dodge', 'fund-drawn'), first)
  legal(state, action => action.value === 'fundBottom:1')
  assert.equal(state.players[0].hand.at(-1).id, 'fund-drawn')
  assert.equal(getPlayerView(state, '1').players[0].sideCards[0].id, first.id)
  assert.equal(getPlayerView(state, '1').players[0].sideCards.length, 1)
})

test('原神跳过判定并移动装备，不提前消耗其判定牌', () => {
  const state = table(['hero_022', 'hero_002', 'hero_018'])
  assert.equal(state.turn.phase, 'judge')
  const [owner, second, third] = state.players
  const delay = make('skipPlay', 'original-delay')
  owner.judgment.push(delay)
  second.equipment.push(make('shield', 'movable-armor'))
  legal(state, action => action.value === 'judge')
  legal(state, action => action.value === 'move' && action.cardIds[0] === 'movable-armor' && action.targetIds[0] === third.id)
  assert.equal(owner.judgment[0], delay)
  assert.equal(third.equipment[0].id, 'movable-armor')
  assert.equal(state.turn.skipJudge, true)
})

test('纵欲先收红桃，再按每人分到的冲结算火伤', () => {
  const state = table(['hero_019', 'hero_002', 'hero_013'])
  const [owner, second, third] = state.players
  owner.sideCards = [
    { ...make('heal', 'red-urge', 'heart'), urge: true },
    { ...make('attack', 'urge-a'), urge: true },
    { ...make('dodge', 'urge-b', 'club'), urge: true },
  ]
  const hp = [second.hp, third.hp]
  force(state, { operation: 'damage', targetId: owner.id, sourceId: second.id })
  assert.equal(owner.hand.at(-1).id, 'red-urge')
  legal(state, action => action.targetIds?.[0] === second.id && action.cardIds?.[0] === 'urge-a')
  legal(state, action => action.targetIds?.[0] === third.id && action.cardIds?.[0] === 'urge-b')
  assert.equal(second.hp, hp[0] - 1)
  assert.equal(third.hp, hp[1] - 1)
  assert.ok(!owner.sideCards.some(card => card.urge))
})

test('批量印牌支持堆顶与堆底、每张登记 Phys，并保留待处理窗口', () => {
  const state = table(['hero_008', 'hero_073'])
  const previous = state.pending.skillId
  const print = { operation: 'print', cardKind: 'fireAttack', suit: 'heart', rank: 'K' }
  force(state, { ...print, amount: 3, destination: 'deckTop' })
  force(state, { ...print, amount: 2, destination: 'deckBottom' })
  const cards = [...state.deck.slice(0, 2), ...state.deck.slice(-3)]
  assert.ok(cards.every(card => card.kind === 'fireAttack' && card.rank === 'K' && card.suit === 'heart'))
  assert.equal(new Set(cards.map(card => card.id)).size, 5)
  assert.equal(state.players[1].markers.Phys, 5)
  assert.equal(state.pending.skillId, previous)
  assert.throws(() => force(state, { ...print, amount: 21, destination: 'deckTop' }))
  assert.throws(() => applyAction(state, '1', { type: 'force', ...print, destination: 'deckTop' }, { hostId: '0' }))
})

test('同功能牌提供三国杀牌名，师生双股剑的两种显示方式用同名', () => {
  const cards = getCatalog().cards
  assert.equal(cards.find(card => card.kind === 'attack').standardName, '杀')
  assert.equal(cards.find(card => card.kind === 'attack').name, '突袭')
  assert.equal(rulesCardName(make('fireAttack', 'fire')), '火杀')
  const sword = cards.find(card => card.kind === 'teacherStudentSword')
  assert.equal(sword.standardName, '师生双股剑')
  assert.equal(sword.name, sword.standardName)
  assert.equal(sword.range, 2)
})

test('师生双股剑在杀的闪响应前触发，目标可弃牌或让对手摸牌', () => {
  for (const pay of [false, true]) {
    const state = table(['hero_006', 'hero_002'])
    if (state.pending) pass(state)
    const [source, victim] = state.players
    source.hand = [make('attack', 'sword-attack')]
    source.equipment = [make('teacherStudentSword', 'weapon')]
    victim.hand = [make('dodge', 'sword-dodge'), make('heal', 'sword-payment')]
    legal(state, action => action.cardId === 'sword-attack')
    assert.equal(state.pending.effect.selection, 'teacherSwordInvoke')
    legal(state, action => action.value === 'invoke')
    assert.equal(state.pending.effect.selection, 'teacherSwordPay')
    if (pay) legal(state, action => action.cardId === 'sword-payment')
    else legal(state, action => action.value === 'draw')
    assert.equal(source.hand.length, pay ? 0 : 1)
    assert.equal(victim.hand.length, pay ? 1 : 2)
    assert.equal(state.pending.kind, 'dodge')
  }
})

test('师生双股剑在同为学生时跳过武器窗口', () => {
  const state = table(['hero_002', 'hero_017'])
  const [source, victim] = state.players
  source.hand = [make('attack', 'sword-same')]
  source.equipment = [make('teacherStudentSword', 'weapon')]
  victim.hand = [make('dodge', 'same-dodge')]
  legal(state, action => action.cardId === 'sword-same')
  assert.equal(state.pending.kind, 'dodge')
})

test('借用杰青的奖励摸牌不会让同一个询问无限循环', () => {
  const state = table(['hero_033', 'hero_047', 'hero_061', 'hero_075'], { mode: 'teams', packs: ['core'], seed: 48 })
  for (let step = 0; step < 1000 && !state.result; step++) {
    const id = state.pending?.playerId ?? state.turn.playerId
    const action = chooseBotAction(state, id)
    assert.ok(action)
    applyAction(state, id, action)
  }
  assert.ok(state.result)
})


test('停课可保护两名不同角色，到自己的翻面回合开始时解除', () => {
  const state = table(['hero_023', 'hero_002', 'hero_017'])
  while (state.pending?.skillId === 'hero_023:选拔') pass(state)
  state.players[0].hand = []
  legal(state, action => action.type === 'end')
  const [owner, second, third] = state.players
  legal(state, action => action.targetIds?.[0] === second.id)
  legal(state, action => action.targetIds?.[0] === third.id)
  if (state.pending?.skillId === 'hero_023:停课') pass(state)
  const secondHp = second.hp
  const thirdHp = third.hp
  force(state, { operation: 'damage', targetId: second.id })
  force(state, { operation: 'damage', targetId: third.id })
  assert.equal(second.hp, secondHp)
  assert.equal(third.hp, thirdHp)
  owner.flipped = true
  second.hand = []
  legal(state, action => action.type === 'end')
  third.hand = []
  legal(state, action => action.type === 'end')
  assert.equal(owner.flipped, false)
  assert.equal(owner.flags.classCancelledIds, undefined)
  force(state, { operation: 'damage', targetId: second.id })
  assert.equal(second.hp, secondHp - 1)
})

test('Phys 能取回阵亡角色旁已经移除的牌', () => {
  const state = table(['hero_073', 'hero_002', 'hero_017'])
  const [physicist, owner] = state.players
  owner.hand = []
  state.players[2].hand = []
  physicist.hand = []
  owner.hp = 1
  owner.sideCards = [{ ...make('drawTwo', 'parked-card'), physicallyRemoved: true }]
  physicist.markers.Phys = 2
  force(state, { operation: 'damage', targetId: owner.id })
  while (state.pending?.kind === 'rescue') pass(state)
  assert.equal(owner.alive, false)
  assert.equal(getPlayerView(state, physicist.id).players[1].sideCards[0].id, 'parked-card')
  legal(state, action => action.value === 'return' && action.cardIds[0] === 'parked-card')
  assert.equal(state.deck.at(-1).id, 'parked-card')
  assert.equal(state.deck.at(-1).physicallyRemoved, undefined)
  assert.equal(physicist.markers.Phys, 1)
})

test('判定以后触发智顶时，少牌的牌堆按规则补洗且保持原堆顶', () => {
  const state = table(['hero_029', 'hero_002'])
  const kept = make('attack', 'kept-top')
  const recycled = make('dodge', 'recycled')
  state.deck = [kept]
  state.discard = [recycled]
  force(state, { operation: 'damage', targetId: '0' })
  assert.equal(state.pending.skillId, 'hero_029:智顶')
  assert.deepEqual(state.pending.data.cards.map(card => card.id), [kept.id, recycled.id])
  pass(state)
  assert.deepEqual(state.deck.map(card => card.id), [recycled.id, kept.id])
})

