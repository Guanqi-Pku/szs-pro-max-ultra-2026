const assert = require('node:assert/strict')
const test = require('node:test')
const { applyAction, chooseBotAction, createGame, getLegalActions } = require('../game')
const { makeCard } = require('../game/cards')

function createTeamGame(heroes, difficulty) {
  return createGame({
    mode: 'teams',
    seed: 10,
    players: heroes.map((characterId, index) => ({
      id: String(index), name: '玩家' + index, characterId, difficulty, isBot: true,
    })),
  })
}

function card(kind, suit, id) {
  return makeCard(kind, id, suit, '7')
}

test('贤助保留己方折射盾的成功判定，也可改判挽救失败的折射盾', () => {
  for (const difficulty of ['easy', 'normal', 'hard', 'expert']) {
    for (const [verdictSuit, handSuit, expected] of [
      ['heart', 'club', 'pass'],
      ['club', 'heart', 'skill'],
    ]) {
      const state = createTeamGame(['hero_025', 'hero_013', 'hero_013', 'hero_013'], difficulty)
      const [rescuer, attacker, defender] = state.players
      state.turn.playerId = attacker.id
      rescuer.hand = [card('attack', handSuit, 'replacement')]
      attacker.hand = [card('attack', 'spade', 'incoming')]
      defender.hand = []
      defender.equipment = [card('shield', 'diamond', 'shield-fixture')]
      state.deck.push(card('drawTwo', verdictSuit, 'original-judgment'))

      applyAction(state, attacker.id, { type: 'play', cardId: 'incoming', targetIds: [defender.id] })
      applyAction(state, defender.id, { type: 'respond', equipment: 'shield' })
      assert.equal(state.pending?.skillId, 'hero_025:贤助')
      const action = chooseBotAction(state, rescuer.id)
      assert.equal(action.type, expected, difficulty)
      const hp = defender.hp
      applyAction(state, rescuer.id, action)
      assert.equal(defender.hp, hp)
      assert.ok(state.log.some(event => event.type === 'judge' && event.reason === '折射盾' && event.card.suit === 'heart'))
    }
  }
})

test('变换只向对手的方块发型窗口投入规则所需的一张牌', () => {
  for (const difficulty of ['easy', 'normal', 'hard', 'expert']) {
    const state = createTeamGame(['hero_064', 'hero_013', 'hero_013', 'hero_013'], difficulty)
    const [owner, opponent] = state.players
    owner.sideCards = [
      { ...card('drawTwo', 'club', 'hair-club'), hair: true, hidden: true },
      { ...card('dodge', 'diamond', 'hair-diamond'), hair: true, public: true },
    ]
    owner.hand = [card('attack', 'spade', 'incoming'), card('focus', 'club', 'cheap'), card('dodge', 'heart', 'defense')]

    applyAction(state, owner.id, { type: 'play', cardId: 'incoming', targetIds: [opponent.id] })
    assert.equal(state.pending?.skillId, 'hero_064:变换')
    const mandatory = chooseBotAction(state, owner.id)
    assert.equal(mandatory.value, 'append', difficulty)
    assert.deepEqual(mandatory.cardIds, ['cheap'], difficulty)
    applyAction(state, owner.id, mandatory)
    assert.ok(getLegalActions(state, owner.id).some(action => action.value === 'append'))

    const optional = chooseBotAction(state, owner.id)
    assert.equal(optional.type, 'pass', difficulty)
    applyAction(state, owner.id, optional)
    assert.equal(state.pending?.playerId, opponent.id)
    assert.deepEqual(owner.hand.map(item => item.id), ['defense'])
  }
})
