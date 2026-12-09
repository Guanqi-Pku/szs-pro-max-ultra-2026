const { offer } = require('./skills')
const { api } = require('./state')

function arrangeDeckOffer(state, player, skillId, count) {
  const cards = []
  for (let i = 0; i < count; i++) {
    const card = api.takeTop(state)
    if (!card) break
    cards.push(card)
  }
  state.deck.push(...[...cards].reverse())
  return offer(player, skillId, [{ value: 'arrange', topIds: cards.map(card => card.id), bottomIds: [] }],
    '为牌堆顶和牌堆底各自排列牌序。', { cards, arrangeDeck: true })
}

function matchDeckArrangement(state, action, candidate) {
  if (!candidate || action.skillId !== candidate.skillId || !Array.isArray(action.topIds) || !Array.isArray(action.bottomIds)) return
  const ids = [...action.topIds, ...action.bottomIds]
  const revealed = candidate.topIds
  if (ids.length !== revealed.length || new Set(ids).size !== revealed.length ||
    !ids.every(id => revealed.includes(id) && state.deck.some(card => card.id === id))) return
  return { ...candidate, topIds: [...action.topIds], bottomIds: [...action.bottomIds] }
}

function availableDeckCards(state, data) {
  return data.cards.filter(revealed => state.deck.some(card => card.id === revealed.id))
}

function placeDeckCards({ state, api, data }, action) {
  // Older reconnectable rooms may still contain the one-card choice.
  const topIds = action.topIds || action.cardIds || []
  const bottomIds = action.bottomIds || (action.skillId.endsWith('绝顶')
    ? data.cards.map(card => card.id).filter(id => !topIds.includes(id)).reverse() : [])
  const top = topIds.map(id => api.removeCard(state.deck, id)).filter(Boolean)
  const bottom = bottomIds.map(id => api.removeCard(state.deck, id)).filter(Boolean)
  state.deck.push(...top.reverse())
  state.deck.unshift(...bottom)
}

module.exports = { arrangeDeckOffer, availableDeckCards, matchDeckArrangement, placeDeckCards }
