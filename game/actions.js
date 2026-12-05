const { cardDefinitions, isAttack, isRed } = require('./cards')
const { api } = require('./state')
const { getSkillActions, getTransforms, modify, modifyGlobal } = require('./skills')

const { attackLimit, attackRange, distance, handLimit, ownedCount } = api

function contextFor(state, player, details = {}) {
  return { state, player, api, ...details }
}

function matchesKind(kind, expected) {
  return expected === 'attack' ? isAttack(kind) : kind === expected
}

function cardOptions(state, player, card, pending = null) {
  const context = contextFor(state, player, { pending })
  const replacement = modify('replaceKind', { ...context, card }, card.kind)
  const options = replacement === card.kind ? [{}] : [{ as: replacement }]
  return options.concat(getTransforms(context, card))
}

function playableCards(player) {
  return [...player.hand, ...player.sideCards.filter((card) => card.playableSide && !card.exhausted)]
}

function canUseCard(context) {
  const { state, player, card, kind } = context
  if (player.flags.ghostEquipmentSpent && cardDefinitions[kind]?.type === 'equipment') return false
  const restriction = player.flags.baldRestriction
  if (restriction?.turn === state.turn.number && restriction.colors.includes(isRed(card))) return false
  return modify('canUseCard', context, true)
}

function hasDelay(player, kind) {
  return player.judgment.some((card) => (card.effectiveKind || card.kind) === kind)
}

function targetSets(state, player, card, kind, skillId) {
  const definition = cardDefinitions[kind]
  if (!definition) return []
  const context = contextFor(state, player, { card, kind, skillId })
  if (!modify('canPlay', context, true) || !canUseCard(context)) return []
  const others = api.inOrder(state, player.id).filter((target) =>
    !modify('immuneTarget', contextFor(state, target, { source: player, kind, card }), false))
  const nearby = (target, range) => modify('ignoreDistance', { ...context, target }, false) || distance(state, player, target) <= range
  const pick = (candidates) => candidates.map((target) => [target.id])
  switch (definition.target) {
    case 'response': return []
    case 'selfHeal': return player.hp < player.maxHp && modify('healAmount', context, 1) > 0 ? [[]] : []
    case 'focus': return player.flags.focusUsed ? [] : [[]]
    case 'attack': {
      if (state.turn.attacks >= attackLimit(state, player, card)) return []
      const targets = others.filter((target) => nearby(target, attackRange(state, player)))
      const choices = pick(targets)
      if (modify('attackTargetCount', context, 1) > 1) {
        for (const [index, target] of targets.entries()) {
          for (const other of targets.slice(index + 1)) choices.push([target.id, other.id])
        }
      }
      return choices
    }
    case 'other': return pick(others)
    case 'otherCards': return pick(others.filter((target) => ownedCount(target) > 0))
    case 'adjacentCards': return pick(others.filter((target) => ownedCount(target) > 0 && nearby(target, 1)))
    case 'otherHand':
      if (['swap', 'challenge'].includes(kind) && player.hand.length < 2) return []
      return pick(others.filter((target) => target.hand.length > 0))
    case 'delayOther': return pick(others.filter((target) => !hasDelay(target, kind)))
    case 'delayAdjacent': return pick(others.filter((target) => !hasDelay(target, kind) && nearby(target, 1)))
    case 'delaySelf': {
      const candidates = modify('anyJudgmentTarget', context, false) ? [player, ...others] : [player]
      const available = candidates.filter((target) => !hasDelay(target, kind))
      return available.map((target) => target.id === player.id ? [] : [target.id])
    }
    case 'link': {
      const targets = [player, ...others]
      const results = [...(card.kind === 'link' && !skillId ? [[]] : []), ...pick(targets)]
      for (const [index, target] of targets.entries()) {
        for (const other of targets.slice(index + 1)) results.push([target.id, other.id])
      }
      return results
    }
    case 'self':
      return definition.type === 'equipment' && player.disabledSlots.includes(definition.slot) ? [] : [[]]
    default: return [[]]
  }
}

function responseActions(state, player, pending) {
  if (pending.playerId !== player.id) return []
  if (pending.kind === 'skill') {
    return [
      { type: 'pass' },
      ...pending.options.map((option) => ({ type: 'skill', skillId: pending.skillId, ...option })),
    ]
  }
  if (pending.kind === 'choice') {
    const options = pending.options.filter((option) => !option.cardId || pending.effect.selection !== 'fireReveal' ||
      player.hand.some((card) => card.id === option.cardId))
    return [...(pending.optional || !options.length ? [{ type: 'pass' }] : []), ...options]
  }
  const context = contextFor(state, player, { pending })
  if (!modifyGlobal('canRespond', context, modify('canRespond', context, true))) return [{ type: 'pass' }]
  const actions = [{ type: 'pass' }, ...getSkillActions(context, true)]
  const wanted = pending.kind === 'rescue' ? 'heal' : pending.kind
  for (const card of playableCards(player)) {
    for (const transform of cardOptions(state, player, card, pending)) {
      const kind = transform.as || card.kind
      const selfRescue = pending.kind === 'rescue' && pending.targetId === player.id && kind === 'focus'
      if ((matchesKind(kind, wanted) || selfRescue) && canUseCard({ ...context, card, kind })) {
        actions.push({ type: 'respond', cardId: card.id, ...transform })
      }
    }
  }
  if (pending.kind === 'dodge' && !pending.effect.ignoreArmor && api.hasEquipment(player, 'shield') && !pending.usedArmor) {
    actions.push({ type: 'respond', equipment: 'shield' })
  }
  return actions
}

function getLegalActions(state, actorId) {
  const player = api.player(state, actorId)
  if (!player?.alive || state.result) return []
  if (state.pending) return responseActions(state, player, state.pending)
  if (state.turn.playerId !== player.id) return []
  if (state.turn.phase === 'discard') {
    const excess = Math.max(0, player.hand.length - handLimit(state, player))
    return [{ type: 'discard', cardIds: player.hand.slice(0, excess).map((card) => card.id) }]
  }
  if (state.turn.phase !== 'play') return []
  const actions = [{ type: 'end' }, ...getSkillActions(contextFor(state, player))]
  for (const card of playableCards(player)) {
    for (const transform of cardOptions(state, player, card)) {
      const kind = transform.as || card.kind
      for (const targets of targetSets(state, player, card, kind, transform.skillId)) {
        actions.push({ type: 'play', cardId: card.id, ...transform, ...(targets.length ? { targetIds: targets } : {}) })
      }
    }
  }
  return actions
}

function sameList(first, second) {
  if (first !== undefined && !Array.isArray(first)) return false
  const given = first || []
  const expected = second || []
  return given.length === expected.length && given.every((id) => expected.includes(id)) && new Set(given).size === expected.length
}

function matchLegalAction(action, candidates) {
  const matching = candidates.filter((candidate) =>
    candidate.type === action.type &&
    candidate.cardId === action.cardId &&
    candidate.as === action.as &&
    (action.skillId === undefined || candidate.skillId === action.skillId) &&
    candidate.equipment === action.equipment &&
    candidate.value === action.value &&
    sameList(action.targetIds, candidate.targetIds) &&
    sameList(action.cardIds, candidate.cardIds))
  return matching.find((candidate) => (candidate.targetIds || []).every((id, index) => id === action.targetIds?.[index])) || matching[0]
}

module.exports = { getLegalActions, matchLegalAction, contextFor, responseActions, hasDelay, targetSets }
