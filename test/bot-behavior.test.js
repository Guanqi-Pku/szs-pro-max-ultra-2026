const assert = require('node:assert/strict')
const test = require('node:test')
const { createGame, applyAction, chooseBotAction, getCatalog, getLegalActions } = require('../game')
const { makeCard } = require('../game/cards')

const levels = ['easy', 'normal', 'hard', 'expert']
const ordinaryHeroes = ['hero_001', 'hero_007', 'hero_010', 'hero_011', 'hero_025']

function setup(mode, difficulty, size) {
  const roles = ['lord', 'guard', 'rebel', 'rebel', 'renegade']
  return createGame({
    players: ordinaryHeroes.slice(0, size).map((characterId, index) => ({
      id: String(index), name: '玩家 ' + index, characterId, difficulty, isBot: true,
      role: mode === 'identity' ? roles[index] : undefined,
    })),
    mode,
    seed: 184,
    packs: ['core', 'storm', 'equipment'],
  })
}

function card(kind, id) {
  return makeCard(kind, id, 'spade', '5')
}

test('四档均保留各自难度，并避免选择同队角色为普通攻击目标', () => {
  for (const difficulty of levels) {
    const state = setup('teams', difficulty, 4)
    const [actor, enemy, ally] = state.players
    assert.equal(actor.difficulty, difficulty)
    assert.equal(state.turn.playerId, actor.id)
    actor.hand = [card('attack', 'attack-fixture')]
    actor.equipment = [card('longbow', 'equipment-fixture')]
    enemy.hp = 1
    assert.ok(getLegalActions(state, actor.id).some(action => action.targetIds?.includes(ally.id)))
    const next = chooseBotAction(state, actor.id)
    assert.equal(next.type, 'play', difficulty)
    assert.notEqual(next.targetIds[0], ally.id, difficulty)
  }
})

test('进阶和大师选择不依赖尚未公开的身份、手牌牌面或牌堆顺序', () => {
  for (const difficulty of ['hard', 'expert']) {
    const state = setup('identity', difficulty, 5)
    const [actor, first, second] = state.players
    actor.hand = [card('drawTwo', 'analysis-draw'), card('attack', 'analysis-attack'), card('duel', 'analysis-duel')]
    actor.equipment = [card('longbow', 'analysis-equipment')]
    const changed = structuredClone(state)
    ;[changed.players[1].role, changed.players[2].role] = [second.role, first.role]
    changed.players[1].hand = first.hand.map((_, index) => card('heal', 'invisible-heal-' + index))
    changed.players[2].hand = second.hand.map((_, index) => card('dodge', 'invisible-dodge-' + index))
    changed.deck.reverse()
    const actual = chooseBotAction(state, actor.id)
    assert.ok(getLegalActions(state, actor.id).some(action => JSON.stringify(action) === JSON.stringify(actual)))
    assert.deepEqual(chooseBotAction(changed, actor.id), actual, difficulty)
  }
})

test('进阶和大师优先攻击可受伤目标，避免向已阵亡的鬼魂浪费突袭', () => {
  for (const difficulty of ['hard', 'expert']) {
    const state = setup('teams', difficulty, 4)
    const [actor, ghost, , enemy] = state.players
    ghost.hp = 0
    ghost.flags.ghost = true
    enemy.hp = 1
    actor.hand = [card('attack', 'attack-ghost-test')]
    const action = chooseBotAction(state, actor.id)
    assert.equal(action.type, 'play', difficulty)
    assert.deepEqual(action.targetIds, [enemy.id], difficulty)
  }
})

test('贴心所在组队阵容在目标离场后仍可继续由陪练结算', () => {
  const state = createGame({
    players: ['hero_008', 'hero_031', 'hero_033', 'hero_055'].map((characterId, index) => ({
      id: String(index), name: '测试席 ' + index, characterId, difficulty: index % 2 ? 'hard' : 'expert', isBot: true,
    })),
    mode: 'teams',
    seed: 'strength-v1:teams:218:0',
  })
  for (let index = 0; index < 180 && !state.result; index++) {
    const actor = state.pending?.playerId ?? state.turn.playerId
    const action = chooseBotAction(state, actor)
    assert.ok(action, '对局必须有合法的陪练操作')
    applyAction(state, actor, action)
  }
})

test('反制窗口的目标已离场时陪练选择放弃', () => {
  const state = createGame({
    players: ['hero_002', 'hero_047', 'hero_061', 'hero_065'].map((characterId, index) => ({
      id: String(index), name: '测试席 ' + index, characterId, difficulty: 'expert', isBot: true,
    })),
    mode: 'teams', packs: ['core'], seed: 24863,
  })
  const [actor, source, , target] = state.players
  target.alive = false
  actor.hand = [makeCard('counter', 'stranded-counter', 'spade', 'Q')]
  state.pending = {
    kind: 'counter', playerId: actor.id, targetId: target.id, sourceId: source.id,
    effect: { type: 'trick', kind: 'strip', sourceId: source.id, targetId: target.id },
    remaining: [],
  }
  assert.ok(getLegalActions(state, actor.id).some(action => action.cardId === 'stranded-counter'))
  assert.deepEqual(chooseBotAction(state, actor.id), { type: 'pass' })
  applyAction(state, actor.id, { type: 'pass' })
  assert.equal(state.pending, null)
})

test('陪练的踢球不会用一点体力上限虚拟治疗仅差一点的体力', () => {
  const state = createGame({
    players: ['hero_060', 'hero_035'].map((characterId, index) => ({
      id: String(index), name: '测试席 ' + index, characterId, difficulty: 'expert', isBot: true,
    })),
    mode: 'duel',
    seed: 184,
  })
  const [actor] = state.players
  actor.flags.fit = true
  actor.hp = actor.maxHp - 1
  actor.disabledSkills.push('hero_060:瘦身')
  actor.hand = []
  const heal = action => action.skillId === 'hero_060:踢球' && action.value === 'heal'
  assert.ok(getLegalActions(state, actor.id).some(heal))
  assert.ok(!heal(chooseBotAction(state, actor.id)))
})
