const { cardDefinitions, isAttack, isRed, rankValue, rulesCardName } = require('./cards')

function judgedOutcome(c, judgment, target, verdict) {
  const next = judgment.continuation
  const relation = c.relation(target)
  if (next.type === 'finishShield' || next.skillId === 'hero_007:八卦') {
    const incoming = (next.pending || next.data?.pending)?.effect
    const amount = incoming?.amount || 1
    return isRed(verdict) ? -c.damage(target, amount, incoming?.element) : 0
  }
  if (next.type !== 'finishDelayed') return 0
  if (next.kind === 'skipPlay') {
    return verdict.suit === 'heart' ? relation * (5 + Math.min(4, target.hand.length)) : 0
  }
  if (next.kind === 'skipDraw') return verdict.suit === 'club' ? relation * (target.hand.length <= 1 ? 6 : 5) : 0
  if (next.kind !== 'lightning') return 0
  const source = c.player(next.sourceId)
  const skill = 'hero_010:降雷'
  const canSetRank = source && !(source.flags.silencedUntil >= c.state.turn.number)
    && !source.disabledSkills.includes(skill) && (source.characterId === 'hero_010' || source.extraSkills.includes(skill))
  // Another player's guessed rank may be private.
  if (canSetRank && source !== c.actor) return 0
  const guess = canSetRank && c.actor.flags.lightningGuess
  const hit = guess ? verdict.rank === guess : verdict.suit === 'spade' && rankValue(verdict) >= 2 && rankValue(verdict) <= 9
  return hit ? c.damage(target, 3, 'thunder') + (guess ? 8 : 0) : 0
}

function judgmentScore(c, action) {
  const data = c.state.pending?.data
  const offered = c.cards.get(action.cardIds?.[0])
  const judgment = c.state.effects.find(effect => effect.type === 'finishJudgment' && effect.judgmentId === data?.judgmentId)
  if (!judgment?.verdict || !offered) return -1
  const trade = c.value(judgment.verdict) - c.value(offered)
  const target = c.player(judgment.playerId)
  if (!target || !judgment.continuation) return trade
  const change = judgedOutcome(c, judgment, target, offered) - judgedOutcome(c, judgment, target, judgment.verdict)
  const tradeWeight = c.level < 2 ? 0.6 : 0.5
  // Respect known allegiances when a card exchange would reverse a useful result.
  if (change < 0 && Math.abs(c.relation(target)) >= 0.75) return change + Math.min(0, trade * tradeWeight)
  return change + trade * tradeWeight
}

function hairTopValue(c, owner, suit) {
  if (suit === 'club') return 8
  const enemies = c.living.filter(player => player !== owner && (c.relation(player) > 0) !== (c.relation(owner) > 0))
  if (suit === 'spade') return enemies.length > 1 ? 6 : 3
  if (suit === 'diamond') return owner.hand.length >= 3 ? 4 : 1
  return c.living.length === 2 ? 0 : 2
}

function hairScore(c, action) {
  const { actor, state } = c
  const data = state.pending?.data || {}
  const card = c.cards.get(action.cardIds?.[0])
  const peer = c.player(action.targetIds?.[0] || data.ownerId)
  switch (action.value) {
    case 'append': {
      if (!card) return -1
      const chooser = c.player(data.chooserId)
      const pile = actor.sideCards.filter(item => item.hair)
      const forced = data.onPass?.action?.value === 'append'
      const friendly = c.relation(chooser) > 0
      const value = c.value(card)
      if (forced) return 30 - value + (friendly ? 0.3 * hairTopValue(c, actor, card.suit) : 0)
      if (!friendly || pile.length >= 4 || actor.hand.length <= 2) return -1
      const bestSuit = Math.max(0, ...pile.filter(item => item.public).map(item => hairTopValue(c, actor, item.suit)))
      const improvement = Math.max(0, hairTopValue(c, actor, card.suit) - bestSuit)
      return 1 + improvement * 0.8 - value * 0.65
    }
    case 'order': {
      const offered = data.privateCards?.find(item => item.id === action.cardIds?.[0])
      if (!offered || !peer) return -1
      const preference = c.relation(peer) >= 0 ? 1 : -1
      const ownSuitMatches = peer === actor ? actor.hand.filter(item => item.suit === offered.suit).length * 0.25 : 0
      return 12 + preference * hairTopValue(c, peer, offered.suit) + ownSuitMatches
    }
    case 'gift': return 30 + c.relation(peer) * 6 - c.value(card)
    case 'return': {
      const relation = c.relation(peer)
      if (relation <= 0 || card?.fromZone === 'equipment' || !actor.hand.includes(card) || actor.hand.length <= 2) return -1
      const help = peer.hp <= 2 && card.kind === 'heal' ? 5 : 0
      return relation * (2 + help) + Math.max(0, actor.hand.length - actor.hp) * 0.65 - c.value(card) * 0.65
    }
    case 'extra': {
      const effect = state.effects.find(item => item.type === 'cardPlay' && item.useId === data.useId)
      return effect && peer ? c.play(effect.kind, action, effect.card) : -1
    }
    default: return null
  }
}

function deckOrder(c, action) {
  const { state, actor } = c
  const available = state.pending.data.cards.filter(card => action.topIds.includes(card.id))
  const current = c.player(state.turn.playerId)
  const upcomingDraw = state.effects.some(effect => ['afterPrepare', 'judgeTurn', 'drawTurn', 'applyDraw', 'finishDraw'].includes(effect.type))
  const next = c.player(state.turn.extraTurnId || state.nextNormalTurnId) ||
    c.living.find(player => state.players.indexOf(player) > state.players.indexOf(current) && !player.flipped) ||
    c.living.find(player => !player.flipped)
  const drawer = upcomingDraw && !state.turn.skipDraw ? current : next
  const judgments = state.effects.some(effect => ['afterPrepare', 'judgeTurn'].includes(effect.type)) && !state.turn.skipJudge
    ? [...(current?.judgment || [])].reverse() : !upcomingDraw ? [...(next?.judgment || [])].reverse() : []
  const topIds = []
  for (const delayed of judgments) {
    if (!available.length) break
    const kind = delayed.effectiveKind || delayed.kind
    const target = upcomingDraw ? current : next
    if (!target) break
    available.sort((first, second) => judgedOutcome(c, { continuation: { type: 'finishDelayed', kind, sourceId: delayed.originId } }, target, second) -
      judgedOutcome(c, { continuation: { type: 'finishDelayed', kind, sourceId: delayed.originId } }, target, first))
    topIds.push(available.shift().id)
  }
  const prefer = c.relation(drawer)
  available.sort((first, second) => (prefer < 0 ? -1 : 1) * (c.value(second) - c.value(first)))
  if (prefer > 0) {
    // Keep the best draws first and send weaker cards to the bottom.
    const count = Math.min(Math.max(0, state.turn.remainingDraw ?? 2), available.length)
    topIds.push(...available.splice(0, count).map(card => card.id))
  } else if (prefer < 0) {
    // Feed the likely next opponent weak cards, reserving the good ones for later.
    topIds.push(...available.splice(0, Math.min(2, available.length)).map(card => card.id))
  }
  const bottomIds = available.sort((a, b) => c.value(b) - c.value(a)).map(card => card.id)
  return { ...action, topIds, bottomIds }
}

function physicsScore(c, action, card, target) {
  const { actor } = c
  const value = action.value
  const changedMode = actor.flags.lastPhysOption && actor.flags.lastPhysOption !== value ? 2.7 : 0
  if (value === 'link') {
    if (target.linked || c.relation(target) >= 0) return -2
    const linked = c.living.filter(player => player.linked).reduce((net, player) => net - c.relation(player), 0)
    const elemental = c.counts.fireAttack || c.counts.thunderAttack || c.counts.fireProbe
    return (elemental && linked > 0 ? 3.5 : -1.6) + changedMode
  }
  if (value === 'return') {
    const removed = target.sideCards.find(item => item.id === action.cardIds[0] && item.physicallyRemoved)
    if (!removed) return -3
    const expectedDrawer = c.living.find(p => c.state.players.indexOf(p) > c.state.players.indexOf(actor)) || c.living[0]
    return changedMode + (target !== actor ? 1.5 : -0.8) + c.relation(expectedDrawer) * (c.value(removed) - 4.5) * 0.55
  }
  const threat = actor.hp <= 2 ? 1.5 : 0.5
  const reserve = actor.hand.length - actor.hp
  const store = card && actor.hand.includes(card) && card.kind !== 'heal' && (card.kind !== 'dodge' || c.counts.dodge > 1)
    ? Number(reserve > 0) * 2 + threat : 0
  return changedMode + store - c.value(card) * 0.55
}

function bioScore(c, action, data) {
  const { actor, state } = c
  const effect = c.state.effects.find(item => item.damageId === data.damageId && item.type === 'dealDamage')
  const victim = c.player(effect?.targetId)
  if (!victim) return -2
  const element = action.value === 'normal' ? null : action.value
  const amount = effect.amount || 1
  const benefit = c.damage(victim, amount, element) - c.damage(victim, amount, effect.element)
  if (data.outgoing) {
    const loss = actor.hand.reduce((cost, card) => cost + c.value(card) * (card.kind === 'dodge' || card.kind === 'heal' ? 0.7 : 0.35), 0)
    return benefit - loss + (actor.hand.length <= 2 ? 1.2 : 0)
  }
  const recovered = actor.sideCards.filter(card => card.physicallyRemoved)
  const fireRisk = Number(element === 'fire' && actor.equipment.some(card => card.kind === 'vest'))
  if (actor.hp <= amount + fireRisk && actor.hp > amount) return -12
  return benefit + recovered.reduce((gain, card) => gain + c.value(card) * 0.48, 0)
}

function studioScore(c, action, card, data) {
  const { actor, state } = c
  const active = actor.sideCards.filter(card => card.campusAgent && !card.exhausted)
  if (action.value === 'use') {
    const cheap = Math.min(8, ...actor.hand.map(c.value))
    return c.play(card?.kind, action, card) - (actor.hand.length ? cheap * 0.27 : 0) + 0.7
  }
  if (action.value === 'pay') {
    const agent = c.cards.get(data.agentId)
    const reducingMax = (actor.flags.paidTokens || 0) % 4 === 3 && (actor.flags.agentUpgrades || 0) < 3
    return c.value(agent) - c.value(card) + 0.5 - (reducingMax ? actor.hp === actor.maxHp ? 5 : 2.5 : 0)
  }
  if (!card) return -3
  const groupTeacher = !active.length && !actor.flags.substituteSkills && !actor.disabledSkills.includes('hero_077:群师')
  if (groupTeacher) {
    const immediate = isAttack(card.kind) && c.offense || card.kind === 'heal' && actor.hp < actor.maxHp || card.kind === 'drawTwo'
    return immediate ? -1 : 7 - c.value(card) * 0.55
  }
  if (['dodge', 'counter', 'heal'].includes(card.kind)) {
    const similar = active.filter(agent => agent.kind === card.kind).length
    return actor.hand.length > actor.hp && (c.counts[card.kind] || 0) > 1 && !similar ? 2 : -2
  }
  return -2
}

function insectScore(c, action, data) {
  const { state } = c
  const counts = { larger: 0, equal: 0, smaller: 0 }
  const size = data.previous ? rulesCardName(data.previous).length : 0
  for (const card of Object.values(cardDefinitions).filter(card => state.packs.includes(card.packId))) {
    const delta = rulesCardName(card).length - size
    counts[delta > 0 ? 'larger' : delta < 0 ? 'smaller' : 'equal'] += card.count
  }
  if (action.value === 'start') {
    // The first two reveals are kept even when the first guess fails.
    return state.deck.length + state.discard.length >= 2 ? 4 : -1
  }
  return counts[action.value] || -1
}

module.exports = { judgmentScore, hairScore, deckOrder, physicsScore, bioScore, studioScore, insectScore }
