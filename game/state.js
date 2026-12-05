const { randomInt } = require('node:crypto')
const { isRed, rankValue } = require('./cards')
const { modify, modifyGlobal } = require('./skills')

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
  state.log.push({ id, type, message, actorId, time: new Date().toISOString(), ...structuredClone(details) })
  if (state.log.length > 250) state.log.shift()
}

function queue(state, ...effects) {
  state.effects.unshift(...effects.filter(Boolean))
}

function cardLifecycle(state, entry, card, name) {
  if (card) queue(state, { type: 'skillEvent', name, playerId: entry?.id, card: { ...card } })
}

function removeCard(cards, id) {
  const index = cards.findIndex((card) => card.id === id)
  return index < 0 ? undefined : cards.splice(index, 1)[0]
}

function discard(state, card, { discarded = true, notify = true } = {}) {
  if (!card) return
  const ownerId = card.lastOwnerId
  delete card.effectiveKind
  delete card.originId
  delete card.exhausted
  delete card.playableSide
  delete card.aidFrom
  delete card.lastOwnerId
  const fromZone = card.fromZone
  delete card.fromZone
  const safeDiscard = card.safeDiscard
  delete card.safeDiscard
  delete card.public
  delete card.hidden
  delete card.returnToHandAtTurnClose
  delete card.pledgeTurn
  state.discard.push(card)
  if (ownerId && notify) {
    const entry = { type: 'skillEvent', playerId: ownerId, card: { ...card, fromZone, safeDiscard } }
    queue(state, { ...entry, name: 'cardEnteredDiscard' }, discarded ?
      { ...entry, name: 'cardDiscarded', discardEntryEmitted: true } : null)
  }
}

function takeTop(state, bottom = false) {
  if (!state.deck.length && state.discard.length) {
    state.deck = shuffle(state, state.discard)
    state.discard = []
    log(state, 'deck', '牌堆耗尽，弃牌已重新洗入。')
  }
  return bottom ? state.deck.shift() : state.deck.pop()
}

function gainHandCards(state, target, ...cards) {
  const gained = cards.filter(Boolean)
  if (!target?.alive || !gained.length) return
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
  return entry.equipment.filter((card) => !card.exhausted && card.slot === slot && !entry.disabledSlots.includes(slot))
}

function hasEquipment(entry, kind) {
  return entry.equipment.some((card) => !card.exhausted && card.kind === kind && !entry.disabledSlots.includes(card.slot))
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
  const limit = (hasEquipment(entry, 'repeater') ? 100 : 1) + (entry.flags.extraAttacks || 0)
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
  return state.effects.find((effect) => effect.damageId === damageId && ['damageReaction', 'dealDamage'].includes(effect.type))
}

function virtualAttack(state, source, target, { element, amount = 1, card, ignoreArmor = false } = {}) {
  if (!source?.alive || !target?.alive || source.id === target.id) return
  const kind = element === 'fire' ? 'fireAttack' : element === 'thunder' ? 'thunderAttack' : 'attack'
  const effective = card || { kind, suit: null, rank: null }
  log(state, 'skill', `${source.name}通过技能向${target.name}发起突袭。`, source.id, { kind, targetId: target.id })
  const useId = state.lastCardUseId = (state.lastCardUseId || 0) + 1
  queue(state, { type: 'attack', virtual: true, card: effective, kind, sourceId: source.id, targetId: target.id,
    damageBonus: amount - 1, ignoreArmor, useId })
}

function virtualCard(state, source, kind, targetIds = [], { card, skillId, damageBonus = 0 } = {}) {
  if (!source?.alive) return
  const effective = card || { kind, suit: null, rank: null }
  const useId = state.lastCardUseId = (state.lastCardUseId || 0) + 1
  queue(state, { type: 'cardPlay', virtual: true, card: effective, kind, targets: targetIds,
    sourceId: source.id, damageBonus, converted: skillId || null, useId })
}

function flip(state, target) {
  target.flipped = !target.flipped
  log(state, 'status', `${target.name}${target.flipped ? '翻面' : '翻回正面'}。`, target.id)
  queue(state, { type: 'skillEvent', name: 'flipped', playerId: target.id })
}

const api = {
  player, living, inOrder, log, queue, cardLifecycle, random, discard, removeCard, removeZoneCard, findZoneCard, randomOwnedCard, takeOwnedCard, takeTop,
  draw, gainHandCards, heal, changeMaxHp, judge, beginJudgment, ownedCount, distance, attackRange, attackLimit, handLimit, hasEquipment, equipCards,
  putEquipment, loseHp, damage, pendingDamage, virtualAttack, virtualCard, flip, isRed, rankValue,
}

module.exports = { RuleError, requireRule, initialSeed, shuffle, api }
