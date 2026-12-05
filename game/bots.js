const { getLegalActions } = require('./actions')
const { api } = require('./state')
const { isAttack, cardDefinitions, rankValue } = require('./cards')
const { skillScore } = require('./bot-skills')

const levels = { easy: 0, normal: 1, hard: 2, expert: 3 }
const baseValue = { heal: 9, dodge: 6, counter: 7, drawTwo: 8, steal: 7, strip: 5, duel: 4,
  attack: 4, thunderAttack: 4.5, fireAttack: 4.8, focus: 4, lightning: 1, link: 3,
  skipPlay: 7, skipDraw: 6, fireProbe: 3, lab: 5, tutoring: 4, challenge: 3, contraband: 1 }
const equipmentValue = { repeater: 7, longbow: 7, extended: 5, warAxe: 5, shield: 8, vest: 8,
  barrier: 6, boots: 5, buffer: 7, badge: 4, firstAidKit: 5 }

function alliances(state, actor, living, level) {
  const relations = new Map()
  const lord = state.mode === 'identity' && (living.find(p => p.id === state.firstPlayerId) || living.find(p => p.role === 'lord'))
  const contenders = living.filter(p => !p.flags.ghost).length
  const hostility = new Map()
  if (lord && level > 0) {
    // Only public events directed at the publicly known lord supply identity evidence.
    for (const e of state.log) {
      if ((e.only && e.only !== actor.id) || !e.actorId || e.actorId === lord.id) continue
      let aggression = 0
      if (e.targetId === lord.id) aggression = e.type === 'heal' ? -2 : ['damage', 'healthLoss'].includes(e.type) ? Math.min(3, e.amount || 0) : 0
      if (level === 3 && e.type === 'play' && e.targetIds?.includes(lord.id)) {
        if (isAttack(e.kind) || ['duel', 'fireProbe', 'skipDraw', 'skipPlay', 'tutoring'].includes(e.kind)) aggression += 1
        if (e.kind === 'lab') aggression -= 1
      }
      if (aggression) hostility.set(e.actorId, (hostility.get(e.actorId) || 0) + aggression)
    }
  }
  for (const p of living) {
    let r = -1
    if (p.id === actor.id) r = 1
    else if (state.mode === 'teams') r = p.team === actor.team ? 1 : -1
    else if (lord) {
      const aggression = hostility.get(p.id) || 0
      if (p === lord) r = actor.role === 'rebel' || (actor.role === 'renegade' && contenders === 2) ? -1.45 : 1.3
      else if (actor.role === 'renegade') r = aggression > 0 && lord.hp <= 2 ? -1.1 : -0.8
      else if (actor.role === 'rebel') r = aggression > 0 ? 0.8 : aggression < 0 ? -1 : -0.12
      else r = aggression > 0 ? -1.15 : aggression < 0 ? 0.75 : -0.55
    }
    relations.set(p.id, r)
  }
  return relations
}

function context(state, actor, actions) {
  const level = levels[actor.difficulty] ?? 1
  const living = api.living(state)
  const relations = alliances(state, actor, living, level)
  const relation = p => p ? relations.get(p.id) || 0 : 0
  const players = new Map(living.map(p => [p.id, p]))
  const player = id => players.get(id)
  const cards = new Map()
  const counts = {}
  for (const c of [...actor.hand, ...actor.equipment, ...actor.sideCards]) cards.set(c.id, c)
  for (const c of actor.hand) counts[c.kind] = (counts[c.kind] || 0) + 1
  const attackCount = (counts.attack || 0) + (counts.fireAttack || 0) + (counts.thunderAttack || 0)
  const handValues = new Map()
  function value(card) {
    if (!card) return 0
    if (handValues.has(card.id)) return handValues.get(card.id)
    let v = baseValue[card.kind] ?? equipmentValue[card.kind] ?? 4
    if (card.kind === 'heal') v += actor.hp <= 2 ? 3 : 0
    if (level >= 1) {
      if (card.kind === 'dodge') v += (counts.dodge || 0) <= 1 ? 3 : -1
      if (isAttack(card.kind) && attackCount >= 3 && !api.hasEquipment(actor, 'repeater')) v -= 1.5
      if (card.type === 'equipment' && actor.equipment.some(e => e.slot === card.slot && e.id !== card.id)) v -= 2.5
      if (card.kind === 'focus' && actor.hp === 1) v += 4
    }
    if (level === 3) {
      if (actor.characterId === 'hero_042' && !actor.markers.silenced && card.type === 'basic') v = 4
      if (actor.characterId === 'hero_002' && card.suit === 'heart') v += 1.7
      if (actor.characterId === 'hero_074' && card.type === 'basic') v += 1
      if (card.kind === 'heal' && actor.hp < actor.maxHp && counts.heal === 1) v += 3
      if (card.kind === 'dodge' && counts.dodge === 1 && !api.hasEquipment(actor, 'shield')) v += 2
      if (card.kind === 'lightning' && actor.characterId === 'hero_010') v += 3
      if (card.kind === 'barrier' && actor.equipment.includes(card) && actor.hp < actor.maxHp) v = 1
    }
    handValues.set(card.id, v)
    return v
  }
  const offense = actions.some(a => (isAttack(a.as || cards.get(a.cardId)?.kind) || a.value === 'attack'
    || a.skillId === 'hero_067:蝴蝶') && a.targetIds?.some(id => relation(player(id)) < 0))
  const ctx = { state, actor, level, living, player, cards, counts, value, relation, attackCount, offense }
  if (level === 3) ctx.plan = expertPlan(ctx, actions)
  ctx.damage = (p, amount = 1, element) => damageScore(ctx, p, amount, element)
  ctx.play = (kind, action, card) => playCard(ctx, kind, action, card)
  return ctx
}

function expertPlan(c, actions) {
  const { actor, state } = c
  const attackable = new Set()
  for (const a of actions) {
    const kind = a.as || c.cards.get(a.cardId)?.kind
    if (isAttack(kind) || a.value === 'attack' || a.skillId === 'hero_067:蝴蝶') {
      for (const id of a.targetIds || []) attackable.add(id)
    }
  }
  const liveEnemies = c.living.filter(p => !p.flags.ghost && c.relation(p) < 0)
  const enemyPower = new Map(liveEnemies.map(p => [p.id, Math.min(3, p.hand.length * 0.22 + p.equipment.length * 0.45)]))
  const handLimit = actor.hand.length ? api.handLimit(state, actor) : 0
  const armor = actor.equipment.find(card => card.slot === 'armor')?.kind
  return { attackable, enemyPower, handLimit, armor, enemyCount: liveEnemies.length }
}

// The sign represents whether the actor wants this player to take damage.
function directDamage(c, target, amount) {
  if (target.flags.ghost) return 0
  const pressure = c.level === 0 ? 0.4 : c.level === 1 ? 1 : c.level === 2 ? 1.8 : 2.8
  const lethal = target.hp <= amount
  const shield = target.markers.shield || 0
  let utility = -c.relation(target) * (4.2 + Math.min(3, amount - 1) * 3
    + (lethal ? 3 * pressure : Math.max(0, 3 - target.hp) * pressure)) * (shield ? 0.32 : 1)
  if (c.level === 3) {
    // Eliminating a seat denies its future turns. Wounding a retaliation hero may help it.
    if (lethal) utility *= 1 + (c.plan.enemyPower.get(target.id) || 0) * 0.15
    if (!lethal && ['hero_006', 'hero_017', 'hero_042', 'hero_048', 'hero_058'].includes(target.characterId)) utility *= 0.73
    if (target.characterId === 'hero_044' && target.flags.civilized?.[c.actor.id] === c.state.turn.number) utility = 0
    if (target.flags.abdicated && c.player(target.flags.abdicated)?.markers.lord && lethal) utility *= 0.15
  }
  return utility
}

function damageScore(c, target, amount, element) {
  if (!target) return 0
  const ignore = api.hasEquipment(c.actor, 'longbow') || c.actor.flags.awakenedRage
  if (element === 'fire' && !ignore && api.hasEquipment(target, 'vest')) amount++
  if (!ignore && api.hasEquipment(target, 'barrier')) amount = 1
  let result = directDamage(c, target, amount)
  if (c.level >= 2 && element && target.linked) {
    for (const other of c.living) {
      if (other !== target && other.linked) result += directDamage(c, other, amount) * 0.9
    }
  }
  return result
}

function takeScore(c, target, action) {
  const rel = c.relation(target)
  if (action.value === 'hand') return -rel * (3.2 + Number(target.hand.length === 1))
  const judge = target.judgment.find(item => item.id === action.cardId)
  if (judge) return rel * ((judge.effectiveKind || judge.kind) === 'lightning' ? 3 : 7)
  const item = target.equipment.find(entry => entry.id === action.cardId)
  if (!item) return 0
  const strength = (equipmentValue[item.kind] || 4) - (item.kind === 'barrier' && target.hp < target.maxHp ? 5 : 0)
  return -rel * strength
}

function bestRemoval(c, target) {
  let best = target.hand.length ? takeScore(c, target, { value: 'hand' }) : -Infinity
  for (const item of [...target.equipment, ...target.judgment]) best = Math.max(best, takeScore(c, target, { cardId: item.id }))
  return Number.isFinite(best) ? best : -1
}

function attackScore(c, target, kind, bonus = c.actor.flags.focus || 0) {
  if (!target || target.flags.ghost) return -12
  if (kind === 'attack' && api.hasEquipment(target, 'vest') && !api.hasEquipment(c.actor, 'longbow') && !c.actor.flags.awakenedRage) return -12
  const raw = c.damage(target, 1 + bonus, cardDefinitions[kind]?.element)
  let chance = 1
  if (c.level >= 2) chance = (target.hand.length === 0 ? 1.35 : 1 - Math.min(0.35, target.hand.length * 0.065))
  if (c.level === 3 && api.hasEquipment(target, 'shield') && !api.hasEquipment(c.actor, 'longbow')) chance *= 0.7
  return raw * chance
}

function playCard(c, kind, action, card) {
  const { actor, level } = c
  const targets = action.targetIds || []
  const target = c.player(targets[0])
  const rel = c.relation(target)
  const definition = cardDefinitions[kind]
  if (!definition) return -20
  if (isAttack(kind)) return targets.reduce((n, id) => n + attackScore(c, c.player(id), kind), 0)
  if (definition.type === 'equipment') {
    const old = actor.equipment.find(item => item.slot === definition.slot)
    const worth = equipmentValue[kind] + (kind === 'repeater' ? Math.min(4, c.attackCount) * (level >= 2 ? 2 : 0.5) : 0)
    if (!old) return worth + (level === 3 && kind === 'longbow' ? 2 : 0)
    if (old.kind === 'barrier' && actor.hp < actor.maxHp) return 8
    return worth - equipmentValue[old.kind] - (old.kind === 'repeater' ? 2 * c.attackCount : 0) - 0.5
  }
  switch (kind) {
    case 'heal': return (actor.hp <= 2 ? 12 : 6.5) + Number(api.hasEquipment(actor, 'firstAidKit')) * 2
    case 'drawTwo': return 12
    case 'duel': return c.damage(target) * Math.max(0.12, Math.min(1.7, 1 + 0.3 * (c.attackCount - Number(isAttack(card?.kind))) - target.hand.length * (level >= 2 ? 0.14 : 0.07)))
      - (level === 3 && actor.hp === 1 && c.attackCount <= 1 && target.hand.length >= 2 ? 4 : 0)
    case 'strip': case 'steal': {
      let score = bestRemoval(c, target) + (kind === 'steal' ? 1.6 : 0)
      if (level === 3 && rel < 0 && !target.flags.ghost) {
        if (target.hand.length === 1 && c.plan.attackable.has(target.id)) score += 5
        if (target.equipment.some(e => e.slot === 'armor') && c.attackCount) score += 3
        if (kind === 'steal') score += 3
      }
      return score
    }
    case 'skipPlay': return -rel * (5 + Math.min(3, target.hand.length * 0.6))
    case 'skipDraw': case 'tutoring': return -rel * (kind === 'skipDraw' ? 5 : 3)
    case 'focus': return c.offense ? (level >= 2 ? 15 : 5.5) - (actor.hp === 1 && level === 3 && !c.counts.heal ? 4 : 0) : -1
    case 'raid': case 'volley': return c.living.reduce((n, p) => n + (p === actor || api.hasEquipment(p, 'vest') ? 0 :
      c.damage(p) * (level >= 2 && p.hand.length ? 0.65 : 1)), 0)
    case 'groupHeal': return c.living.reduce((n, p) => n + (p.hp < p.maxHp ? c.relation(p) * (p.hp <= 2 ? 7 : 4) : 0), 0)
    case 'supplyDraft': {
      const net = c.living.reduce((n, p) => n + c.relation(p), 0)
      // In a duel the opponent also gets a card. Giving them a response before attacking is costly.
      if (level === 3 && c.plan.enemyCount === 1 && c.living.length === 2) return c.offense ? -1 : actor.hand.length > c.plan.handLimit ? 1 : -1
      return 2 + net * 0.9
    }
    case 'link': {
      if (!targets.length) return 2.4
      const canChain = c.counts.fireAttack || c.counts.thunderAttack || c.counts.fireProbe
      const linked = c.living.some(p => p.linked && c.relation(p) < 0)
      return targets.reduce((n, id) => {
        const p = c.player(id)
        return n + c.relation(p) * (p.linked ? 3 : -(canChain && (linked || targets.length > 1) ? 2.8 : 0.5))
      }, 0)
    }
    case 'lightning': return target && target !== actor ? -rel * 4 : -1
    case 'lab': return 2 + rel * (target.markers.shield ? 3 : 5)
    case 'challenge': {
      const high = actor.hand.reduce((best, item) => item.id === card?.id ? best : Math.max(best, rankValue(item)), 0)
      const win = (high / 13) ** Math.min(8, target.hand.length)
      return 4 * (win + (1 - win) * rel) - 1
    }
    case 'fireProbe': {
      const suits = new Set(actor.hand.filter(item => item.id !== card?.id).map(item => item.suit))
      return c.damage(target, 1, 'fire') * suits.size / 4 - 0.6
    }
    case 'swap': return actor.hand.length > 1 && actor.hand.every(item => item.id === card?.id || c.value(item) < 5) ? 1 : -1
    default: return -1
  }
}

function responseScore(c, action, actions) {
  const { state, actor } = c
  const pending = state.pending
  const { effect = {}, kind } = pending
  const target = c.player(pending.targetId)
  const card = c.cards.get(action.cardId || action.cardIds?.[0])
  const rel = c.relation(target)
  if (kind === 'skill') return skillScore(c, action)
  if (kind === 'choice') {
    switch (effect.selection) {
      case 'takeCard': return takeScore(c, target, action)
      case 'draft': return c.value(effect.draft.cards.find(item => item.id === action.cardId))
      case 'fireDiscard': return c.damage(target, 1, 'fire') - c.value(card) * 0.32
      case 'axe': return c.damage(target, effect.amount, effect.element) - action.cardIds.reduce((n, id) => n + c.value(c.cards.get(id)) * 0.4, 0)
      case 'fireReveal': return 1 + (card?.suit === 'diamond' ? 0.1 : 0)
      default: return 1
    }
  }
  const cost = action.equipment || (action.type === 'skill' && !card) ? 0 : c.value(card) * 0.28
  if (kind === 'rescue') {
    if (rel <= 0) return -20
    // Limited self-reset also discards the actor's entire board.
    return 14 * rel - cost - (action.skillId === 'hero_018:放弃（限定技）' && actor.hand.length > 1 ? 5 : 0)
  }
  if (kind === 'counter') {
    let benefit = -rel * 4
    if (['drawTwo', 'lab', 'supplyDraft'].includes(effect.kind)) benefit = rel * (effect.kind === 'supplyDraft' ? 2 : 5)
    if (effect.kind === 'lab') benefit += c.relation(c.player(effect.sourceId)) * 2
    if (effect.kind === 'groupHeal') benefit = target?.hp < target?.maxHp ? rel * (target.hp <= 2 ? 7 : 4) : 0
    if (effect.kind === 'link') benefit = rel * (target?.linked ? 2 : -1)
    if (['steal', 'strip'].includes(effect.kind) && target?.judgment.length) benefit = bestRemoval(c, target) * (c.relation(c.player(effect.sourceId)) < 0 ? -1 : 1)
    if (['raid', 'volley', 'duel'].includes(effect.kind)) {
      if (api.hasEquipment(target, 'vest') && effect.kind !== 'duel') benefit = 0
      else if (target === actor && c.level >= 2 && (effect.kind === 'volley' ? c.counts.dodge : c.attackCount)) benefit *= 0.3
      else benefit = c.damage(target)
    }
    return (pending.canceled ? benefit : -benefit) - cost - (c.level === 3 ? 0.7 : 0.2)
  }
  if (kind === 'attack' || kind === 'dodge') {
    if (c.level >= 2 && pending.required > 1 && !actions.some(a => a.equipment || a.type === 'skill')) {
      if (new Set(actions.map(a => a.cardId).filter(Boolean)).size < pending.required) return -1
    }
    // Free judgment attempts leave the normal response available on failure.
    if (action.equipment || action.skillId === 'hero_007:八卦') return 15
    if (action.skillId === 'hero_056:蛰伏' && !actor.flipped) return actor.hp <= 1 ? 9 : 2.8
    if (c.level === 3) {
      const absorbed = actor.markers.shield && effect.amount <= 1 && !(effect.element === 'fire' && c.plan.armor === 'vest')
      if (absorbed && !effect.duel && cost > 1) return -1
      if (effect.duel && actor.hp >= 3 && c.attackCount <= 1 && c.player(pending.sourceId)?.hand.length >= 5 &&
          ['hero_006', 'hero_017', 'hero_042', 'hero_048'].includes(actor.characterId)) return -1
      if (action.skillId === 'hero_060:踢球') return actor.hp <= 1 ? 8 : 2
    }
    return 10 - cost - (action.skillId === 'hero_002:化解' && card?.suit !== 'heart' ? 1 : 0)
  }
  return 1 - cost
}

// Order actions that compete for the same resource or change one another's chance to resolve.
function expertPriority(c, action, card, score) {
  const { actor, plan } = c
  const kind = action.as || card.kind
  const target = c.player(action.targetIds?.[0])
  const spare = actor.hand.length - plan.handLimit
  if (score <= 0) return score
  if (kind === 'drawTwo') return score + 5
  if (kind === 'focus' && c.offense) return score + 5
  if (kind === 'longbow' && c.attackCount && c.living.some(p => c.relation(p) < 0 && p.equipment.some(e => e.slot === 'armor'))) return 17
  if (kind === 'repeater' && c.attackCount >= 2) return score + 7
  if (kind === 'heal' && actor.hp === 1) return score + 5
  if (kind === 'skipPlay' && target && c.relation(target) < 0) {
    return score + (plan.enemyPower.get(target.id) || 0) + (target.flipped ? -4 : 0)
  }
  if (kind === 'duel' && target && c.relation(target) < 0) {
    if (target.hand.length === 0) return score + 5
    // Play available attacks first when there is no spare attack for a long duel.
    if (c.attackCount <= 1 && target.hand.length >= 2) return score - (actor.hp < 3 ? 6 : 3)
  }
  if (kind === 'link' && !action.targetIds?.length) return 9
  if (kind === 'fireProbe' && actor.hand.length <= 2 && spare <= 0) return score - 2
  if (kind === 'lab' && target && c.relation(target) > 0 && !target.markers.shield) return score + 3
  if (kind === 'groupHeal' && actor.hp < actor.maxHp && c.counts.heal && score >= 4) return score + 8
  if (['raid', 'volley'].includes(kind) && c.offense) return score + 1.2
  return score
}

function discardAction(c, count) {
  if (c.level !== 3) {
    const sorted = [...c.actor.hand].sort((a, b) => c.value(a) - c.value(b))
    return { type: 'discard', cardIds: sorted.slice(0, count).map(card => card.id) }
  }
  const remaining = [...c.actor.hand]
  const copies = { ...c.counts }
  const cardIds = []
  while (cardIds.length < count && remaining.length) {
    let best = 0
    let least = Infinity
    for (const [i, item] of remaining.entries()) {
      const reserve = copies[item.kind] === 1 && ['dodge', 'counter', 'heal'].includes(item.kind) ? 3 : 0
      const v = c.value(item) + reserve - Math.max(0, copies[item.kind] - 1) * 1.7
      if (v < least) { least = v; best = i }
    }
    const [card] = remaining.splice(best, 1)
    copies[card.kind]--
    cardIds.push(card.id)
  }
  return { type: 'discard', cardIds }
}

function chooseBotAction(state, actorId) {
  const actions = getLegalActions(state, actorId)
  if (!actions.length) return null
  const actor = api.player(state, actorId)
  if (actions.length === 1 && actions[0].type !== 'discard') return actions[0]
  const c = context(state, actor, actions)
  if (actions[0].type === 'discard') {
    return discardAction(c, actions[0].cardIds.length)
  }
  if (actor.markers.lord && state.mode === 'identity' && c.living.length === 2 &&
      c.living.some(p => p.flags.abdicated === actor.id && c.relation(p) < 0)) {
    const defer = actions.find(a => a.type === 'pass' || a.type === 'end')
    if (defer) return defer
  }
  let best = actions[0]
  let bestScore = -Infinity
  for (const action of actions) {
    let score = 0
    if (!['end', 'pass'].includes(action.type)) {
      if (state.pending) score = responseScore(c, action, actions)
      else if (action.type === 'skill') score = skillScore(c, action)
      else {
        const card = c.cards.get(action.cardId)
        score = c.play(action.as || card.kind, action, card)
        if (c.level === 3) score = expertPriority(c, action, card, score)
        if (action.as && action.as !== card.kind && action.skillId) score -= c.value(card) * (c.level >= 2 ? 0.42 : 0.18)
        if (c.level === 3 && actor.characterId === 'hero_015' && actor.flags.previousCard &&
            (card.suit === actor.flags.previousCard.suit || card.rank === actor.flags.previousCard.rank)) score += 2
      }
    }
    if (score > bestScore) { bestScore = score; best = action }
  }
  return best
}

module.exports = { chooseBotAction }
