const { cardDefinitions, isAttack, isRed, spearFace } = require('./cards')
const { availableDeckCards } = require('./deck-arrangement')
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
  if (replacement === 'attack' && api.hasEquipment(player, 'fan') && (!pending || pending.forcedUse)) {
    options.push({ as: 'fireAttack' })
  }
  return options.concat(getTransforms(context, card))
}

function playableCards(player) {
  return [...player.hand, ...player.sideCards.filter((card) => card.playableSide && !card.hidden && !card.returnToHandAtTurnClose && !card.exhausted)]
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
      const halberd = api.hasEquipment(player, 'halberd') && player.hand.length === 1 && player.hand[0].id === card.id
      const maxTargets = halberd ? 3 : modify('attackTargetCount', context, 1)
      if (maxTargets > 1) {
        for (const [index, target] of targets.entries()) {
          for (const [second, other] of targets.entries()) {
            if (second <= index) continue
            choices.push([target.id, other.id])
            if (maxTargets >= 3) for (const last of targets.slice(second + 1)) choices.push([target.id, other.id, last.id])
          }
        }
      }
      return choices
    }
    case 'collateral': return others.flatMap(holder => holder.equipment.some(item => item.slot === 'weapon')
      ? api.inOrder(state, holder.id).filter(victim => canForceAttack(state, holder, victim)).map(victim => [holder.id, victim.id]) : [])
    case 'other': return pick(others)
    case 'otherCards': return pick(others.filter((target) => ownedCount(target) > 0))
    case 'adjacentCards': return pick(others.filter((target) => ownedCount(target) > 0 && nearby(target, 1)))
    case 'otherHand':
      if (['swap', 'challenge'].includes(kind) && player.hand.length < 2) return []
      return pick([...(kind === 'fireProbe' && player.hand.some(item => item.id !== card.id) ? [player] : []),
        ...others.filter(target => target.hand.length > 0)])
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

function spearPairs(player) {
  if (!api.hasEquipment(player, 'spear')) return []
  return player.hand.flatMap((first, index) => player.hand.slice(index + 1).map(second => ({
    cardIds: [first.id, second.id], card: spearFace(first, second),
  })))
}

function canForceAttack(state, holder, victim) {
  const context = contextFor(state, holder, { target: victim, kind: 'attack' })
  return (modify('ignoreDistance', context, false) || distance(state, holder, victim) <= attackRange(state, holder)) &&
    !['attack', 'fireAttack', 'thunderAttack'].every(kind =>
      modify('immuneTarget', contextFor(state, victim, { source: holder, kind }), false))
}

function responseActions(state, player, pending) {
  if (pending.playerId !== player.id) return []
  if (pending.kind === 'skill') {
    if (pending.data?.arrangeDeck) {
      const topIds = availableDeckCards(state, pending.data).map(card => card.id)
      return [{ type: 'pass' }, ...(topIds.length ? [{
        type: 'skill', skillId: pending.skillId, value: 'arrange', topIds, bottomIds: [],
      }] : [])]
    }
    let options = pending.options
    if (pending.data?.selectFromCurrentHand) {
      const owner = api.player(state, pending.data.ownerId)
      options = owner?.alive && owner.hand.some(card => card.id === pending.data.cardId)
        ? player.hand.map(card => ({ cardIds: [card.id] })) : []
    }
    if (pending.skillId === 'hero_039:白眼' && pending.data?.onPass) {
      const target = api.player(state, pending.data.targetId)
      options = target?.alive ? forcedAttacks(state, player, target, target, true) : []
    }
    return [
      { type: 'pass' },
      ...options.map((option) => ({ type: 'skill', skillId: pending.skillId, ...option })),
    ]
  }
  if (pending.kind === 'choice') {
    const options = pending.options.filter((option) => !option.cardId || !['fireReveal', 'fireDiscard', 'teacherSwordPay'].includes(pending.effect.selection) ||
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
  if (wanted === 'attack') {
    for (const { cardIds, card } of spearPairs(player)) {
      if (canUseCard({ ...context, card, kind: 'attack' })) actions.push({ type: 'respond', equipment: 'spear', cardIds })
    }
  }
  if (pending.kind === 'dodge' && !pending.effect.ignoreArmor && api.hasEquipment(player, 'shield') && !pending.usedArmor) {
    actions.push({ type: 'respond', equipment: 'shield' })
  }
  return actions
}

const independentAttack = new Set(['hero_046:任怨', 'hero_056:蛰伏', 'hero_060:踢球', 'hero_067:蝴蝶', 'hero_077:Vibe Research'])

function forcedAttacks(state, actor, target, source, includeDuel = false) {
  const pending = { kind: 'attack', playerId: actor.id, sourceId: source?.id, targetId: target.id,
    effect: { sourceId: source?.id, targetId: target.id }, noRecruit: true, forcedUse: true }
  const context = contextFor(state, actor, { pending, target })
  const ranged = canForceAttack(state, actor, target)
  const allowed = (kind, card) => !modify('immuneTarget', contextFor(state, target, { source: actor, kind, card }), false)
  const playable = playableCards(actor)
  const attacks = ranged ? responseActions(state, actor, pending)
    .filter(action => {
      if (action.type !== 'respond') return independentAttack.has(action.skillId)
      if (action.equipment === 'spear') {
        const materials = action.cardIds.map(id => actor.hand.find(card => card.id === id))
        return allowed('attack', spearFace(...materials))
      }
      const card = playable.find(item => item.id === action.cardId)
      return allowed(action.as || card?.kind, card)
    })
    .map(action => ({ as: action.as, equipment: action.equipment, cardIds: action.cardId ? [action.cardId] : action.cardIds, value: action.type === 'skill' && action.value ? action.skillId + '|' + action.value : action.skillId || 'attack',
      virtualProvider: action.type === 'skill' ? { ...action, type: undefined } : null })) : []
  if (!includeDuel || !allowed('duel')) return attacks
  const duels = playable.flatMap(card => cardOptions(state, actor, card, pending)
    .filter(form => (form.as || card.kind) === 'duel' && canUseCard({ ...context, card, kind: 'duel' }))
    .map(form => ({ as: form.as, cardIds: [card.id], value: form.skillId || 'duel' })))
  return [...attacks, ...duels]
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
        const action = { type: 'play', cardId: card.id, ...transform, ...(kind === 'collateral' ? { orderedTargets: true } : {}), ...(targets.length ? { targetIds: targets } : {}) }
        actions.push(action)
        if (targets.length === 1 && isAttack(kind) && api.player(state, targets[0])?.flags.roleModelFigure) {
          actions.push({ ...action, value: 'roleModel' })
        }
      }
    }
  }
  for (const { cardIds, card } of spearPairs(player)) {
    for (const targetIds of targetSets(state, player, card, 'attack')) {
      actions.push({ type: 'play', equipment: 'spear', cardIds, targetIds })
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
    (candidate.orderedTargets ? Array.isArray(action.targetIds) && action.targetIds.length === candidate.targetIds.length &&
      candidate.targetIds.every((id, index) => action.targetIds[index] === id) : sameList(action.targetIds, candidate.targetIds)) &&
    sameList(action.cardIds, candidate.cardIds))
  return matching.find((candidate) => (candidate.targetIds || []).every((id, index) => id === action.targetIds?.[index])) || matching[0]
}

module.exports = { getLegalActions, matchLegalAction, contextFor, responseActions, hasDelay, targetSets, forcedAttacks }
