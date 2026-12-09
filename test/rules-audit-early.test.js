const assert = require('node:assert/strict')
const test = require('node:test')
const { createGame, applyAction, getLegalActions } = require('../game')
const { makeCard } = require('../game/cards')

function game(characterIds) {
  const state = createGame({
    mode: 'free', packs: ['core', 'storm', 'equipment'], seed: 221,
    players: characterIds.map((characterId, index) => ({ id: `p${index}`, name: `玩家${index}`, characterId })),
  })
  for (const player of state.players) player.hand = []
  return state
}

function card(kind, suit, rank, id = kind) {
  return makeCard(kind, `fixture-${id}`, suit, rank)
}

function act(state, actorId, predicate) {
  const legal = getLegalActions(state, actorId)
  const action = legal.find(predicate)
  assert.ok(action, JSON.stringify({ pending: state.pending, legal }))
  applyAction(state, actorId, action)
}

function pass(state, actorId = state.pending.playerId) {
  act(state, actorId, ({ type }) => type === 'pass')
}

test('月亮取走红桃判定牌并重判，同一判定只发动一次', () => {
  const state = game(['hero_001', 'hero_013'])
  const [owner, opponent] = state.players
  opponent.judgment = [card('skipPlay', 'club', '8', 'moon-delay')]
  state.deck.push(card('dodge', 'heart', '8', 'moon-redraw'), card('attack', 'heart', '9', 'moon-first'))
  act(state, owner.id, ({ type }) => type === 'end')
  assert.equal(state.pending?.skillId, 'hero_001:月亮')
  act(state, owner.id, ({ value }) => value === 'redraw')

  assert.equal(state.turn.phase, 'play')
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-moon-first'))
  assert.ok(state.discard.some(({ id }) => id === 'fixture-moon-redraw'))
})

test('月亮可用红桃牌交换非红桃判定牌', () => {
  const state = game(['hero_001', 'hero_013'])
  const [owner, opponent] = state.players
  owner.hand = [card('dodge', 'heart', '5', 'moon-payment')]
  opponent.judgment = [card('skipPlay', 'club', '8', 'moon-delay')]
  state.deck.push(card('attack', 'spade', '9', 'moon-first'))
  act(state, owner.id, ({ type }) => type === 'end')
  assert.equal(state.pending?.skillId, 'hero_001:月亮')
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-moon-payment')

  assert.equal(state.turn.phase, 'play')
  assert.deepEqual(owner.hand.map(({ id }) => id), ['fixture-moon-first'])
  assert.ok(state.discard.some(({ id }) => id === 'fixture-moon-payment'))
})

test('起舞以改判后的花色决定是否再次使用刚结算的牌', () => {
  const state = game(['hero_035', 'hero_025'])
  const [owner, judge] = state.players
  owner.hand = [card('drawTwo', 'heart', '5')]
  judge.hand = [card('dodge', 'heart', 'Q', 'dance-replacement')]
  state.deck.push(card('attack', 'spade', 'K', 'replay-a'), card('attack', 'club', 'J', 'replay-b'),
    card('dodge', 'club', '8', 'dance-verdict'), card('attack', 'spade', '6', 'first-a'), card('attack', 'club', '4', 'first-b'))

  act(state, owner.id, ({ cardId }) => cardId === 'fixture-drawTwo')
  act(state, owner.id, ({ value }) => value === 'judge')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-dance-replacement')
  assert.deepEqual(owner.hand.map(({ id }) => id), ['fixture-first-b', 'fixture-first-a', 'fixture-replay-b', 'fixture-replay-a'])
})

test('鸡汤按下家开始逐个判定，并按改判结果结算', () => {
  const state = game(['hero_005', 'hero_013', 'hero_025'])
  const [owner, first, judge] = state.players
  first.hp = 3
  judge.hand = [card('dodge', 'heart', 'Q', 'soup-replacement')]
  state.deck.push(card('attack', 'diamond', 'J', 'soup-second'), card('attack', 'club', '8', 'soup-first'))

  act(state, owner.id, ({ skillId }) => skillId === 'hero_005:鸡汤')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-soup-replacement')
  assert.equal(first.hp, first.maxHp)
  if (state.pending?.skillId === 'hero_025:贤助') pass(state, judge.id)
  assert.deepEqual(state.log.filter(({ reason, type, message }) => reason === '鸡汤' && type === 'judge' && message.includes('结果')).map(({ actorId }) => actorId), [first.id, judge.id])
})

test('反咬判成方块时取得最终判定牌', () => {
  const state = game(['hero_013', 'hero_017', 'hero_025'])
  const [source, owner, judge] = state.players
  owner.hand = [card('attack', 'spade', '5'), card('dodge', 'club', '7')]
  judge.hand = [card('dodge', 'diamond', 'Q', 'bite-replacement')]
  state.deck.push(card('attack', 'club', '8', 'bite-verdict'))
  applyAction(state, source.id, { type: 'force', operation: 'damage', targetId: owner.id, sourceId: source.id }, { hostId: source.id })
  act(state, owner.id, ({ skillId }) => skillId === 'hero_017:反咬')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-bite-replacement')

  assert.ok(owner.hand.some(({ id }) => id === 'fixture-bite-replacement'))
  assert.ok(judge.hand.some(({ id }) => id === 'fixture-bite-verdict'))
})

test('八卦可用改判后的红色判定响应突袭', () => {
  const state = game(['hero_041', 'hero_007', 'hero_025'])
  const [source, owner, judge] = state.players
  source.hand = [card('attack', 'club', '5')]
  judge.hand = [card('dodge', 'heart', 'Q', 'bagua-replacement')]
  state.deck.push(card('attack', 'club', '8', 'bagua-verdict'))
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'fixture-attack' && targetIds?.[0] === owner.id)
  act(state, owner.id, ({ skillId }) => skillId === 'hero_007:八卦')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-bagua-replacement')

  assert.equal(owner.hp, owner.maxHp)
  assert.equal(state.pending, null)
})

test('化解按改判后的红桃结果扣减一点体力上限', () => {
  const state = game(['hero_041', 'hero_002', 'hero_025'])
  const [source, owner, judge] = state.players
  source.hand = [card('attack', 'club', '5')]
  owner.hand = [card('focus', 'club', 'J', 'dissolve-cost')]
  judge.hand = [card('dodge', 'heart', 'Q', 'dissolve-replacement')]
  state.deck.push(card('attack', 'club', '8', 'dissolve-verdict'))
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'fixture-attack' && targetIds?.[0] === owner.id)
  act(state, owner.id, ({ cardId, as }) => cardId === 'fixture-dissolve-cost' && as === 'dodge')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-dissolve-replacement')

  assert.equal(owner.hp, 5)
  assert.equal(owner.maxHp, 5)
})

test('白嫖可在出牌阶段选择任意两张 piao 当作急救，并以判定补充新花色', () => {
  const state = game(['hero_038', 'hero_013'])
  const [owner] = state.players
  if (state.pending?.skillId === 'hero_038:白嫖') pass(state, owner.id)
  owner.hp = 2
  owner.sideCards = [
    { ...card('dodge', 'heart', '5', 'piao-heart'), piao: true },
    { ...card('focus', 'club', 'J', 'piao-club'), piao: true },
    { ...card('attack', 'spade', '2', 'piao-spade'), piao: true },
  ]
  state.deck.push(card('dodge', 'diamond', 'Q', 'piao-verdict'))

  act(state, owner.id, ({ skillId, value, cardIds }) => skillId === 'hero_038:白嫖' && value === 'heal' &&
    cardIds.includes('fixture-piao-club') && cardIds.includes('fixture-piao-spade'))

  assert.equal(owner.hp, 3)
  assert.deepEqual(owner.sideCards.map(({ id }) => id), ['fixture-piao-heart', 'fixture-piao-verdict'])
  assert.ok(state.discard.some(({ id }) => id === 'fixture-piao-club'))
  assert.ok(state.discard.some(({ id }) => id === 'fixture-piao-spade'))
})

test('白嫖凑齐四种花色后可以保留 piao', () => {
  const state = game(['hero_013', 'hero_038'])
  const [opponent, owner] = state.players
  if (state.pending?.skillId === 'hero_038:白嫖') pass(state, owner.id)
  opponent.hand = []
  owner.hand = [card('dodge', 'heart', '5', 'piao-heart')]
  owner.sideCards = [
    { ...card('focus', 'club', 'J', 'piao-club'), piao: true },
    { ...card('attack', 'spade', '2', 'piao-spade'), piao: true },
    { ...card('dodge', 'diamond', 'Q', 'piao-diamond'), piao: true },
  ]
  act(state, opponent.id, ({ type }) => type === 'end')
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-piao-heart')
  assert.equal(state.pending?.skillId, 'hero_038:白嫖')
  assert.ok(getLegalActions(state, owner.id).some(({ value }) => value === 'claim'))
  pass(state, owner.id)
  assert.equal(owner.sideCards.length, 4)
})

test('规矩选改判后可用手牌替换本回合判定牌', () => {
  const state = game(['hero_044', 'hero_013'])
  const [owner] = state.players
  owner.hand = [card('dodge', 'heart', '5', 'rule-replacement')]
  owner.judgment = [card('skipPlay', 'diamond', '7', 'rule-delayed')]
  state.deck.push(card('attack', 'spade', '9', 'rule-verdict'))

  act(state, owner.id, ({ value }) => value === 'rejudge')
  assert.equal(state.pending?.skillId, 'hero_044:规矩')
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-rule-replacement')

  assert.equal(state.turn.phase, 'play')
  assert.ok(state.discard.some(({ id }) => id === 'fixture-rule-verdict'))
  assert.ok(state.discard.some(({ id }) => id === 'fixture-rule-replacement'))
})

test('护发可摸牌累加次数，也可使本次不计入次数', () => {
  const state = game(['hero_025', 'hero_013'])
  const [owner, recipient] = state.players
  owner.hand = [card('heal', 'heart', 'K', 'hair-a'), card('dodge', 'heart', 'J', 'hair-b')]
  state.deck.push(card('attack', 'spade', '9', 'hair-draw'))
  const hit = { type: 'force', operation: 'damage', targetId: recipient.id, amount: 2 }
  const protect = () => applyAction(state, owner.id, hit, { hostId: owner.id })

  protect()
  act(state, owner.id, ({ cardIds }) => cardIds?.length === 1)
  act(state, owner.id, ({ value }) => value === 'draw')
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-hair-draw'))
  protect()
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-hair-draw')
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-hair-b')
  act(state, owner.id, ({ value }) => value === 'reset')
  assert.equal(owner.hand.length, 0)
  owner.hand = [card('dodge', 'heart', '2', 'hair-c'), card('dodge', 'heart', '3', 'hair-d')]
  protect()
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-hair-d')
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-hair-c')
  act(state, owner.id, ({ value }) => value === 'reset')
  assert.equal(recipient.hp, recipient.maxHp)
})

test('偏科使用最终判定牌的颜色决定是否获得这张牌', () => {
  const state = game(['hero_024', 'hero_025'])
  const [owner, judge] = state.players
  owner.hand = [card('focus', 'heart', '5'), card('dodge', 'heart', '8', 'study-cost')]
  judge.hand = [card('heal', 'diamond', 'Q', 'study-replacement')]
  state.deck.push(card('attack', 'club', '6', 'study-verdict'), card('dodge', 'spade', '9', 'study-draw'))

  act(state, owner.id, ({ cardId }) => cardId === 'fixture-focus')
  act(state, owner.id, ({ cardIds }) => cardIds?.[0] === 'fixture-study-cost')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-study-replacement')

  assert.deepEqual(owner.hand.map(({ id }) => id), ['fixture-study-draw', 'fixture-study-replacement'])
})

test('巧克力可向两名其他角色各分配一张手牌', () => {
  const state = game(['hero_006', 'hero_041', 'hero_013'])
  const [owner, first, second] = state.players
  if (state.pending?.skillId === 'hero_006:留作业') pass(state, owner.id)
  owner.hand = []
  state.deck.push(card('attack', 'heart', '7', 'gift-a'), card('dodge', 'club', '8', 'gift-b'))
  applyAction(state, owner.id, { type: 'force', operation: 'damage', targetId: owner.id, amount: 1 }, { hostId: owner.id })
  act(state, owner.id, ({ skillId }) => skillId === 'hero_006:巧克力')
  act(state, owner.id, ({ targetIds, cardIds }) => targetIds?.[0] === first.id && cardIds?.[0] === 'fixture-gift-a')
  act(state, owner.id, ({ targetIds, cardIds }) => targetIds?.[0] === second.id && cardIds?.[0] === 'fixture-gift-b')

  assert.deepEqual(first.hand.map(({ id }) => id), ['fixture-gift-a'])
  assert.deepEqual(second.hand.map(({ id }) => id), ['fixture-gift-b'])
})

test('摸鱼免除下一次完整伤害，随后伤害正常结算', () => {
  const state = game(['hero_009', 'hero_041'])
  const [owner, opponent] = state.players
  assert.equal(state.pending?.skillId, 'hero_009:摸鱼')
  act(state, owner.id, ({ value }) => value === 'skip')
  const hp = owner.hp
  const hit = { type: 'force', operation: 'damage', targetId: owner.id, sourceId: opponent.id, amount: 2 }

  applyAction(state, opponent.id, hit, { hostId: opponent.id })
  assert.equal(owner.hp, hp)
  applyAction(state, opponent.id, hit, { hostId: opponent.id })
  assert.equal(owner.hp, hp - 2)
})

test('独占能翻回已翻面的目标', () => {
  const state = game(['hero_023', 'hero_041'])
  const [owner, opponent] = state.players
  while (state.pending?.skillId === 'hero_023:选拔') pass(state, owner.id)
  opponent.flipped = true
  act(state, owner.id, ({ skillId, targetIds }) => skillId === 'hero_023:独占' && targetIds[0] === opponent.id)

  assert.equal(opponent.flipped, false)
  assert.equal(owner.sideCards.filter(({ student }) => student).length, 2)
})

test('住院获救后保留判定花色，之后回复体力移除一个记录', () => {
  const state = game(['hero_013', 'hero_034'])
  const [opponent, owner] = state.players
  owner.hp = 1
  state.deck.push(card('attack', 'club', '8', 'hospital-verdict'))
  applyAction(state, opponent.id, { type: 'force', operation: 'damage', targetId: owner.id, amount: 1 }, { hostId: opponent.id })
  assert.equal(state.pending?.skillId, 'hero_034:住院')
  act(state, owner.id, ({ skillId }) => skillId === 'hero_034:住院')
  assert.equal(owner.hp, 1)
  assert.equal(owner.markers.hospital, 1)

  applyAction(state, opponent.id, { type: 'force', operation: 'heal', targetId: owner.id, amount: 2 }, { hostId: opponent.id })
  assert.equal(owner.hp, 3)
  assert.equal(owner.markers.hospital || 0, 0)
})

test('体能记录出牌阶段打出的辩论应答牌，与前后相邻牌分别比较', () => {
  const state = game(['hero_015', 'hero_041'])
  const [owner, opponent] = state.players
  owner.hand = [card('duel', 'heart', '4'), card('attack', 'heart', '7'), card('focus', 'club', '7')]
  opponent.hand = [card('attack', 'diamond', '9')]
  state.deck.push(card('dodge', 'heart', '3', 'second-draw'), card('dodge', 'club', '3', 'first-draw'))

  act(state, owner.id, ({ cardId }) => cardId === 'fixture-duel')
  act(state, opponent.id, ({ cardId }) => cardId === 'fixture-attack')
  act(state, owner.id, ({ cardId }) => cardId === 'fixture-attack')
  pass(state, opponent.id)

  assert.ok(owner.hand.some(({ id }) => id === 'fixture-first-draw'))
  act(state, owner.id, ({ cardId }) => cardId === 'fixture-focus')
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-second-draw'))
})

test('警觉以改判后的花色决定是否抵消来牌', () => {
  const state = game(['hero_013', 'hero_015', 'hero_025'])
  const [attacker, defender, judge] = state.players
  attacker.hand = [card('attack', 'diamond', '7')]
  defender.sideCards = [{ ...card('dodge', 'heart', '5', 'guard'), guard: true }]
  judge.hand = [card('dodge', 'heart', 'Q', 'replacement')]
  state.deck.push(card('attack', 'spade', '9', 'verdict'))

  act(state, attacker.id, ({ cardId, targetIds }) => cardId === 'fixture-attack' && targetIds[0] === defender.id)
  assert.equal(state.pending?.skillId, 'hero_015:警觉')
  act(state, defender.id, ({ value }) => value === 'heart')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-replacement')
  assert.equal(defender.hp, 3)
  assert.equal(state.pending, null)
})

test('金牌结束阶段按本回合黑色判定数检查，即使准备阶段没有发动', () => {
  const state = game(['hero_036', 'hero_013'])
  const [owner, opponent] = state.players
  assert.equal(state.pending?.skillId, 'hero_036:金牌')
  state.deck.push(...[1, 2, 3].map((i) => card('attack', 'spade', '5', `black-${i}`)))
  for (let i = 0; i < 3; i++) act(state, owner.id, ({ value }) => value === 'black')
  pass(state, owner.id)
  owner.hand = []
  act(state, owner.id, ({ type }) => type === 'end')
  assert.equal(state.turn.playerId, opponent.id)
  opponent.hand = []
  act(state, opponent.id, ({ type }) => type === 'end')
  assert.equal(state.pending?.skillId, 'hero_036:金牌')
  pass(state, owner.id)
  owner.hand = []
  act(state, owner.id, ({ type }) => type === 'end')

  assert.equal(state.pending?.playerId, owner.id)
  assert.equal(state.pending?.skillId, 'hero_036:金牌')
  state.deck.push(card('attack', 'club', '6', 'end-verdict'))
  act(state, owner.id, ({ value }) => value === 'red')
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-end-verdict'))
})

test('金牌根据改判后的黑牌获得牌并继续准备阶段的判定', () => {
  const state = game(['hero_036', 'hero_025'])
  const [owner, judge] = state.players
  judge.hand = [card('dodge', 'club', '8', 'medal-replacement')]
  state.deck.push(card('attack', 'heart', '9', 'medal-original'))

  act(state, owner.id, ({ value }) => value === 'black')
  assert.equal(state.pending?.skillId, 'hero_025:贤助')
  act(state, judge.id, ({ cardIds }) => cardIds?.[0] === 'fixture-medal-replacement')

  assert.equal(state.pending?.skillId, 'hero_036:金牌')
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-medal-replacement'))
  assert.ok(judge.hand.some(({ id }) => id === 'fixture-medal-original'))
})

test('虫飞立即获得已展示的牌，终止时也获得猜错的牌', () => {
  const state = game(['hero_030', 'hero_041'])
  const [owner] = state.players
  state.deck.push(card('attack', 'club', '9', 'wrong'), card('dodge', 'heart', '8', 'won-b'), card('attack', 'spade', '7', 'won-a'))
  act(state, owner.id, ({ value }) => value === 'start')
  act(state, owner.id, ({ value }) => value === 'equal')
  act(state, owner.id, ({ value }) => value === 'larger')

  assert.deepEqual(owner.hand.map(({ id }) => id), ['fixture-won-a', 'fixture-won-b', 'fixture-wrong'])
  assert.equal(owner.flags.insectCards, 3)
  assert.ok(!state.discard.some(({ id }) => id === 'fixture-wrong'))
})

test('鸡舞按最近一次虫飞所得牌数限制次数，并在新回合重算已发动次数', () => {
  const state = game(['hero_030', 'hero_041'])
  const [owner, opponent] = state.players
  opponent.hand = [card('attack', 'spade', '9', 'opponent-attack')]
  state.deck.push(card('heal', 'heart', '9', 'third'), card('dodge', 'heart', '8', 'second'), card('attack', 'spade', '7', 'first'))
  act(state, owner.id, ({ value }) => value === 'start')
  act(state, owner.id, ({ value }) => value === 'equal')
  act(state, owner.id, ({ value }) => value === 'equal')
  pass(state, owner.id)
  act(state, owner.id, ({ cardId, as, skillId }) => skillId === 'hero_030:鸡舞' && cardId === 'fixture-first' && as === 'focus')
  assert.equal(getLegalActions(state, owner.id).some(({ skillId }) => skillId === 'hero_030:鸡舞'), false)

  act(state, owner.id, ({ type }) => type === 'end')
  act(state, opponent.id, ({ cardId }) => cardId === 'fixture-opponent-attack')
  act(state, owner.id, ({ cardId, as, skillId }) => skillId === 'hero_030:鸡舞' && cardId === 'fixture-third' && as === 'dodge')
  assert.equal(owner.hp, 3)
})

test('求谅在自己的回合每获得一张牌都须弃置一张手牌', () => {
  const state = game(['hero_041', 'hero_031'])
  const [opponent, owner] = state.players
  if (state.pending?.skillId === 'hero_031:贴心') pass(state, owner.id)
  opponent.hand = []
  delete owner.flags.care // Isolate the self-turn obligation from the opponent's turn-end adjustment.
  owner.hand = [card('heal', 'diamond', 'K', 'keep')]
  state.deck.push(card('attack', 'heart', '7', 'draw-a'), card('attack', 'diamond', '8', 'draw-b'))
  act(state, opponent.id, ({ type }) => type === 'end')

  for (const id of ['fixture-draw-a', 'fixture-draw-b']) {
    assert.equal(state.pending?.skillId, 'hero_031:求谅')
    act(state, owner.id, ({ cardIds }) => cardIds?.[0] === id)
  }
  assert.deepEqual(owner.hand.map(({ id }) => id), ['fixture-keep'])
})

test('不倦可支付体力上限与基本牌来取牌，并提升该场辩论伤害', () => {
  const state = game(['hero_035', 'hero_041'])
  const [owner, opponent] = state.players
  owner.hand = [card('duel', 'heart', '4'), card('dodge', 'heart', '7')]
  opponent.hand = [card('dodge', 'spade', '9', 'loot')]
  const hp = opponent.hp

  act(state, owner.id, ({ cardId }) => cardId === 'fixture-duel')
  assert.equal(state.pending?.skillId, 'hero_035:不倦')
  act(state, owner.id, ({ value, cardIds }) => value && value !== 'take' && cardIds?.includes('fixture-dodge'))
  assert.equal(owner.maxHp, 3)
  assert.ok(owner.hand.some(({ id }) => id === 'fixture-loot'))
  assert.ok(state.discard.some(({ id }) => id === 'fixture-dodge'))
  pass(state, opponent.id)
  assert.equal(opponent.hp, hp - 2)
})

test('不倦加成由同一场辩论的胜者结算', () => {
  let state = game(['hero_035', 'hero_041'])
  const [owner, opponent] = state.players
  owner.hand = [card('duel', 'heart', '4'), card('dodge', 'heart', '7')]
  opponent.hand = [card('attack', 'spade', '9')]

  act(state, owner.id, ({ cardId }) => cardId === 'fixture-duel')
  act(state, owner.id, ({ value, cardIds }) => !value && cardIds?.includes('fixture-dodge'))
  state = JSON.parse(JSON.stringify(state))
  act(state, opponent.id, ({ cardId }) => cardId === 'fixture-attack')
  pass(state, owner.id)
  assert.equal(state.players[0].hp, 2)
})

test('白眼让被指定者在下个回合实际使用突袭攻击教授', () => {
  const state = game(['hero_039', 'hero_013'])
  const [owner, opponent] = state.players
  opponent.hand = [card('attack', 'spade', '7')]
  act(state, owner.id, ({ targetIds }) => targetIds?.[0] === opponent.id)
  act(state, owner.id, ({ type }) => type === 'end')

  assert.equal(state.pending?.playerId, opponent.id)
  assert.equal(state.pending?.skillId, 'hero_039:白眼')
  act(state, opponent.id, ({ cardIds }) => cardIds?.[0] === 'fixture-attack')
  while (state.pending?.kind === 'dodge') pass(state)
  assert.equal(owner.hp, 3)
  assert.equal(opponent.hp, 4)
  assert.equal(opponent.markers.rage, 1)
  assert.equal(state.discard.filter(({ id }) => id === 'fixture-attack').length, 1)
})

test('白眼被指定者没有可用牌时失去一点体力', () => {
  const state = game(['hero_039', 'hero_013'])
  const [owner, opponent] = state.players
  act(state, owner.id, ({ targetIds }) => targetIds?.[0] === opponent.id)
  act(state, owner.id, ({ type }) => type === 'end')

  assert.equal(state.turn.playerId, opponent.id)
  assert.equal(state.turn.phase, 'play')
  assert.equal(opponent.hp, 3)
  assert.equal(owner.hp, 4)
})

test('白眼的任怨装备已离场时刷新合法应答并按放弃扣体力', () => {
  const state = game(['hero_039', 'hero_046'])
  const [owner, opponent] = state.players
  opponent.hand = []
  state.deck.push(card('dodge', 'heart', '2', 'opponent-draw-1'), card('dodge', 'heart', '3', 'opponent-draw-2'))
  const weapon = card('extended', 'spade', '9', 'old-weapon')
  opponent.equipment = [weapon]
  act(state, owner.id, ({ targetIds }) => targetIds?.[0] === opponent.id)
  act(state, owner.id, ({ type }) => type === 'end')
  const option = getLegalActions(state, opponent.id).find(action => action.virtualProvider?.skillId === 'hero_046:任怨')
  assert.ok(option)
  applyAction(state, owner.id, { type: 'force', operation: 'discard', targetId: opponent.id, cardId: weapon.id }, { hostId: owner.id })
  assert.deepEqual(getLegalActions(state, opponent.id), [{ type: 'pass' }])
  assert.throws(() => applyAction(state, opponent.id, option))
  const hp = opponent.hp
  pass(state, opponent.id)
  assert.equal(opponent.hp, hp - 1)
})

test('狂暴由标记最多者判定，判到救援时其体力降至一点', () => {
  const state = game(['hero_041', 'hero_039', 'hero_036'])
  const [source, owner] = state.players
  source.hand = [card('attack', 'spade', '7')]
  owner.hp = 1
  state.deck.push(card('heal', 'heart', '5', 'rage-verdict'))
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'fixture-attack' && targetIds[0] === owner.id)
  while (['dodge', 'rescue'].includes(state.pending?.kind)) pass(state)
  assert.equal(state.pending?.skillId, 'hero_039:狂暴')
  act(state, owner.id, ({ targetIds }) => targetIds?.[0] === source.id)

  assert.equal(source.hp, 1)
  assert.equal(owner.alive, false)
  assert.equal(state.log.findLast(({ reason }) => reason === '狂暴')?.actorId, source.id)
})

test('狂暴先结算反击死亡，再结算发动者死亡', () => {
  const state = game(['hero_013', 'hero_039'])
  const [source, owner] = state.players
  source.hand = [card('attack', 'spade', '7')]
  source.hp = 1
  owner.hp = 1
  state.deck.push(card('dodge', 'club', '5', 'rage-verdict'))
  act(state, source.id, ({ cardId }) => cardId === 'fixture-attack')
  while (['dodge', 'rescue'].includes(state.pending?.kind)) pass(state)
  assert.equal(state.pending?.skillId, 'hero_039:狂暴')
  act(state, owner.id, ({ targetIds }) => targetIds?.[0] === source.id)
  while (state.pending?.kind === 'rescue') pass(state)

  assert.deepEqual(state.log.filter(({ type }) => type === 'death').map(({ targetId }) => targetId), [source.id, owner.id])
  assert.deepEqual(state.result?.winnerIds, [owner.id])
})

test('捡垃圾可取同色判定牌，也可在同回合的下一个弃置事件再次发动', () => {
  const state = game(['hero_040', 'hero_013'])
  const [owner, opponent] = state.players
  opponent.hand = [card('dodge', 'spade', '7', 'discard-a'), card('heal', 'heart', '8', 'discard-b')]
  state.deck.push(card('attack', 'diamond', '9', 'verdict-b'), card('attack', 'club', '10', 'verdict-a'))

  for (const [discarded, gained] of [['fixture-discard-a', 'fixture-verdict-a'], ['fixture-discard-b', 'fixture-discard-b']]) {
    applyAction(state, owner.id, { type: 'force', operation: 'discard', targetId: opponent.id, cardId: discarded }, { hostId: owner.id })
    assert.equal(state.pending?.skillId, 'hero_040:捡垃圾')
    act(state, owner.id, ({ cardIds }) => cardIds?.[0] === discarded)
    act(state, owner.id, ({ cardIds }) => cardIds?.[0] === gained)
    assert.ok(owner.hand.some(({ id }) => id === gained))
  }
})

test('虫飞第一次猜错也得到两张牌，空牌堆时得到已展示的第一张', () => {
  for (const second of [true, false]) {
    const state = game(['hero_030', 'hero_041'])
    const [owner] = state.players
    state.discard = []
    state.deck = [...(second ? [card('dodge', 'heart', '8', 'second-wrong')] : []), card('attack', 'spade', '7', 'first-wrong')]
    act(state, owner.id, ({ value }) => value === 'start')
    act(state, owner.id, ({ value }) => value === 'larger')
    assert.deepEqual(owner.hand.map(item => item.id), ['fixture-first-wrong', ...(second ? ['fixture-second-wrong'] : [])])
    assert.equal(owner.flags.insectCards, second ? 2 : 1)
  }
})
