const assert = require('node:assert/strict')
const test = require('node:test')
const { createGame, applyAction, getLegalActions } = require('../game')
const { makeCard } = require('../game/cards')

function game(characterIds) {
  return createGame({
    mode: 'free', packs: ['core', 'storm', 'equipment'], seed: 221,
    players: characterIds.map((characterId, index) => ({ id: `p${index}`, name: `玩家${index}`, characterId })),
  })
}

function card(kind, suit, id) {
  return makeCard(kind, id, suit, '7')
}

function act(state, playerId, predicate) {
  const actions = getLegalActions(state, playerId)
  const action = actions.find(predicate)
  assert.ok(action, JSON.stringify({ playerId, pending: state.pending, actions }))
  applyAction(state, playerId, action)
}

function skill(state, playerId, skillId, predicate = () => true) {
  act(state, playerId, (action) => action.skillId === skillId && predicate(action))
}

test('巡查可以由巡查者弃四种花色并摸四张牌', () => {
  const state = game(['hero_045', 'hero_013'])
  const [owner, peer] = state.players
  const id = 'hero_045:巡查'
  owner.hand = ['heart', 'spade', 'diamond', 'club'].map((suit) => card('attack', suit, suit))
  peer.hand = []
  skill(state, owner.id, id, ({ targetIds }) => targetIds[0] === peer.id)
  skill(state, owner.id, id, ({ value }) => value === 'continue')
  for (const suit of ['heart', 'spade', 'diamond', 'club']) {
    skill(state, owner.id, id, ({ cardIds }) => cardIds?.includes(suit))
  }
  assert.equal(owner.hand.length, 4)
  assert.ok(['heart', 'spade', 'diamond', 'club'].every((suit) => state.discard.some((entry) => entry.id === suit)))
})

test('杰青从三张手牌弃到两张后可立即再次发动', () => {
  const state = game(['hero_061', 'hero_013'])
  const [owner, peer] = state.players
  const id = 'hero_061:杰青'
  owner.hand = ['start', 'first', 'second', 'last'].map((entry) => card('attack', 'spade', entry))
  peer.hand = []
  const hp = peer.hp
  act(state, owner.id, ({ cardId }) => cardId === 'start')
  skill(state, owner.id, id, ({ cardIds }) => cardIds[0] === 'first')
  skill(state, owner.id, id, ({ cardIds, targetIds }) => cardIds[0] === 'second' && targetIds[0] === peer.id)
  act(state, peer.id, ({ type }) => type === 'pass')
  assert.equal(owner.hand.length, 1)
  assert.ok(state.log.some((entry) => entry.type === 'damage' && entry.targetId === peer.id))
  assert.equal(peer.hp, hp - 2)
})

test('得权可以选择摸牌前已经在手中的牌', () => {
  const state = game(['hero_066', 'hero_013'])
  const [owner] = state.players
  const chosen = owner.hand[0]
  assert.equal(state.pending?.skillId, 'hero_066:得权')
  skill(state, owner.id, 'hero_066:得权', ({ cardIds }) => cardIds[0] === chosen.id)
  assert.equal(owner.hand.some((entry) => entry.id === chosen.id), false)
  assert.ok(owner.sideCards.some((entry) => entry.id === chosen.id && entry.authority))
})

test('隐忍觉醒时可以给所选角色至多两张取回的藏牌', () => {
  const state = game(['hero_013', 'hero_056', 'hero_013'])
  const [attacker, owner, receiver] = state.players
  attacker.hand = [card('attack', 'spade', 'ambush')]
  owner.hp = 1
  owner.flipped = true
  owner.hand = []
  owner.sideCards = [{ ...card('dodge', 'heart', 'stored'), hiddenEndurance: true, hidden: true }]
  state.deck.push(card('heal', 'diamond', 'lethal-store'))
  act(state, attacker.id, ({ cardId, targetIds }) => cardId === 'ambush' && targetIds[0] === owner.id)
  act(state, owner.id, ({ type }) => type === 'pass')
  assert.equal(owner.hp, 1)
  assert.equal(owner.maxHp, 2)
  skill(state, owner.id, 'hero_056:隐忍', ({ cardIds, targetIds }) => cardIds.includes('stored') && cardIds.includes('lethal-store') &&
    targetIds[0] === receiver.id)
  assert.ok(receiver.hand.some((entry) => entry.id === 'stored' && !entry.hidden))
  assert.ok(receiver.hand.some((entry) => entry.id === 'lethal-store'))
})

test('教务允许学生弃置其装备牌作为出杀费用', () => {
  const state = game(['hero_001', 'hero_068'])
  const [student, owner] = state.players
  student.hand = [card('attack', 'spade', 'ambush')]
  student.equipment = [card('boots', 'heart', 'payment')]
  owner.hand = []
  act(state, student.id, ({ cardId }) => cardId === 'ambush')
  skill(state, student.id, 'hero_068:教务', ({ cardIds }) => cardIds[0] === 'payment')
  assert.ok(state.discard.some((entry) => entry.id === 'payment'))
  assert.equal(state.pending?.kind, 'dodge')
})

test('出题适用于决斗并阻止未展示同花色牌的目标出杀', () => {
  const state = game(['hero_059', 'hero_001'])
  const [owner, peer] = state.players
  owner.hand = [card('duel', 'diamond', 'quiz'), card('attack', 'spade', 'reserve')]
  peer.hand = [card('attack', 'spade', 'duel-reply')]
  const hp = peer.hp
  act(state, owner.id, ({ cardId }) => cardId === 'quiz')
  if (state.pending) {
    const legal = getLegalActions(state, peer.id)
    assert.deepEqual(legal, [{ type: 'pass' }])
    act(state, peer.id, ({ type }) => type === 'pass')
  }
  assert.equal(peer.hp, hp - 2)
})

test('优秀在准备阶段结束时先于判定改变牌堆顶', () => {
  const state = game(['hero_067', 'hero_013'])
  const [owner, peer] = state.players
  owner.linked = true
  owner.hand = []
  peer.hand = []
  peer.judgment = [card('lightning', 'spade', 'judgment')]
  peer.equipment = [card('boots', 'heart', 'top')]
  state.deck.push(card('attack', 'spade', 'danger'))
  act(state, owner.id, ({ type }) => type === 'end')
  assert.equal(state.pending?.skillId, 'hero_067:优秀')
  assert.ok(peer.judgment.some((entry) => entry.id === 'judgment'))
  skill(state, owner.id, 'hero_067:优秀', ({ targetIds }) => targetIds[0] === peer.id)
  assert.equal(owner.linked, false)
  assert.ok(state.log.some((entry) => entry.type === 'judge' && entry.card?.id === 'top'))
})

test('围攻选失去体力后，目标本回合不能用无懈响应同一来源的计策', () => {
  const state = game(['hero_060', 'hero_001'])
  const [owner, peer] = state.players
  owner.flags.fit = true
  owner.flags.kick = true
  owner.disabledSkills.push('hero_060:瘦身')
  owner.hp = 4
  owner.hand = [card('attack', 'spade', 'siege'), card('duel', 'diamond', 'follow-up')]
  peer.hand = [card('counter', 'club', 'forbidden-counter')]
  act(state, owner.id, ({ cardId }) => cardId === 'siege')
  act(state, peer.id, ({ type }) => type === 'pass')
  skill(state, peer.id, 'hero_060:围攻', ({ value }) => value === 'punish')
  act(state, owner.id, ({ cardId }) => cardId === 'follow-up')
  assert.equal(state.pending?.kind, 'attack')
  assert.deepEqual(getLegalActions(state, peer.id), [{ type: 'pass' }])
})

test('锻炼失败时，当回合弃牌阶段的手牌上限减一', () => {
  const state = game(['hero_062', 'hero_013'])
  const [owner, peer] = state.players
  owner.hand = [card('attack', 'spade', 'gift')]
  peer.hand = ['a', 'b', 'c', 'd'].map((id) => card('attack', 'heart', id))
  act(state, owner.id, ({ type }) => type === 'end')
  skill(state, owner.id, 'hero_062:锻炼', ({ cardIds }) => cardIds[0] === 'gift')
  if (state.pending?.skillId === 'hero_062:干扰') act(state, owner.id, ({ type }) => type === 'pass')
  act(state, peer.id, ({ type }) => type === 'end')
  assert.equal(state.turn.phase, 'discard')
  assert.equal(state.turn.discardCount, peer.hand.length - peer.hp + 1)
})

test('生发等最后一张摸牌计策结算后再判断是否清空发型牌堆', () => {
  const state = game(['hero_064', 'hero_001'])
  const [owner, peer] = state.players
  owner.hand = [card('drawTwo', 'heart', 'draw')]
  owner.sideCards = ['first', 'second', 'third'].map((id) => ({ ...card('attack', 'spade', id), hair: true }))
  peer.hand = []
  act(state, owner.id, ({ cardId }) => cardId === 'draw')
  assert.deepEqual(owner.sideCards.map(({ id }) => id), ['first', 'second'])
  assert.equal(owner.hand.length, 2)
})

test('变换移去梅花时，目标不能反制该牌或响应决斗', () => {
  const state = game(['hero_064', 'hero_001'])
  const [owner, peer] = state.players
  owner.hand = [card('duel', 'heart', 'duel'), card('heal', 'heart', 'reserve')]
  owner.sideCards = ['first', 'second'].map((id) => ({ ...card('attack', 'club', id), hair: true }))
  peer.hand = [card('counter', 'spade', 'counter'), card('attack', 'heart', 'reply')]
  const hp = peer.hp
  act(state, owner.id, ({ cardId }) => cardId === 'duel')
  assert.equal(state.pending?.kind, 'attack')
  assert.deepEqual(getLegalActions(state, peer.id), [{ type: 'pass' }])
  act(state, peer.id, ({ type }) => type === 'pass')
  assert.equal(peer.hp, hp - 1)
})

test('傲谦展示牌时公开牌面且不触发判定', () => {
  const state = game(['hero_050', 'hero_001'])
  const [owner, peer] = state.players
  owner.sideCards = [{ ...card('dodge', 'spade', 'pride'), arrogance: true }]
  owner.hand = [card('attack', 'spade', 'attack'), card('heal', 'diamond', 'cost')]
  peer.hand = []
  state.deck.push(card('attack', 'spade', 'reveal'))
  act(state, owner.id, ({ cardId }) => cardId === 'attack')
  act(state, peer.id, ({ type }) => type === 'pass')
  skill(state, owner.id, 'hero_050:傲谦', ({ cardIds }) => cardIds?.[0] === 'cost')
  assert.ok(state.log.some((entry) => entry.type === 'reveal' && entry.card?.id === 'reveal'))
  assert.ok(!state.log.some((entry) => entry.type === 'judge' && entry.card?.id === 'reveal'))
})

test('变换移去黑桃时，一张杀能额外指定两名不同的攻击范围内角色', () => {
  const state = game(['hero_064', 'hero_001', 'hero_001', 'hero_001', 'hero_001', 'hero_001'])
  const [owner, first, second, distant, third, other] = state.players
  owner.hand = [card('attack', 'heart', 'attack'), card('heal', 'heart', 'reserve')]
  owner.equipment = [card('longbow', 'club', 'range')]
  owner.sideCards = ['first', 'second'].map((id) => ({ ...card('dodge', 'spade', id), hair: true }))
  for (const peer of [first, second, third, distant, other]) peer.hand = []
  act(state, owner.id, ({ cardId, targetIds }) => cardId === 'attack' && targetIds.length === 1 && targetIds[0] === first.id)
  assert.ok(!getLegalActions(state, owner.id).some(({ targetIds }) => targetIds?.includes(distant.id)))
  skill(state, owner.id, 'hero_064:变换', ({ targetIds }) => targetIds[0] === second.id)
  skill(state, owner.id, 'hero_064:变换', ({ targetIds }) => targetIds[0] === third.id)
  for (const peer of [first, second, third]) {
    act(state, peer.id, ({ type }) => type === 'pass')
    assert.equal(peer.hp, 3)
  }
  assert.equal(distant.hp, 4)
})

test('变换移去红桃时，持有者选牌赠送，对方可任选多张牌回赠', () => {
  const state = game(['hero_064', 'hero_001'])
  const [owner, peer] = state.players
  owner.hand = [card('drawTwo', 'spade', 'draw'), card('heal', 'diamond', 'gift')]
  owner.sideCards = ['first', 'second'].map((id) => ({ ...card('attack', 'heart', id), hair: true }))
  peer.hand = [card('dodge', 'heart', 'reply-one'), card('attack', 'spade', 'reply-two')]
  act(state, owner.id, ({ cardId }) => cardId === 'draw')
  skill(state, owner.id, 'hero_064:变换', ({ cardIds, targetIds }) => cardIds[0] === 'gift' && targetIds[0] === peer.id)
  for (const id of ['reply-one', 'reply-two']) {
    skill(state, peer.id, 'hero_064:变换', ({ cardIds }) => cardIds[0] === id)
  }
  act(state, peer.id, ({ type }) => type === 'pass')
  assert.deepEqual(peer.hand.map(({ id }) => id), ['gift'])
  assert.ok(owner.hand.some(({ id }) => id === 'reply-one'))
  assert.ok(owner.hand.some(({ id }) => id === 'reply-two'))
  assert.equal(owner.hand.length, 4)
})

test('踢球能在出牌阶段以一点体力上限视为使用突袭', () => {
  const state = game(['hero_060', 'hero_001'])
  const [owner, peer] = state.players
  owner.flags.fit = true
  owner.disabledSkills.push('hero_060:瘦身')
  owner.hp = 4
  owner.hand = []
  peer.hand = []
  const maxHp = owner.maxHp
  const hp = peer.hp
  skill(state, owner.id, 'hero_060:踢球', ({ value, targetIds }) => value === 'attack' && targetIds[0] === peer.id)
  assert.equal(owner.maxHp, maxHp - 1)
  assert.equal(owner.flags.kick, true)
  assert.equal(state.turn.attacks, 1)
  assert.equal(state.pending?.kind, 'dodge')
  act(state, peer.id, ({ type }) => type === 'pass')
  assert.equal(peer.hp, hp - 1)
})

test('变换移去方块时，首个目标私下决定补入后的发型牌堆顺序', () => {
  const state = game(['hero_064', 'hero_001'])
  const [owner, peer] = state.players
  owner.hand = [card('attack', 'heart', 'attack'), card('heal', 'diamond', 'append'), card('dodge', 'club', 'reserve')]
  owner.sideCards = [
    { ...card('dodge', 'spade', 'old'), hair: true, hidden: true },
    { ...card('attack', 'diamond', 'top'), hair: true, public: true },
  ]
  peer.hand = []
  act(state, owner.id, ({ cardId }) => cardId === 'attack')
  skill(state, owner.id, 'hero_064:变换', ({ cardIds }) => cardIds[0] === 'append')
  act(state, owner.id, ({ type }) => type === 'pass')
  assert.equal(state.pending?.playerId, peer.id)
  assert.deepEqual(state.pending?.data.privateCards.map(({ id }) => id).sort(), ['append', 'old'])
  skill(state, peer.id, 'hero_064:变换', ({ cardIds }) => cardIds[0] === 'old')
  assert.deepEqual(owner.sideCards.map(({ id }) => id), ['append', 'old'])
  assert.equal(owner.sideCards.at(-1).hidden, false)
  assert.equal(owner.sideCards[0].hidden, true)
  assert.equal(state.pending?.kind, 'dodge')
})

test('名医以改判后的红牌回复受伤角色的体力', () => {
  const state = game(['hero_048', 'hero_001', 'hero_025'])
  const [doctor, peer, judge] = state.players
  doctor.hand = [card('attack', 'heart', 'medical-cost')]
  peer.hand = [card('dodge', 'spade', 'peer-a'), card('dodge', 'club', 'peer-b')]
  judge.hand = [card('dodge', 'heart', 'medical-red')]
  state.deck.push(card('attack', 'spade', 'medical-black'))
  const hp = peer.hp
  applyAction(state, doctor.id, { type: 'force', operation: 'damage', targetId: peer.id, sourceId: doctor.id, amount: 1 }, { hostId: doctor.id })
  skill(state, doctor.id, 'hero_048:名医', ({ cardIds }) => cardIds?.[0] === 'medical-cost')
  skill(state, judge.id, 'hero_025:贤助', ({ cardIds }) => cardIds?.[0] === 'medical-red')
  assert.equal(peer.hp, hp)
  assert.ok(judge.hand.some(({ id }) => id === 'medical-black'))
})

test('冷漠根据改判后的颜色决定唯一目标的牌是否失效', () => {
  const state = game(['hero_001', 'hero_051', 'hero_025'])
  const [source, owner, judge] = state.players
  source.hand = [card('attack', 'heart', 'cold-attack')]
  owner.hand = []
  judge.hand = [card('dodge', 'spade', 'cold-black')]
  state.deck.push(card('dodge', 'diamond', 'cold-red'))
  const hp = owner.hp
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'cold-attack' && targetIds[0] === owner.id)
  skill(state, judge.id, 'hero_025:贤助', ({ cardIds }) => cardIds?.[0] === 'cold-black')
  assert.equal(state.pending, null)
  assert.equal(owner.hp, hp)
})

test('火候以改判后的红牌减伤再征询下毒', () => {
  const state = game(['hero_055', 'hero_001', 'hero_025'])
  const [owner, peer, judge] = state.players
  owner.hand = []
  peer.hand = [card('dodge', 'spade', 'peer-a'), card('dodge', 'club', 'peer-b')]
  judge.hand = [card('dodge', 'heart', 'heat-red')]
  state.deck.push(card('attack', 'spade', 'heat-black'))
  const hp = peer.hp
  applyAction(state, owner.id, { type: 'force', operation: 'damage', targetId: peer.id, sourceId: owner.id, amount: 1 }, { hostId: owner.id })
  skill(state, judge.id, 'hero_025:贤助', ({ cardIds }) => cardIds?.[0] === 'heat-red')
  assert.equal(state.pending?.skillId, 'hero_055:下毒')
  act(state, owner.id, ({ type }) => type === 'pass')
  assert.equal(peer.hp, hp)
})

test('报酬在手中的装备牌被其他角色获得时按缺少对应装备摸两张', () => {
  const state = game(['hero_001', 'hero_046'])
  const [source, owner] = state.players
  source.hand = [card('steal', 'heart', 'steal')]
  owner.hand = [card('boots', 'club', 'borrowed-boots')]
  state.deck.push(card('heal', 'heart', 'pay-one'), card('attack', 'spade', 'pay-two'))
  act(state, source.id, ({ cardId }) => cardId === 'steal')
  act(state, source.id, ({ value }) => value === 'hand')
  assert.ok(source.hand.some(({ id }) => id === 'borrowed-boots'))
  assert.deepEqual(owner.hand.map(({ id }) => id), ['pay-two', 'pay-one'])
})

test('报酬不因一张装备从手牌进入自己的装备区而结算', () => {
  const state = game(['hero_046', 'hero_001'])
  const [owner, peer] = state.players
  owner.hand = [card('boots', 'club', 'equipped-boots')]
  peer.hand = []
  act(state, owner.id, ({ cardId }) => cardId === 'equipped-boots')
  assert.equal(owner.hand.length, 0)
  assert.ok(owner.equipment.some(({ id }) => id === 'equipped-boots'))
})

test('任怨以改判后的点数决定是否保留翻面的装备', () => {
  const state = game(['hero_046', 'hero_001', 'hero_025'])
  const [owner, peer, judge] = state.players
  owner.hand = []
  peer.hand = []
  owner.equipment = [{ ...card('boots', 'club', 'turned-boots'), exhausted: true }]
  judge.hand = [makeCard('dodge', 'low-replacement', 'heart', 'A')]
  state.deck.push(makeCard('attack', 'high-verdict', 'spade', 'K'))
  act(state, owner.id, ({ type }) => type === 'end')
  skill(state, judge.id, 'hero_025:贤助', ({ cardIds }) => cardIds?.[0] === 'low-replacement')
  assert.equal(owner.equipment.length, 0)
  assert.ok(state.discard.some(({ id }) => id === 'turned-boots'))
})

test('脊梁用改判后的颜色决定能否获得判定牌', () => {
  const state = game(['hero_013', 'hero_061', 'hero_025'])
  const [source, owner, judge] = state.players
  source.hand = [card('steal', 'heart', 'steal')]
  owner.hand = [card('heal', 'heart', 'lost-red')]
  judge.hand = [card('dodge', 'heart', 'backbone-red')]
  state.deck.push(card('attack', 'spade', 'backbone-black'))
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'steal' && targetIds[0] === owner.id)
  act(state, source.id, ({ value }) => value === 'hand')
  skill(state, judge.id, 'hero_025:贤助', ({ cardIds }) => cardIds?.[0] === 'backbone-red')
  assert.deepEqual(owner.hand.map(({ id }) => id), ['backbone-red'])
  assert.ok(!state.discard.some(({ id }) => id === 'backbone-red'))
})

test('生发翻开牌堆顶用来读取点数，无需进行判定', () => {
  const state = game(['hero_064', 'hero_001'])
  assert.ok(state.log.some(({ type, message }) => type === 'reveal' && message.includes('生发')))
  assert.ok(!state.log.some(({ type, reason }) => type === 'judge' && reason === '生发'))
})

test('爱信不信回合外可盖牌声明闪，质疑属实则闪成功并由质疑者失去体力', () => {
  const state = game(['hero_001', 'hero_057', 'hero_013'])
  const [source, owner, judge] = state.players
  source.hand = [card('attack', 'spade', 'attack')]
  owner.hand = [card('dodge', 'heart', 'real-dodge'), card('heal', 'heart', 'reserve')]
  judge.hand = []
  const hp = owner.hp
  const judgeHp = judge.hp
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'attack' && targetIds[0] === owner.id)
  skill(state, owner.id, 'hero_057:爱信不信', ({ value, cardIds }) => value === 'dodge' && cardIds?.[0] === 'real-dodge')
  skill(state, judge.id, 'hero_057:爱信不信', ({ value }) => value === 'challenge')
  assert.equal(state.pending, null)
  assert.equal(owner.hp, hp)
  assert.equal(judge.hp, judgeHp - 1)
  assert.equal(state.discard.filter(({ id }) => id === 'real-dodge').length, 1)
})

test('爱信不信回合外的虚假声明被质疑后，禁用同名牌直到该回合结束', () => {
  const state = game(['hero_001', 'hero_057', 'hero_013'])
  const [source, owner, judge] = state.players
  source.hand = [card('attack', 'spade', 'attack')]
  owner.hand = [card('heal', 'heart', 'fake-dodge'), card('dodge', 'heart', 'reserved-dodge')]
  judge.hand = []
  state.deck.push(card('attack', 'club', 'challenge-draw'))
  const hp = owner.hp
  act(state, source.id, ({ cardId, targetIds }) => cardId === 'attack' && targetIds[0] === owner.id)
  skill(state, owner.id, 'hero_057:爱信不信', ({ value, cardIds }) => value === 'dodge' && cardIds?.[0] === 'fake-dodge')
  skill(state, judge.id, 'hero_057:爱信不信', ({ value }) => value === 'challenge')
  assert.equal(state.pending?.kind, 'dodge')
  assert.deepEqual(getLegalActions(state, owner.id), [{ type: 'pass' }])
  assert.ok(judge.hand.some(({ id }) => id === 'challenge-draw'))
  act(state, owner.id, ({ type }) => type === 'pass')
  assert.equal(owner.hp, hp - 1)
  assert.ok(owner.hand.some(({ id }) => id === 'reserved-dodge'))
})
