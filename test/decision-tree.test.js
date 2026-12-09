
const test = require('node:test')
const assert = require('node:assert/strict')
const { createGame, applyAction, getLegalActions } = require('../game')
const { rankTreeOptions } = require('../game/bots')
const { prepareFeatures, optionFeatures, STATE, ACTION } = require('../game/tree-features')
const { loadModel, decisionFeatures, predict, choosePolicyIndex, sampleIndex } = require('../game/tree-inference')
const { chooseTrainedBotAction, decideWithModel, usesModel } = require('../game/trained-bots')
const { heroAdjustment } = require('../game/hero-tactics')
const { join } = require('node:path')

function setup(mode, ids) {
  return createGame({ mode, seed:'model-regression', players: ids.map((characterId, index) => ({
    id: String(index), name: '席' + index, characterId, difficulty:'expert',
  })) })
}

function describeCurrent(state, id) {
  const decision = rankTreeOptions(state, id)
  const observation = prepareFeatures(state, id)
  return [
    [...observation.vector],
    decision.branches.map(({ action, score }) => [action, score, [...optionFeatures(observation, action, score).features]]),
  ]
}

test('决策树的有效特征不依赖未公开角色身份、手牌牌面或牌堆排列', () => {
  const state = setup('identity', ['hero_002','hero_017','hero_013','hero_048','hero_077'])
  const id = state.pending?.playerId || state.turn.playerId
  const before = describeCurrent(state, id)
  const hidden = state.players.filter(p => p.id !== id && p.role !== 'lord')
  const roles = hidden.map(p => p.role)
  hidden.forEach((p, index) => { p.role = roles[(index + 1) % roles.length] })
  for (const p of state.players) if (p.id !== id) {
    p.hand.reverse()
    for (const card of p.hand) {
      card.kind = card.kind === 'dodge' ? 'heal' : 'dodge'
      card.rank = 'K'
      card.suit = 'heart'
    }
  }
  state.deck.reverse()
  const after = describeCurrent(state, id)
  assert.deepEqual(after, before)
  assert.equal(before[0].length, STATE)
  for (const [, , vector] of before[1]) {
    assert.equal(vector.length, ACTION)
    assert.ok(vector.every(Number.isFinite))
  }
})

test('决策树生成的牌堆排序保留全部私下看见的牌', () => {
  const state = setup('duel', ['hero_008', 'hero_017'])
  const action = rankTreeOptions(state, '0')
  const ids = new Set(state.pending.data.cards.map(card=>card.id))
  for (const branch of action.branches) {
    assert.deepEqual(new Set([...branch.action.topIds, ...branch.action.bottomIds]), ids)
    const copy = structuredClone(state)
    assert.doesNotThrow(() => applyAction(copy, '0', branch.action))
  }
  const observation = prepareFeatures(state, '0')
  const candidate = action.branches.find(branch => branch.action.topIds.length >= 2)
  assert.ok(candidate)
  const original = candidate.action
  const reversed = { ...original, topIds: [...original.topIds].reverse() }
  assert.notDeepEqual([...optionFeatures(observation, original, 0).features],
    [...optionFeatures(observation, reversed, 0).features])
})

test('场内模型的意图、目标和操作分数合成后只会返回规则候选', () => {
  const model = loadModel(join(__dirname, '../models/decision-tree/tree-v2-cf.json'))
  const state = setup('duel', ['hero_008', 'hero_017'])
  const ranked = rankTreeOptions(state, '0')
  const vectors = decisionFeatures(state, '0', ranked, model)
  const prediction = predict(model, vectors, true)
  assert.equal(prediction.paths.length, ranked.branches.length)
  prediction.paths.forEach((path, index) => {
    assert.ok(Math.abs(path.intent + path.target + path.operation - prediction.logits[index]) < 1e-5)
  })
  const selected = decideWithModel(state, '0', model, .32, .36, ranked)
  assert.ok(ranked.branches.some(branch => branch.action === selected.action))
  assert.doesNotThrow(() => applyAction(state, '0', selected.action))
})

test('保守门槛保留濒死救援方向，仍能在可行材料之间改选', () => {
  const ranked = { branches: [
    { action: { type: 'respond', cardId: 'first' }, score: 9 },
    { action: { type: 'pass' }, score: 0 },
    { action: { type: 'respond', cardId: 'second' }, score: 8 },
  ] }
  const state = { pending: { kind: 'rescue' } }
  assert.equal(choosePolicyIndex(state, ranked, [2, 7, 2.2], .36), 0)
  assert.equal(choosePolicyIndex(state, ranked, [2, 7, 2.8], .36), 2)
})

test('窗口与阵营调参只启用对应的场内策略', () => {
  const state = { pending: { kind: 'skill' }, turn: { phase: 'play' },
    players: [{ id: 'a', role: 'farmer' }, { id: 'b', role: 'landlord' }] }
  const policy = { windows: ['skill'], roles: ['farmer'] }
  assert.equal(usesModel(state, 'a', policy), true)
  assert.equal(usesModel(state, 'b', policy), false)
  state.pending = null
  assert.equal(usesModel(state, 'a', policy), false)
  assert.equal(usesModel(state, 'a', {}), true)
})

test('Phys 专项只在复测所覆盖的阵容和人数启用', () => {
  const profile = { blend: 1, recipe: 'phys-cycle', seats: 3, requiresCharacters: ['hero_060', 'hero_072'] }
  const matching = setup('landlord', ['hero_073', 'hero_060', 'hero_072'])
  const random = setup('landlord', ['hero_073', 'hero_060', 'hero_041'])
  assert.equal(typeof heroAdjustment('hero_073', profile, matching), 'function')
  assert.equal(heroAdjustment('hero_073', profile, random), undefined)
  assert.equal(heroAdjustment('hero_073', { ...profile, seats: 4 }, matching), undefined)
})

test('训练模型入口可推进斗地主和全程的合法窗口', () => {
  const state = setup('landlord', ['hero_032','hero_064','hero_077'])
  for (let i = 0; !state.result && i < 1800; i++) {
    const actor = state.pending?.playerId || state.turn.playerId
    const action = chooseTrainedBotAction(state, actor)
    assert.ok(action, '存在待处理操作时必须产生合法动作')
    assert.ok(getLegalActions(state, actor).length)
    applyAction(state, actor, action)
  }
  assert.ok(state.result)
})

test('离散采样返回对应的行为概率，供自博弈裁剪更新复算', () => {
  const uniform = [0, 0, 0, 0]
  assert.deepEqual(sampleIndex(uniform, .6), { index: 2, logp: -Math.log(4) })
})

