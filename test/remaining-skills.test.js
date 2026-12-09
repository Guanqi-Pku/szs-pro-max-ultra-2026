const assert = require('node:assert/strict')
const test = require('node:test')
const { createGame, applyAction, getLegalActions, getPlayerView } = require('../game')
const { makeCard } = require('../game/cards')

function game(characterIds, roles) {
  return createGame({
    mode: roles ? 'identity' : 'free', packs: ['core', 'storm', 'equipment'], seed: 221,
    players: characterIds.map((characterId, index) => ({ id: `p${index}`, name: `玩家${index}`, characterId, role: roles?.[index] })),
  })
}

function card(kind, suit, rank, id = kind) {
  return makeCard(kind, `fixture-${id}`, suit, rank)
}

function act(state, playerId, predicate) {
  const action = getLegalActions(state, playerId).find(predicate)
  assert.ok(action, JSON.stringify({ playerId, turn: state.turn, pending: state.pending, legal: getLegalActions(state, playerId) }))
  applyAction(state, playerId, action)
}

function watch(state, skillId, predicate = () => true) {
  assert.equal(state.pending?.skillId, skillId)
  act(state, state.pending.playerId, (action) => action.type === 'skill' && predicate(action))
}

function pass(state) {
  act(state, state.pending.playerId, (action) => action.type === 'pass')
}

test('陈永乐使用最后一张藏书，先靠跑步摸至体力上限并翻面，再结算藏书', () => {
  const state = game(['hero_054', 'hero_013'])
  const [owner, opponent] = state.players
  owner.hand = [card('drawTwo', 'heart', '7')]
  opponent.hand = []
  const before = state.lastLogId

  act(state, owner.id, (action) => action.cardId === 'fixture-drawTwo')

  assert.equal(owner.hand.length, owner.maxHp + 2)
  assert.equal(owner.flipped, true)
  const events = state.log.filter(({ id, type }) => id > before && ['draw', 'status'].includes(type))
  assert.deepEqual(events.map(({ type, count }) => count ?? type), [owner.maxHp, 'status', 2])
  assert.equal(state.turn.playerId, owner.id)
  assert.equal(state.turn.phase, 'play')
})

test('最后一张藏书被反制时，陈永乐仍先结算跑步', () => {
  const state = game(['hero_054', 'hero_013'])
  const [owner, opponent] = state.players
  owner.hand = [card('drawTwo', 'heart', '7')]
  opponent.hand = [card('counter', 'club', 'K')]
  const draws = Array.from({ length: owner.maxHp }, (_, index) => card('attack', 'spade', '5', `running-${index}`))
  state.deck.push(...draws)

  act(state, owner.id, (action) => action.cardId === 'fixture-drawTwo')

  assert.equal(state.pending?.kind, 'counter')
  assert.equal(state.pending?.playerId, opponent.id)
  assert.equal(owner.hand.length, owner.maxHp)
  assert.equal(owner.flipped, true)
  act(state, opponent.id, (action) => action.cardId === 'fixture-counter')
  assert.equal(owner.hand.length, owner.maxHp)
})

test('伏雷将真实雷暴伤害减为一点，并将伤害来源改为技能发动者', () => {
  const state = game(['hero_010', 'hero_013'])
  const [owner, receiver] = state.players
  owner.hand = [card('attack', 'diamond', '5')]
  receiver.hand = []
  receiver.judgment = [card('lightning', 'spade', 'A')]
  state.deck.push(card('attack', 'spade', '5', 'verdict'))
  const hp = receiver.hp
  act(state, owner.id, ({ type }) => type === 'end')
  watch(state, 'hero_010:伏雷', ({ value }) => value === 'decrease')
  assert.equal(receiver.hp, hp - 1)
  assert.equal(state.log.findLast(({ type }) => type === 'damage').actorId, owner.id)
  assert.ok(state.discard.some(({ id }) => id === 'fixture-lightning'))
})

test('粉碎可使闪身无效，且每回合最多结算一次', () => {
  const state = game(['hero_013', 'hero_013', 'hero_011'])
  const [source, target, owner] = state.players
  source.hand = [card('attack', 'spade', '4'), card('attack', 'diamond', '8', 'second')]
  source.equipment = [card('repeater', 'club', 'A')]
  target.hand = [card('dodge', 'heart', '9'), card('dodge', 'heart', '10', 'second-dodge')]
  const hp = target.hp
  act(state, source.id, (action) => action.cardId === 'fixture-attack' && action.targetIds[0] === target.id)
  assert.equal(state.pending.playerId, owner.id)
  pass(state)
  act(state, target.id, (action) => action.cardId === 'fixture-dodge')
  watch(state, 'hero_011:粉碎')
  assert.equal(target.hp, hp - 1)
  assert.equal(state.discard.filter(({ id }) => id === 'fixture-dodge').length, 1)
  act(state, source.id, (action) => action.cardId === 'fixture-second' && action.targetIds[0] === target.id)
  assert.equal(state.pending.kind, 'dodge')
  act(state, target.id, (action) => action.cardId === 'fixture-second-dodge')
  assert.equal(target.hp, hp - 1)
})

test('贤助替换判定后，延时计策用新牌结算并保留实体牌归属', () => {
  const state = game(['hero_025', 'hero_013'])
  const [owner, receiver] = state.players
  owner.hand = [card('dodge', 'club', '5')]
  receiver.hand = []
  receiver.judgment = [card('skipPlay', 'spade', 'A')]
  state.deck.push(card('attack', 'heart', '5'))
  act(state, owner.id, ({ type }) => type === 'end')
  watch(state, 'hero_025:贤助')
  assert.equal(state.turn.playerId, owner.id)
  assert.equal(state.log.findLast(({ type }) => type === 'judge').card.id, 'fixture-dodge')
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-attack'))
  assert.ok(state.discard.some(({ id }) => id === 'fixture-dodge'))
})

test('秃威失败交牌会禁用同色手牌，使用者在该回合结束时翻面', () => {
  const state = game(['hero_013', 'hero_029'])
  const [receiver, owner] = state.players
  receiver.hand = [card('attack', 'heart', '4'), card('attack', 'spade', '8', 'black-attack')]
  state.deck.push(card('attack', 'spade', 'A', 'draw-two'), card('attack', 'spade', '2', 'draw-one'), card('attack', 'diamond', '7', 'bald-verdict'))
  const hp = owner.hp
  watch(state, 'hero_029:秃威')
  while (state.pending) pass(state)
  assert.equal(owner.hp, hp - 1)
  const actions = getLegalActions(state, receiver.id)
  assert.ok(!actions.some(({ cardId }) => cardId === 'fixture-attack'))
  assert.ok(actions.some(({ cardId }) => cardId === 'fixture-black-attack'))
  act(state, receiver.id, ({ type }) => type === 'end')
  if (state.turn.phase === 'discard') act(state, receiver.id, ({ type }) => type === 'discard')
  assert.equal(owner.flipped, false)
  assert.ok(state.log.some(({ type, actorId, message }) => type === 'turn' && actorId === owner.id && message.includes('跳过')))
})

test('假压重指定来源后，使用新来源的火候判定结算伤害', () => {
  const state = game(['hero_014', 'hero_013', 'hero_055', 'hero_013'])
  const [owner, target, cooks, source] = state.players
  owner.hand = [card('dodge', 'diamond', '7')]
  state.deck.push(card('attack', 'spade', '4'))
  const hp = target.hp
  applyAction(state, owner.id, { type: 'force', operation: 'damage', targetId: target.id, sourceId: source.id, amount: 1 }, { hostId: owner.id })
  watch(state, 'hero_014:假压', ({ targetIds }) => targetIds[0] === cooks.id)
  assert.equal(state.pending?.skillId, 'hero_055:下毒')
  pass(state)
  assert.equal(target.hp, hp - 2)
  assert.equal(state.log.findLast(({ type }) => type === 'damage').actorId, cooks.id)
})

test('老大招募、小弟代打与伤害转移走完整结算链', () => {
  const state = game(['hero_033', 'hero_005', 'hero_013'], ['lord', 'guard', 'rebel'])
  const [boss, helper, opponent] = state.players
  boss.hand = [card('attack', 'spade', 'A'), card('heal', 'heart', 'A')]
  helper.hand = [card('drawTwo', 'heart', '5'), card('dodge', 'heart', 'Q')]
  opponent.hand = []
  act(state, boss.id, ({ skillId, targetIds }) => skillId === 'hero_033:老大' && targetIds[0] === helper.id)
  watch(state, 'hero_033:老大', ({ cardIds }) => cardIds[0] === 'fixture-drawTwo')
  watch(state, 'hero_033:老大', ({ cardIds }) => cardIds[0] === 'fixture-heal')
  watch(state, 'hero_033:老大', ({ cardIds }) => cardIds[0] === 'fixture-drawTwo')
  watch(state, 'hero_033:老大', ({ value }) => value === 'hero_005:收大小本')
  assert.ok(boss.extraSkills.includes('hero_005:收大小本'))

  const attack = card('attack', 'club', '7', 'enemy-attack')
  opponent.hand.push(attack)
  state.turn.playerId = opponent.id
  act(state, opponent.id, ({ cardId, targetIds }) => cardId === attack.id && targetIds[0] === boss.id)
  act(state, boss.id, ({ skillId }) => skillId === 'hero_033:手眼通天')
  watch(state, 'hero_033:手眼通天')
  assert.ok(state.discard.some(({ id }) => id === 'fixture-dodge'))

  const hp = boss.hp
  const helperHp = helper.hp
  applyAction(state, boss.id, { type: 'force', operation: 'damage', targetId: helper.id, amount: 1, sourceId: opponent.id }, { hostId: boss.id })
  assert.equal(boss.hp, hp - 1)
  assert.equal(helper.hp, helperHp)
  assert.equal(boss.flags.recruits.length, 0)
  assert.ok(!boss.extraSkills.includes('hero_005:收大小本'))
})

test('大傻阵亡仍能继续操作，且显示零手牌上限', () => {
  const state = game(['hero_013', 'hero_041', 'hero_013'])
  const [host, ghost] = state.players
  ghost.hand = []
  ghost.equipment = [card('badge', 'club', 'A')]
  applyAction(state, host.id, { type: 'force', operation: 'setHp', targetId: ghost.id, amount: 0 }, { hostId: host.id })
  while (state.pending) pass(state)
  assert.ok(!state.result && ghost.flags.ghost && ghost.alive)
  assert.equal(getPlayerView(state, ghost.id).players.find(({ id }) => id === ghost.id).handLimit, 0)
  assert.equal(ghost.equipment.length, 1)
  act(state, host.id, ({ type }) => type === 'end')
  if (state.turn.phase === 'discard') act(state, host.id, ({ type }) => type === 'discard')
  act(state, ghost.id, ({ type }) => type === 'end')
  act(state, ghost.id, ({ type }) => type === 'discard')
  assert.equal(ghost.equipment.length, 0)
  assert.ok(state.discard.some(({ id }) => id === 'fixture-badge'))
})

function recruitSkill(state, boss, helper, skillId) {
  boss.hand = [card('attack', 'spade', 'A', 'boss-payment'), card('dodge', 'club', 'Q', 'boss-spare')]
  helper.hand = [card('drawTwo', 'heart', 'Q', 'recruit-payment')]
  act(state, boss.id, action => action.skillId === 'hero_033:老大' && action.targetIds.includes(helper.id))
  watch(state, 'hero_033:老大', action => action.cardIds[0] === 'fixture-recruit-payment')
  watch(state, 'hero_033:老大', action => action.cardIds[0] === 'fixture-boss-payment')
  watch(state, 'hero_033:老大', action => action.cardIds[0] === 'fixture-recruit-payment')
  watch(state, 'hero_033:老大', action => action.value === skillId)
}

test('刘少可获得小弟借来的非锁定技，实际发动后双方各摸一张', () => {
  const state = game(['hero_033', 'hero_002', 'hero_013'])
  const [boss, helper, rival] = state.players
  helper.extraSkills = ['hero_005:收大小本', 'hero_006:巧克力']
  helper.disabledSkills = ['hero_006:巧克力']
  rival.hand = [card('heal', 'heart', 'Q', 'rival-heal')]
  recruitSkill(state, boss, helper, 'hero_005:收大小本')
  assert.deepEqual(boss.extraSkills, ['hero_005:收大小本'])
  assert.match(state.log.at(-1).message, /获得「收大小本」/)
  const before = [boss.hand.length, helper.hand.length, state.lastLogId]
  act(state, boss.id, action => action.skillId === 'hero_005:收大小本' && action.targetIds.includes(rival.id))
  assert.equal(boss.hand.length, before[0] + 2)
  assert.equal(helper.hand.length, before[1] + 1)
  assert.deepEqual(state.log.filter(entry => entry.type === 'draw' && entry.id > before[2]).map(entry => entry.actorId),
    [boss.id, helper.id])
})

test('后获得的警觉正常初始化，解除老大关系保留另一来源的同名技能', () => {
  const { grantSkills } = require('../game/skills')
  const { api } = require('../game/state')
  const state = game(['hero_033', 'hero_015', 'hero_013'])
  const [boss, helper, opponent] = state.players
  const guard = card('drawTwo', 'heart', 'Q', 'acquired-guard')
  state.deck.push(guard)
  recruitSkill(state, boss, helper, 'hero_015:警觉')
  assert.ok(boss.sideCards.some(item => item.guard && item.id === guard.id))
  grantSkills({ state, api, player: boss }, 'additional-test-source', ['hero_015:警觉'])
  applyAction(state, boss.id, { type: 'force', operation: 'damage', targetId: helper.id, sourceId: opponent.id, amount: 1 }, { hostId: boss.id })
  assert.equal(boss.flags.recruits.length, 0)
  assert.deepEqual(boss.extraSkills, ['hero_015:警觉'])
  grantSkills({ state, api, player: boss }, 'additional-test-source', [])
  assert.deepEqual(boss.extraSkills, [])
})

test('老大可以获得实现为钩子的可选技能「御雷」', () => {
  const state = game(['hero_033', 'hero_010', 'hero_013'])
  const [boss, helper, opponent] = state.players
  recruitSkill(state, boss, helper, 'hero_010:御雷')
  boss.hand.push(card('lightning', 'spade', '8', 'lightning'))
  assert.ok(getLegalActions(state, boss.id).some(action => action.cardId === 'fixture-lightning' && action.targetIds?.[0] === opponent.id))
});
