const assert = require('node:assert/strict')
const test = require('node:test')
const { createGame, applyAction, chooseBotAction, getLegalActions, getPlayerView } = require('../game')
const { makeCard } = require('../game/cards')

function game(heroes, mode = 'duel') {
  return createGame({ mode, packs: ['core', 'storm', 'equipment', 'campus'], seed: 75,
    players: heroes.map((characterId, seat) => ({ id: String(seat), name: `座位${seat}`, characterId })) })
}

function card(kind, suit = 'heart', id = kind) {
  return makeCard(kind, id, suit, '5')
}

function act(state, actor, predicate) {
  const action = getLegalActions(state, actor.id).find(predicate)
  assert.ok(action, JSON.stringify({ pending: state.pending?.kind, legal: getLegalActions(state, actor.id) }))
  applyAction(state, actor.id, action)
}

test('反制耗尽跑步武将的手牌，先补牌与翻面再结算反制', () => {
  const state = game(['hero_007', 'hero_054'])
  const [source, runner] = state.players
  source.hand = [card('drawTwo')]
  runner.hand = [card('counter')]
  state.deck.push(...Array.from({ length: 4 }, (_, i) => card('attack', 'heart', `draw-${i}`)))
  act(state, source, (action) => action.cardId === 'drawTwo')
  const previous = state.lastLogId
  act(state, runner, (action) => action.cardId === 'counter')
  const entries = state.log.filter((entry) => entry.id > previous)
  assert.ok(entries.findIndex(({ type }) => type === 'draw') < entries.findIndex(({ type }) => type === 'counter'))
  assert.equal(runner.hand.length, 4)
  assert.equal(runner.flipped, true)
  assert.equal(source.hand.length, 0)
})

test('火攻弃置最后一张手牌后，跑步先于火焰伤害结算', () => {
  const state = game(['hero_054', 'hero_007'])
  const [source, target] = state.players
  source.hand = [card('fireProbe'), card('dodge')]
  target.hand = [card('attack')]
  act(state, source, (action) => action.cardId === 'fireProbe' && action.targetIds[0] === target.id)
  act(state, target, (action) => action.cardId === 'attack')
  const previous = state.lastLogId
  act(state, source, (action) => action.cardId === 'dodge')
  const entries = state.log.filter((entry) => entry.id > previous)
  assert.ok(entries.findIndex(({ type }) => type === 'draw') < entries.findIndex(({ type }) => type === 'damage'))
  assert.equal(target.hp, target.maxHp - 1)
})

test('隔热服不会恢复已经被文明防止的伤害', () => {
  const state = game(['hero_007', 'hero_044'])
  const [source, target] = state.players
  source.hand = [card('fireAttack')]
  target.hand = []
  target.equipment = [card('vest')]
  target.flags.civilized = { [source.id]: state.turn.number }
  act(state, source, (action) => action.cardId === 'fireAttack')
  act(state, target, (action) => action.type === 'pass')
  assert.equal(target.hp, target.maxHp)
})

test('连环伤害被完全抵消时，接收者维持横置', () => {
  const state = game(['hero_007', 'hero_013', 'hero_044'], 'free')
  const [source, target, chained] = state.players
  source.hand = [card('thunderAttack')]
  target.hand = []
  chained.hand = []
  target.linked = true
  chained.linked = true
  chained.markers.shield = 1
  act(state, source, (action) => action.cardId === 'thunderAttack' && action.targetIds[0] === target.id)
  act(state, target, (action) => action.type === 'pass')
  assert.equal(target.hp, target.maxHp - 1)
  assert.equal(target.linked, false)
  assert.equal(chained.hp, chained.maxHp)
  assert.equal(chained.linked, true)
})

test('五谷丰登在首个无懈窗口前公开翻出的牌', () => {
  const state = game(['hero_007', 'hero_013'])
  const [source, opponent] = state.players
  source.hand = [card('supplyDraft')]
  opponent.hand = [card('counter')]
  const expected = state.deck.slice(-2).reverse().map(({ id }) => id)
  act(state, source, (action) => action.cardId === 'supplyDraft')
  assert.equal(state.pending.kind, 'counter')
  const exposure = getPlayerView(state, opponent.id).log.findLast(({ type }) => type === 'reveal')
  assert.deepEqual(exposure?.cards?.map(({ id }) => id), expected)
})

test('折射盾成功提供第一张闪后仍能判定第二张闪', () => {
  const state = game(['hero_013', 'hero_007'])
  const [source, target] = state.players
  source.hand = [card('attack')]
  target.hand = []
  target.equipment = [card('shield')]
  state.deck.push(card('dodge', 'heart', 'verdict-2'), card('dodge', 'heart', 'verdict-1'))
  act(state, source, (action) => action.cardId === 'attack')
  assert.equal(state.pending.required, 2)
  act(state, target, (action) => action.equipment === 'shield')
  assert.equal(state.pending.required, 1)
  act(state, target, (action) => action.equipment === 'shield')
  assert.equal(target.hp, target.maxHp)
})

test('重铸铁索只摸一张，不计入用牌且不触发起舞', () => {
  const state = game(['hero_035', 'hero_007'])
  const [source, target] = state.players
  source.hand = [card('link')]
  target.hand = []
  const top = state.deck.at(-1).id
  act(state, source, (action) => action.cardId === 'link' && !action.as && !action.targetIds)
  assert.deepEqual(source.hand.map(({ id }) => id), [top])
  assert.equal(state.turn.plays, 0)
  assert.equal(state.pending, null)
  assert.equal(state.discard.some(({ id }) => id === 'link'), true)
})

test('已结算的锦囊进入弃牌堆，不视为弃置手牌', () => {
  const state = game(['hero_007', 'hero_040'])
  const [source, target] = state.players
  source.hand = [card('drawTwo')]
  target.hand = []
  act(state, source, (action) => action.cardId === 'drawTwo')
  assert.equal(source.hand.length, 2)
  assert.equal(state.pending, null)
  assert.equal(state.discard.some(({ id }) => id === 'drawTwo'), true)
})

test('跑步重洗牌堆时不会摸回仍在结算的闪', () => {
  let state = game(['hero_011', 'hero_054'])
  const [source, runner] = state.players
  source.hand = [card('attack')]
  runner.hand = [card('dodge')]
  state.deck = []
  state.discard = []
  act(state, source, (action) => action.cardId === 'attack')
  act(state, source, (action) => action.type === 'pass')
  act(state, runner, (action) => action.cardId === 'dodge')
  assert.equal(state.pending?.skillId, 'hero_011:粉碎')
  assert.equal(runner.hand.length, 0)
  state = JSON.parse(JSON.stringify(state))
  act(state, source, (action) => action.skillId === 'hero_011:粉碎')
  assert.equal(state.discard.filter(({ id }) => id === 'dodge').length, 1)
  assert.equal(state.players[1].hp, 3)
})

test('虚拟 Agent 铁索只能指定目标，不能拿来重铸', () => {
  const state = game(['hero_077', 'hero_007'])
  const [owner] = state.players
  owner.hand = [card('link')]
  act(state, owner, (action) => action.skillId === 'hero_077:Vibe Research' && action.value === 'register')
  const links = getLegalActions(state, owner.id).filter((action) => action.skillId === 'hero_077:Vibe Research' && action.value === 'use')
  assert.ok(links.length > 0)
  assert.ok(links.every(({ targetIds }) => targetIds.length > 0))
})

test('虚拟 Agent 桃触发升迁，实体 Agent 仍留在武将牌旁', () => {
  const state = game(['hero_077', 'hero_071'])
  const [owner, principal] = state.players
  owner.hp--
  owner.hand = [card('heal')]
  act(state, owner, (action) => action.skillId === 'hero_077:Vibe Research' && action.value === 'register')
  const before = principal.markers.升迁 || 0
  act(state, owner, (action) => action.skillId === 'hero_077:Vibe Research' && action.value === 'use')
  assert.equal(owner.hp, owner.maxHp)
  assert.equal(principal.markers.升迁, before + 1)
  assert.equal(owner.sideCards.find(({ id }) => id === 'heal')?.exhausted, true)
  assert.equal(state.discard.some(({ id }) => id === 'heal'), false)
})

test('虚拟 Agent 闪也触发升迁和应答结算', () => {
  const state = game(['hero_007', 'hero_077', 'hero_071'], 'free')
  const [source, owner, principal] = state.players
  source.hand = [card('attack')]
  owner.hand = []
  owner.sideCards = [{ ...card('dodge'), campusAgent: true, public: true }]
  principal.hand = []
  act(state, source, (action) => action.cardId === 'attack' && action.targetIds[0] === owner.id)
  const before = principal.markers.升迁 || 0
  act(state, owner, (action) => action.skillId === 'hero_077:Vibe Research' && action.value === 'respond')
  assert.equal(owner.hp, owner.maxHp)
  assert.equal(principal.markers.升迁, before + 1)
  assert.equal(owner.sideCards.find(({ id }) => id === 'dodge')?.exhausted, true)
})

test('陪练能处理执教的新目标转移窗口', () => {
  const state = game(['hero_013', 'hero_071', 'hero_076'], 'free')
  const [source, principal] = state.players
  source.hand = [card('attack')]
  principal.hand = [card('duel', 'spade')]
  act(state, source, (action) => action.cardId === 'attack' && action.targetIds[0] === principal.id)
  assert.equal(state.pending?.skillId, 'hero_071:执教')
  assert.ok(getLegalActions(state, principal.id).some((action) => action.type === 'skill'))
  const action = chooseBotAction(state, principal.id)
  assert.doesNotThrow(() => applyAction(state, principal.id, action))
})

test('旧存档的无目标实体铁索继续按重铸处理', () => {
  const state = game(['hero_024', 'hero_007'])
  const [source] = state.players
  source.hand = [card('dodge')]
  state.effects = [{ type: 'cardPlay', card: card('link'), kind: 'link', targets: [], sourceId: source.id }]
  state.pending = { kind: 'skill', playerId: source.id, skillId: 'hero_024:偏科', options: [], data: {} }
  const restored = JSON.parse(JSON.stringify(state))
  act(restored, restored.players[0], (action) => action.type === 'pass')
  assert.equal(restored.players[0].linked, false)
  assert.equal(restored.players[0].hand.length, 2)
})

test('手牌变动技能提前结束牌局时，处理中的杀与闪归入弃牌堆', () => {
  const state = game(['hero_013', 'hero_061'])
  const [source, target] = state.players
  source.hp = 1
  source.hand = [card('attack')]
  target.hand = [card('dodge'), card('duel', 'spade'), card('heal')]
  state.deck = [card('attack', 'spade', 'verdict')]
  state.discard = []
  act(state, source, (action) => action.cardId === 'attack')
  act(state, target, (action) => action.cardId === 'dodge')
  assert.equal(state.pending?.skillId, 'hero_061:杰青')
  act(state, target, (action) => action.skillId === 'hero_061:杰青' && action.cardIds?.includes('duel'))
  while (state.pending?.kind === 'rescue') {
    act(state, state.players.find(({ id }) => id === state.pending.playerId), (action) => action.type === 'pass')
  }
  assert.deepEqual(state.result?.winnerIds, [target.id])
  assert.equal(state.discard.filter(({ id }) => id === 'attack' || id === 'dodge').length, 2)
})

test('赃物转化为锦囊后进入弃牌堆，仍触发贪赃', () => {
  const state = game(['hero_040', 'hero_072'])
  const [source, target] = state.players
  source.hand = [{ ...card('attack', 'club', 'contraband'), kind: 'contraband', name: '赃物' }, card('attack', 'club')]
  target.hand = [card('dodge')]
  act(state, source, (action) => action.cardId === 'contraband' && action.as === 'strip')
  act(state, source, (action) => action.type === 'respond' && action.value === 'hand')
  if (state.pending?.skillId === 'hero_040:捡垃圾') act(state, source, (action) => action.type === 'pass')
  assert.equal(state.pending?.skillId, 'hero_072:贪赃')
  assert.equal(state.pending?.playerId, source.id)
})

test('裁定创建手牌先处理求谅，再恢复原来的濒死应答', () => {
  const state = game(['hero_031', 'hero_007'])
  const [host, other] = state.players
  host.hand = []
  other.hand = []
  other.hp = 1
  const force = (operation, details) => applyAction(state, host.id, { type: 'force', operation, ...details }, { hostId: host.id })
  force('damage', { targetId: other.id })
  assert.equal(state.pending?.kind, 'rescue')
  force('print', { targetId: host.id, cardKind: 'heal', suit: 'heart', rank: 'A' })
  assert.equal(state.pending?.skillId, 'hero_031:求谅')
  act(state, host, (action) => action.skillId === 'hero_031:求谅' && action.type === 'skill')
  assert.equal(state.pending?.kind, 'rescue')
  assert.equal(host.hand.length, 0)
})
