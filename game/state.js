const { randomInt } = require('node:crypto')
const { cardDefinitions, makeCard, isAttack, isRed, rankValue, spearFace } = require('./cards')
const { clearSidePile } = require('./side-piles')
const { modify, modifyGlobal, onConversion, resolveSkill } = require('./skills')

class RuleError extends Error {
  constructor(message) {
    super(message)
    this.name = 'RuleError'
    this.code = 'INVALID_ACTION'
  }
}

function requireRule(condition, message) {
  if (!condition) throw new RuleError(message)
}

function initialSeed(seed) {
  if (seed === undefined) return randomInt(1, 0x100000000)
  let hash = 2166136261
  for (const character of String(seed)) hash = Math.imul(hash ^ character.codePointAt(0), 16777619)
  return (hash >>> 0) || 1
}

function random(state, count) {
  let seed = state.seed >>> 0
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  state.seed = seed >>> 0
  return Math.floor(state.seed / 0x100000000 * count)
}

function shuffle(state, cards) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = random(state, i + 1)
    ;[cards[i], cards[j]] = [cards[j], cards[i]]
  }
  return cards
}

function player(state, id) {
  return state.players.find((entry) => entry.id === id)
}

function living(state) {
  return state.players.filter((entry) => entry.alive)
}

function inOrder(state, fromId, includeFirst = false) {
  const start = state.players.findIndex((entry) => entry.id === fromId)
  const rotated = [...state.players.slice(start + 1), ...state.players.slice(0, start + 1)]
  if (includeFirst) rotated.unshift(rotated.pop())
  return rotated.filter((entry) => entry.alive && (includeFirst || entry.id !== fromId))
}

function log(state, type, message, actorId = null, details = {}) {
  const id = ++state.lastLogId
  state.log.push({ id, type, message, actorId, time: state.simulation ? null : new Date().toISOString(), ...(state.simulation ? details : structuredClone(details)) })
  if (state.log.length > 250) state.log.shift()
}

function queue(state, ...effects) {
  const items = effects.filter(Boolean)
  if (state.mode !== 'doubleTeams') {
    state.effects.unshift(...items)
    return
  }
  state.effects.unshift(...items.map(effect => effect.type === 'skillEvent' && effect.life === undefined
    ? { ...effect, life: player(state, effect.playerId)?.life } : effect))
}

function cardLifecycle(state, entry, card, name) {
  if (card) queue(state, { type: 'skillEvent', name, playerId: entry?.id, card: { ...card } })
}

function removeCard(cards, id) {
  const index = cards.findIndex((card) => card.id === id)
  return index < 0 ? undefined : cards.splice(index, 1)[0]
}

function restoreCardFace(card) {
  if (!card.originalFace) return
  Object.assign(card, card.originalFace)
  delete card.originalFace
}

function discard(state, card, { discarded = true, notify = true, discardBatch, byId } = {}) {
  if (!card) return
  restoreCardFace(card)
  const ownerId = card.lastOwnerId
  delete card.effectiveKind
  delete card.originId
  delete card.redirectedBy
  delete card.delayedUseId
  delete card.quizTargetId
  delete card.discipline
  delete card.exhausted
  delete card.lastOwnerId
  const fromZone = card.fromZone
  delete card.fromZone
  const safeDiscard = card.safeDiscard
  delete card.safeDiscard
  clearSidePile(card)
  state.discard.push(card)
  if (ownerId && notify) {
    const entry = { type: 'skillEvent', playerId: ownerId, card: { ...card, fromZone, safeDiscard } }
    queue(state, { ...entry, name: 'cardEnteredDiscard' }, discarded ?
      { ...entry, name: 'cardDiscarded', discardEntryEmitted: true, discardBatch, byId } : null)
  }
}

function ensureDeck(state) {
  if (!state.deck.length && state.discard.length) {
    state.deck = shuffle(state, state.discard)
    state.discard = []
    log(state, 'deck', '牌堆耗尽，弃牌已重新洗入。')
  }
}

function takeTop(state, bottom = false) {
  ensureDeck(state)
  return bottom ? state.deck.shift() : state.deck.pop()
}

function gainHandCards(state, target, ...cards) {
  const gained = cards.filter(Boolean)
  if (!target?.alive || !gained.length) return
  for (const card of gained) clearSidePile(card)
  target.hand.push(...gained)
  if (state.turn.number > 0) {
    queue(state, { type: 'skillEvent', name: 'handGained', playerId: target.id,
      cards: gained, card: gained[0], amount: gained.length,
      originPhase: state.turn.phase, originTurnPlayerId: state.turn.playerId })
  }
}

function draw(state, target, requested, bottom = false) {
  if (!target?.alive || requested <= 0) return []
  const cards = []
  for (let i = 0; i < requested; i++) {
    const card = takeTop(state, bottom)
    if (!card) break
    cards.push(card)
  }
  gainHandCards(state, target, ...cards)
  if (cards.length) log(state, 'draw', `${target.name}摸了 ${cards.length} 张牌。`, target.id, { count: cards.length })
  return cards
}

function heal(state, target, amount = 1, sourceId = null, reason = '') {
  if (!target?.alive || target.flags.ghost) return 0
  const context = { state, player: target, source: player(state, sourceId), amount, reason, api }
  const gained = Math.max(0, Math.min(target.maxHp - target.hp, modify('healAmount', context, amount)))
  if (gained > 0) {
    target.hp += gained
    log(state, 'heal', `${target.name}回复 ${gained} 点体力。`, sourceId, { targetId: target.id, amount: gained })
    if (reason !== 'bond') {
      for (const partner of living(state).filter((entry) => entry.flags.bond === target.id && entry.flags.silencedUntil < state.turn.number)) {
        heal(state, partner, gained, null, 'bond')
      }
    }
    queue(state, { type: 'skillEvent', name: 'healed', playerId: target.id, amount: gained, reason, sourceId })
  }
  return gained
}

function changeMaxHp(state, target, amount) {
  const before = target.maxHp
  target.maxHp = Math.min(20, Math.max(1, target.maxHp + amount))
  target.hp = Math.min(target.hp, target.maxHp)
  if (before !== target.maxHp) {
    queue(state, { type: 'skillEvent', name: 'maxHpChanged', playerId: target.id, amount: target.maxHp - before })
  }
}

function equipCards(entry, slot) {
  return [
    ...entry.equipment.filter(card => !card.exhausted && !entry.disabledSlots.includes(card.slot)),
    ...entry.sideCards.filter(card => card.study && !card.exhausted),
  ].filter(card => !slot || card.slot === slot)
}

function hasEquipment(entry, kind) {
  return equipCards(entry, cardDefinitions[kind]?.slot).some(card => card.kind === kind)
}

function removeZoneCard(state, entry, zone, id) {
  if (!entry || !zone) return undefined
  const card = removeCard(entry[zone], id)
  if (card) {
    card.lastOwnerId = entry.id
    card.fromZone = zone
  }
  if (zone === 'equipment' && card) queue(state, { type: 'skillEvent', name: 'equipmentLost', playerId: entry.id, card: { ...card } })
  if (zone === 'equipment' && card?.kind === 'barrier') heal(state, entry, 1, entry.id)
  if (zone === 'hand' && card) {
    queue(state, { type: 'skillEvent', name: 'handLost', playerId: entry.id, card },
      entry.hand.length ? null : { type: 'skillEvent', name: 'handEmpty', playerId: entry.id, card })
  }
  return card
}

function findZoneCard(entry, id) {
  return ['hand', 'equipment', 'judgment', 'sideCards'].find((zone) =>
    entry[zone].some((card) => card.id === id))
}

function randomOwnedCard(state, entry, zones = ['hand', 'equipment', 'judgment']) {
  const choices = zones.flatMap((zone) => entry[zone].map((card) => ({ zone, card })))
  return choices.length ? choices[random(state, choices.length)] : null
}

function takeOwnedCard(state, entry, zones) {
  const chosen = randomOwnedCard(state, entry, zones)
  return chosen ? removeZoneCard(state, entry, chosen.zone, chosen.card.id) : undefined
}

function putEquipment(state, entry, card) {
  if (entry.disabledSlots.includes(card.slot)) {
    discard(state, card)
    return
  }
  clearSidePile(card)
  const allowMultiple = modify('multipleEquipment', { state, player: entry, card, api }, false)
  const previous = entry.equipment.find((item) => item.slot === card.slot)
  if (previous && !allowMultiple) discard(state, removeZoneCard(state, entry, 'equipment', previous.id), { discarded: false })
  entry.equipment.push(card)
}

function judge(state, entry, source = '') {
  const card = takeTop(state)
  if (!card) return null
  log(state, 'judge', `${entry.name}判定为 ${card.name} ${card.rank}。`, entry.id, { card, reason: source })
  queue(state, { type: 'skillEvent', name: 'judged', playerId: entry.id, card })
  return card
}

function beginJudgment(state, entry, reason, continuation) {
  const verdict = takeTop(state)
  if (verdict) log(state, 'judge', `${entry.name}翻开判定牌。`, entry.id, { card: verdict, reason })
  queue(state, { type: 'judgeCard', playerId: entry.id, verdict, reason, continuation })
}

function ownedCount(entry) {
  return entry.hand.length + entry.equipment.length + entry.judgment.length
}

function distance(state, from, to) {
  if (from.id === to.id) return 0
  const seats = living(state)
  const gap = Math.abs(seats.indexOf(from) - seats.indexOf(to))
  const base = Math.min(gap, seats.length - gap)
  const fromEquipment = equipCards(from, 'offense').length
  const toEquipment = equipCards(to, 'defense').length
  const fromModifier = modify('distanceFrom', { state, player: from, target: to, api }, 0)
  const toModifier = modify('distanceTo', { state, player: to, target: from, api }, 0)
  return Math.max(1, base - fromEquipment + toEquipment + fromModifier + toModifier)
}

function attackRange(state, entry) {
  const range = Math.max(1, ...equipCards(entry, 'weapon').map((card) => card.range))
  return Math.max(0, modify('attackRange', { state, player: entry, api }, range))
}

function attackLimit(state, entry, card) {
  const limit = (hasEquipment(entry, 'repeater') ? 100 : 1) + Number(entry.role === 'landlord') + (entry.flags.extraAttacks || 0)
  return modify('attackLimit', { state, player: entry, card, api }, limit)
}

function handLimit(state, entry) {
  if (entry.flags.ghost) return 0
  const base = Math.max(0, entry.hp) + equipCards(entry, 'accessory').filter((card) => card.kind === 'badge').length
  const context = { state, player: entry, api }
  return Math.max(0, modifyGlobal('handLimit', context, modify('handLimit', context, base)))
}

function loseHp(state, target, amount = 1, sourceId = null, { deathBeforeId } = {}) {
  queue(state, { type: 'damage', targetId: target.id, sourceId, amount, healthLoss: true, deathBeforeId })
}

function damage(state, target, amount = 1, sourceId = null, details = {}) {
  queue(state, { type: 'damage', targetId: target.id, sourceId, amount, ...details })
}

function pendingDamage(state, damageId) {
  return state.effects.find((effect) => effect.damageId === damageId && ['damageReaction', 'dealDamage', 'applyDamage'].includes(effect.type))
}

function useForcedCard(state, actor, target, source, action, reasonId) {
  if (!actor?.alive || !target?.alive) return
  const pending = { kind: 'attack', playerId: actor.id, sourceId: source?.id, targetId: target.id,
    effect: { sourceId: source?.id, targetId: target.id }, noRecruit: true }
  const context = { state, player: actor, target, pending, api }
  const cardId = action.cardIds?.[0]
  const zone = cardId && findZoneCard(actor, cardId)
  const card = zone && actor[zone].find(card => card.id === cardId)
  if (action.equipment === 'spear') {
    const materials = action.cardIds.map(id => actor.hand.find(item => item.id === id))
    if (materials.length !== 2 || materials.some(item => !item)) return
    const card = spearFace(...materials)
    const useId = virtualCard(state, actor, 'attack', [target.id], { card, skillId: reasonId, damageBonus: actor.flags.focus || 0 })
    actor.flags.focus = 0
    for (const item of materials) discard(state, removeZoneCard(state, actor, 'hand', item.id), { discarded: false })
    return useId
  }
  if (action.virtualProvider) {
    const provider = action.virtualProvider
    const result = resolveSkill(context, provider)
    if (!result) return
    const declared = result.kind || result
    const kind = isAttack(declared) ? declared : 'attack'
    return virtualCard(state, actor, kind, [target.id], { card: result.card || card, skillId: reasonId })
  }
  if (!card) return
  const kind = action.as || card.kind
  const damageBonus = isAttack(kind) ? actor.flags.focus || 0 : 0
  if (isAttack(kind)) actor.flags.focus = 0
  const useId = virtualCard(state, actor, kind, [target.id], { card, skillId: reasonId,
    damageBonus: damageBonus + Number(Boolean(card.aidFrom)), physicalCard: true })
  removeZoneCard(state, actor, zone, cardId)
  if (action.as && action.value.includes(':')) onConversion({ ...context, card, kind }, { ...action, skillId: action.value }, card)
  return useId
}

function virtualAttack(state, source, target, { element, amount = 1, card, ignoreArmor = false, physicalCard = false } = {}) {
  if (!source?.alive || !target?.alive || source.id === target.id) return
  const kind = element === 'fire' ? 'fireAttack' : element === 'thunder' ? 'thunderAttack' : 'attack'
  return virtualCard(state, source, kind, [target.id], { card, damageBonus: amount - 1, ignoreArmor, physicalCard })
}

function virtualCard(state, source, kind, targetIds = [], { card, skillId, damageBonus = 0, ignoreArmor = false, physicalCard = false, materialize = false, quarrelOwnerId, retaliation, zombieBonus } = {}) {
  if (!source?.alive) return
  const insert = materialize && !physicalCard && ['equipment', 'delayed'].includes(cardDefinitions[kind]?.type)
  if (insert) {
    card = makeCard(kind, 'virtual-' + ++state.createdCardCount, card?.suit ?? null, card?.rank ?? null)
    physicalCard = true
  }
  const effective = physicalCard ? card : card ? { ...card } : { kind, suit: null, rank: null }
  const useId = state.lastCardUseId = (state.lastCardUseId || 0) + 1
  queue(state, { type: 'virtualCardUse', virtual: true, physicalCard, card: effective, kind, targets: targetIds,
    sourceId: source.id, damageBonus, converted: skillId || null, ignoreArmor, useId, quarrelOwnerId, retaliation, zombieBonus })
  if (insert) cardLifecycle(state, source, card, 'cardCreated')
  return useId
}

function flip(state, target) {
  target.flipped = !target.flipped
  log(state, 'status', `${target.name}${target.flipped ? '翻面' : '翻回正面'}。`, target.id)
  queue(state, { type: 'skillEvent', name: 'flipped', playerId: target.id })
}

const api = {
  player, living, inOrder, log, queue, cardLifecycle, random, discard, restoreCardFace, removeCard, removeZoneCard, findZoneCard, randomOwnedCard, takeOwnedCard, takeTop,
  draw, gainHandCards, heal, changeMaxHp, judge, beginJudgment, ownedCount, distance, attackRange, attackLimit, handLimit, hasEquipment, equipCards,
  putEquipment, loseHp, damage, pendingDamage, useForcedCard, virtualAttack, virtualCard, flip, isRed, rankValue,
}

module.exports = { RuleError, requireRule, initialSeed, shuffle, api }
