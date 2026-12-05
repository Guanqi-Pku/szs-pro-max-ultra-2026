const assert = require('node:assert/strict')
const test = require('node:test')
const { createGame, applyAction, getLegalActions, getPlayerView } = require('../game')
const { makeCard } = require('../game/cards')

function game(...characterIds) {
  return createGame({
    mode: 'free', packs: ['core'], seed: 221,
    players: characterIds.map((characterId, index) => ({ id: `p${index}`, name: `玩家${index}`, characterId })),
  })
}

function card(kind, suit, rank, id = kind) {
  return makeCard(kind, `audit-${id}`, suit, rank)
}

function choose(state, playerId, predicate) {
  const action = getLegalActions(state, playerId).find(predicate)
  assert.ok(action, `Missing legal choice for ${playerId}: ${state.pending?.prompt || state.turn.phase}`)
  applyAction(state, playerId, action)
}

function settle(state, policy = () => null) {
  for (let steps = 0; state.pending; steps++) {
    assert.ok(steps < 60)
    const pending = state.pending
    const choices = getLegalActions(state, pending.playerId)
    applyAction(state, pending.playerId, policy(pending, choices) ?? choices.find(({ type }) => type === 'pass') ?? choices[0])
  }
}

test('Vibe Research 注册的正面 Agent 对其他玩家公开', () => {
  const state = game('hero_077', 'hero_013')
  const [owner, observer] = state.players
  const agent = card('attack', 'club', '7')
  owner.hand = [agent]
  choose(state, owner.id, ({ value, cardIds }) => value === 'register' && cardIds.includes(agent.id))
  const visible = getPlayerView(state, observer.id).players.find(({ id }) => id === owner.id).sideCards
  assert.ok(visible.some(({ id, kind, exhausted }) => id === agent.id && kind === 'attack' && !exhausted))
})

test('美食允许受伤角色交出点数较大的装备牌', () => {
  const state = game('hero_076', 'hero_013', 'hero_013')
  const [manager, victim, source] = state.players
  const shown = card('attack', 'club', '2')
  const equipment = card('longbow', 'spade', 'K')
  manager.hand = [shown]
  victim.hand = []
  victim.equipment = [equipment]
  const before = victim.hp
  applyAction(state, source.id, { type: 'force', operation: 'damage', targetId: victim.id, amount: 2 }, { hostId: source.id })
  settle(state, (pending, actions) => pending.skillId === 'hero_076:美食' && actions.find(({ type }) => type === 'skill'))
  assert.equal(victim.hp, before - 1)
  assert.deepEqual(victim.hand.map(({ id }) => id), [shown.id])
  assert.deepEqual(manager.hand.map(({ id }) => id), [equipment.id])
  assert.equal(victim.equipment.length, 0)
})

test('造秃将扣置牌放在目标旁，回合结算后归还', () => {
  const state = game('hero_070', 'hero_013')
  const [owner, target] = state.players
  const attack = card('attack', 'diamond', '4')
  owner.hand = [attack]
  const held = [card('attack', 'spade', '2', 'held-attack'), card('duel', 'club', '5'), card('heal', 'heart', '6')]
  target.hand = [...held]
  choose(state, owner.id, ({ cardId }) => cardId === attack.id)
  choose(state, owner.id, ({ skillId }) => skillId === 'hero_070:造秃')
  assert.equal(target.hand.length, 1)
  assert.equal(target.sideCards.length, 2)
  assert.ok(target.sideCards.every(({ hidden }) => hidden))
  settle(state)
  choose(state, owner.id, ({ type }) => type === 'end')
  assert.equal(target.sideCards.length, 0)
  assert.ok(held.every((card) => target.hand.some(({ id }) => id === card.id)))
})

test('造秃在发动者失去技能时仍按时归还目标的牌', () => {
  const state = game('hero_070', 'hero_013')
  const [owner, target] = state.players
  const attack = card('attack', 'diamond', '4')
  const held = [card('duel', 'club', '5'), card('heal', 'heart', '6')]
  owner.hand = [attack]
  target.hand = [...held]
  choose(state, owner.id, ({ cardId }) => cardId === attack.id)
  choose(state, owner.id, ({ skillId }) => skillId === 'hero_070:造秃')
  settle(state)
  owner.disabledSkills.push('hero_070:造秃')
  choose(state, owner.id, ({ type }) => type === 'end')
  assert.equal(target.sideCards.length, 0)
  assert.ok(held.every((card) => target.hand.some(({ id }) => id === card.id)))
})

test('求援置于角色旁的牌明置给全场查看', () => {
  const state = game('hero_070', 'hero_013', 'hero_013')
  const [owner, donor, observer] = state.players
  const aid = card('dodge', 'diamond', '9')
  donor.hand = [aid]
  choose(state, owner.id, ({ skillId, targetIds }) => skillId === 'hero_070:求援' && targetIds.includes(donor.id))
  settle(state, (_, actions) => actions.find(({ cardIds }) => cardIds?.includes(aid.id)))
  const visible = getPlayerView(state, observer.id).players.find(({ id }) => id === owner.id).sideCards
  assert.ok(visible.some(({ id }) => id === aid.id))
})

test('补习在手牌无匹配花色时由技能持有者选择是否获得牌', () => {
  const state = game('hero_024', 'hero_013')
  const [owner, other] = state.players
  const startingCard = card('attack', 'club', '4')
  const shown = card('dodge', 'heart', '8')
  owner.hand = [startingCard]
  other.hand = [shown]
  state.deck.push(card('heal', 'heart', '9'))
  choose(state, owner.id, ({ type }) => type === 'end')
  choose(state, owner.id, ({ skillId }) => skillId === 'hero_024:补习')
  choose(state, other.id, ({ cardIds }) => cardIds?.includes(shown.id))
  assert.equal(state.pending?.playerId, owner.id)
  assert.equal(state.pending?.skillId, 'hero_024:补习')
  settle(state)
  assert.deepEqual(owner.hand.map(({ id }) => id), [startingCard.id])
})

test('弃置装备区内的赃物不触发贪赃的惩罚', () => {
  const state = game('hero_072', 'hero_013')
  const [owner, other] = state.players
  const goods = { id: 'audit-contraband', kind: 'contraband', name: '赃物', type: 'basic', suit: 'heart', rank: '4' }
  other.equipment = [goods]
  const before = other.hp
  applyAction(state, owner.id, { type: 'force', operation: 'discard', targetId: other.id, cardId: goods.id }, { hostId: owner.id })
  assert.equal(state.pending, null)
  assert.equal(other.hp, before)
  assert.ok(state.discard.some(({ id }) => id === goods.id))
})

test('宴请在同一回合的额外出牌阶段可再次发动', () => {
  const state = game('hero_069', 'hero_013')
  const [host] = state.players
  host.hand = [card('dodge', 'club', '7')]
  const banquet = ({ skillId }) => skillId === 'hero_069:宴请'
  choose(state, host.id, banquet)
  settle(state)
  assert.equal(getLegalActions(state, host.id).some(banquet), false)
  const turn = state.turn.number
  state.turn.extraPlay = true
  choose(state, host.id, ({ type }) => type === 'end')
  assert.equal(state.turn.number, turn)
  assert.equal(state.turn.phase, 'play')
  assert.ok(getLegalActions(state, host.id).some(banquet))
})

test('文数可用带属性的杀转换为另一种基本牌，但不能转换为杀', () => {
  const state = game('hero_074', 'hero_013')
  const [student] = state.players
  const base = card('fireAttack', 'heart', '4')
  student.hand = [base]
  student.hp = 1
  const conversions = getLegalActions(state, student.id).filter(({ cardId, skillId }) =>
    cardId === base.id && skillId === 'hero_074:文数')
  assert.ok(conversions.some(({ as }) => as === 'heal'))
  assert.ok(!conversions.some(({ as }) => as === 'attack'))
})

test('师道可以保护单个老师免受全体锦囊影响', () => {
  const state = game('hero_013', 'hero_071', 'hero_029', 'hero_013')
  const [source, principal, teacher, student] = state.players
  settle(state)
  principal.markers.升迁 = 2
  const raid = card('raid', 'club', 'J')
  source.hand = [raid]
  principal.hand = teacher.hand = student.hand = []
  const teacherHp = teacher.hp
  const studentHp = student.hp
  choose(state, source.id, ({ cardId }) => cardId === raid.id)
  settle(state, (pending, choices) => {
    if (pending.skillId !== 'hero_071:师道') return null
    return choices.find(({ type, value }) => pending.playerId === principal.id ? type === 'skill' : value === 'immune')
  })
  assert.equal(principal.markers.升迁, 1)
  assert.equal(teacher.hp, teacherHp)
  assert.equal(student.hp, studentHp - 1)
})

test('神观先确认发动，再展示手牌并完成赠牌', () => {
  const state = game('hero_013', 'hero_013', 'hero_013', 'hero_075')
  const [first, subject, , seer] = state.players
  const secret = card('duel', 'heart', '8')
  const gift = card('dodge', 'diamond', '6')
  first.hand = []
  subject.hand = [secret]
  subject.equipment = [card('longbow', 'club', '10')]
  seer.hand = [gift]
  choose(state, first.id, ({ type }) => type === 'end')
  assert.equal(state.pending?.skillId, 'hero_075:神观')
  assert.equal(getPlayerView(state, seer.id).pending.revealedCards, undefined)
  choose(state, seer.id, ({ skillId }) => skillId === 'hero_075:神观')
  assert.deepEqual(getPlayerView(state, seer.id).pending.revealedCards.map(({ id }) => id), [secret.id])
  settle(state)
  assert.ok(subject.hand.some(({ id }) => id === gift.id))
  assert.equal(seer.hand.length, 0)
})

test('执教可以在同一回合转移两张牌并承担其造成的伤害', () => {
  let state = game('hero_013', 'hero_071', 'hero_076')
  const [source, principal, teacher] = state.players
  source.equipment = [card('repeater', 'spade', 'A')]
  source.hand = [card('attack', 'diamond', '4', 'first-attack'), card('attack', 'diamond', '5', 'second-attack')]
  principal.hand = [card('duel', 'club', '8', 'gift-one'), card('duel', 'spade', '9', 'gift-two')]
  teacher.hand = []
  teacher.maxHp = teacher.hp = 6
  const before = principal.hp
  for (const attackId of ['audit-first-attack', 'audit-second-attack']) {
    choose(state, source.id, ({ cardId, targetIds }) => cardId === attackId && targetIds.includes(principal.id))
    state = JSON.parse(JSON.stringify(state))
    choose(state, principal.id, ({ skillId, targetIds }) => skillId === 'hero_071:执教' && targetIds.includes(teacher.id))
    settle(state)
    const hit = state.log.findLast(({ type, amount }) => type === 'damage' && amount > 0)
    assert.equal(hit.actorId, principal.id)
    assert.equal(hit.targetId, teacher.id)
  }
  assert.equal(state.players[1].hp, before)
  assert.equal(state.players[2].hp, 2)
  assert.deepEqual(state.players[2].hand.map(({ id }) => id), ['audit-gift-one', 'audit-gift-two'])
})

test('铁腕治校按实际伤害奖励出杀者，即使目标随即恢复体力', () => {
  const state = game('hero_071', 'hero_013', 'hero_017')
  const [principal, attacker, target] = state.players
  principal.markers.升迁 = 8
  principal.hand = []
  target.hand = []
  attacker.hand = [card('attack', 'diamond', '4')]
  state.deck = [card('duel', 'club', '6', 'draw-one'), card('duel', 'club', '7', 'draw-two'), card('dodge', 'heart', '8', 'verdict')]
  choose(state, principal.id, ({ skillId }) => skillId === 'hero_071:铁腕治校')
  choose(state, attacker.id, ({ skillId, targetIds }) => skillId === 'hero_071:铁腕治校' && targetIds.includes(target.id))
  let recovered = false
  settle(state, (pending, choices) => {
    if (pending.skillId !== 'hero_017:反咬' || recovered) return null
    recovered = true
    return choices.find(({ type }) => type === 'skill')
  })
  assert.equal(recovered, true)
  assert.deepEqual(attacker.hand.map(({ id }) => id).sort(), ['audit-draw-one', 'audit-draw-two'])
})

test('铁腕治校允许可合法转化的牌作为杀，并消耗转化次数', () => {
  const state = game('hero_071', 'hero_074', 'hero_013')
  const [principal, attacker, target] = state.players
  principal.markers.升迁 = 8
  principal.hand = []
  target.hand = []
  const original = card('dodge', 'diamond', '4')
  attacker.hand = [original]
  choose(state, principal.id, ({ skillId }) => skillId === 'hero_071:铁腕治校')
  choose(state, attacker.id, ({ as, cardIds, targetIds }) => as === 'attack'
    && cardIds.includes(original.id) && targetIds.includes(target.id))
  settle(state)
  assert.deepEqual(attacker.flags.literacy.forms, ['attack'])
  assert.ok(state.discard.some(({ id }) => id === original.id))
})

test('铁腕治校的两张牌交给出杀者，即使执教改变了伤害来源', () => {
  const state = game('hero_071', 'hero_013', 'hero_005')
  const [principal, attacker, teacher] = state.players
  principal.markers.升迁 = 8
  principal.hand = [card('duel', 'club', '8')]
  attacker.hand = [card('attack', 'diamond', '4')]
  teacher.hand = []
  choose(state, principal.id, ({ skillId }) => skillId === 'hero_071:铁腕治校')
  choose(state, attacker.id, ({ skillId, targetIds }) => skillId === 'hero_071:铁腕治校' && targetIds.includes(principal.id))
  choose(state, principal.id, ({ skillId, targetIds }) => skillId === 'hero_071:执教' && targetIds.includes(teacher.id))
  settle(state)
  assert.equal(attacker.hand.length, 2)
  assert.ok(state.log.some(({ type, actorId, targetId }) => type === 'damage' && actorId === principal.id && targetId === teacher.id))
})

test('铁腕治校用掉最后一张手牌时，跑步先于该杀生效', () => {
  const state = game('hero_071', 'hero_054', 'hero_013')
  const [principal, runner, target] = state.players
  principal.markers.升迁 = 8
  principal.hand = target.hand = []
  const strike = card('attack', 'spade', '3')
  runner.hand = [strike]
  const cursor = state.lastLogId
  choose(state, principal.id, ({ skillId }) => skillId === 'hero_071:铁腕治校')
  choose(state, runner.id, ({ skillId, targetIds }) => skillId === 'hero_071:铁腕治校' && targetIds.includes(target.id))
  settle(state)
  const events = state.log.filter(({ id }) => id > cursor)
  const run = events.find(({ type, actorId, count }) => type === 'draw' && actorId === runner.id && count === runner.maxHp)
  const hit = events.find(({ type, actorId, targetId }) => type === 'damage' && actorId === runner.id && targetId === target.id)
  assert.ok(run && hit && run.id < hit.id)
  assert.ok(state.discard.some(({ id }) => id === strike.id))
})

test('执教的黑色费用可以交出装备区内的牌', () => {
  const state = game('hero_013', 'hero_071', 'hero_005')
  const [source, principal, teacher] = state.players
  const strike = card('attack', 'diamond', '4')
  const equipment = card('badge', 'club', '8')
  source.hand = [strike]
  principal.hand = teacher.hand = []
  principal.equipment = [equipment]
  choose(state, source.id, ({ cardId, targetIds }) => cardId === strike.id && targetIds.includes(principal.id))
  choose(state, principal.id, ({ skillId, cardIds }) => skillId === 'hero_071:执教' && cardIds.includes(equipment.id))
  settle(state)
  assert.equal(principal.equipment.length, 0)
  assert.ok(teacher.hand.some(({ id }) => id === equipment.id))
})

test('执教的红色费用可以弃置装备区内的牌', () => {
  const state = game('hero_071', 'hero_013', 'hero_005')
  const [principal, student, target] = state.players
  const equipment = card('badge', 'heart', '8')
  principal.hand = target.hand = []
  principal.equipment = [equipment]
  choose(state, principal.id, ({ skillId, cardIds, targetIds, value }) => skillId === 'hero_071:执教'
    && cardIds.includes(equipment.id) && targetIds.includes(student.id) && value === target.id)
  settle(state)
  assert.equal(principal.equipment.length, 0)
  assert.ok(state.discard.some(({ id }) => id === equipment.id))
  assert.equal(target.hp, target.maxHp - 1)
})
