
'use strict'

const { cardDefinitions, isAttack, isRed, rankValue } = require('./cards')
const { characters } = require('./catalog')

const VERSION = 2
const K = 10
const STATE = 144
const ACTION = 136
const FAMILIES = 12
const schemas = { 1: { state: 112, action: 96 }, 2: { state: STATE, action: ACTION } }
const modes = ['duel', 'identity', 'teams', 'free', 'landlord']
const roles = ['fighter', 'lord', 'guard', 'rebel', 'renegade', 'red', 'blue', 'landlord', 'farmer']
const phases = ['setup', 'start', 'judge', 'draw', 'play', 'discard', 'end']
const windows = ['skill', 'choice', 'rescue', 'attack', 'dodge', 'counter']
const types = ['pass', 'end', 'play', 'respond', 'skill', 'discard']
const kinds = Object.keys(cardDefinitions).sort()
const suits = ['spade', 'heart', 'club', 'diamond']
const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x))
const small = (n, scale = 10) => clamp((n || 0) / scale)
function hash(value, bins) {
  let n = 2166136261
  for (let i = 0; i < value.length; i++) n = Math.imul(n ^ value.charCodeAt(i), 16777619)
  return (n >>> 0) % bins
}
function mark(array, offset, items, name) {
  const i = items.indexOf(name)
  if (i >= 0) array[offset + i] = 1
}

function matchRelation(state, actor, other) {
  if (!other) return 0
  if (actor.id === other.id) return 1
  if (state.mode === 'teams' || state.mode === 'landlord') return actor.team === other.team ? 1 : -1
  if (state.mode !== 'identity') return -1
  // A living role is private in identity mode except for the public lord.
  if (other.id === state.firstPlayerId) return actor.role === 'rebel' ? -1 : actor.role === 'renegade' ? -.25 : 1
  return actor.role === 'renegade' ? -.6 : 0
}

function prepareFeatures(state, id) {
  const actor = state.players.find(p => p.id === id)
  const active = state.pending?.playerId === id ? state.pending : null
  const hand = actor.hand
  const living = state.players.filter(p => p.alive)
  const byId = new Map(living.map(p => [p.id, p]))
  const visible = new Map()
  for (const p of living) {
    for (const card of [...p.equipment, ...p.judgment, ...p.sideCards.filter(c => !c.hidden && (p === actor || c.public || c.physicallyRemoved))]) {
      visible.set(card.id, card)
    }
  }
  for (const card of hand) visible.set(card.id, card)
  if (active) {
    const cards = [active.effect?.card, ...(active.effect?.selection === 'draft' ? active.effect.draft.cards : []),
      ...(active.data?.cards || []), ...(active.data?.privateCards || [])]
    for (const entry of cards) {
      const card = entry?.card || entry
      if (card?.id) visible.set(card.id, card)
    }
  }
  const s = new Float32Array(STATE)
  mark(s, 0, modes, state.mode)
  mark(s, 5, roles, actor.role)
  mark(s, 14, phases, state.turn.phase)
  mark(s, 21, windows, active?.kind)
  const ownHero = Number(actor.characterId.slice(5)) || 0
  s[27 + hash(actor.characterId, 20)] = 1
  s[47] = small(ownHero, 77)
  const numbers = [
    small(actor.hp, 8), small(actor.maxHp, 8), small(actor.maxHp - actor.hp, 6),
    small(hand.length, 12), small(actor.equipment.length, 5), small(actor.sideCards.length, 8),
    small(actor.judgment.length, 3), small(living.length, 10), small(state.players.length, 10),
    small(state.deck.length + state.discard.length, 120), small(state.deck.length, 100),
    small(state.turn.attacks, 5), small(state.turn.plays, 9), small(state.turn.number, 35),
    small(state.turn.discardCount, 8), Number(actor.id === state.turn.playerId),
    Number(actor.flipped), Number(actor.linked), Number(Boolean(actor.flags.ghost)),
    Number(Boolean(active)), small(active?.required, 4), Number(Boolean(active?.optional)),
    small(active?.effect?.amount, 5), Number(Boolean(state.turn.skipDraw)), Number(Boolean(state.turn.skipPlay)),
    small(Object.values(actor.markers).reduce((n, v) => n + (typeof v === 'number' ? Math.max(0, v) : 0), 0), 15),
    small(actor.extraSkills.length, 5), small(actor.disabledSkills.length, 5), small(actor.disabledSlots.length, 5),
  ]
  s.set(numbers, 48)
  const kindCounts = Object.create(null)
  for (const card of hand) kindCounts[card.kind] = (kindCounts[card.kind] || 0) + 1
  const handKinds = ['attack', 'fireAttack', 'thunderAttack', 'heal', 'dodge', 'counter', 'drawTwo', 'focus', 'duel', 'strip', 'steal', 'link']
  for (let i = 0; i < handKinds.length; i++) s[77 + i] = small(kindCounts[handKinds[i]], 4)
  const hostile = living.filter(p => matchRelation(state, actor, p) < 0)
  const friendly = living.filter(p => p !== actor && matchRelation(state, actor, p) > 0)
  const sum = (players, fun) => players.reduce((total, p) => total + fun(p), 0)
  s.set([
    small(hostile.length, 9), small(friendly.length, 9), small(sum(hostile, p => p.hp), 20),
    small(sum(friendly, p => p.hp), 20), small(sum(hostile, p => p.hand.length), 32),
    small(sum(friendly, p => p.hand.length), 32), small(sum(hostile, p => Number(p.linked)), 6),
    small(sum(friendly, p => Number(p.linked)), 6), Number(Boolean(active?.data?.onPass)),
    Number(Boolean(active?.data?.arrangeDeck)), Number(Boolean(actor.flags.focus)),
    small(actor.markers.Phys, 10), small(actor.markers.charge, 4), small(actor.markers.升迁, 8),
    small(actor.sideCards.filter(card => card.campusAgent).length, 5),
    small(actor.sideCards.filter(card => card.playableSide && !card.hidden).length, 5),
  ], 89)
  const turnPlayer = byId.get(state.turn.playerId)
  const target = byId.get(active?.targetId || active?.data?.targetId)
  const source = byId.get(active?.sourceId || active?.data?.sourceId)
  const incoming = active?.effect?.kind || active?.effect?.card?.kind
  const otherHands = living.filter(p => p !== actor)
  const ownSide = actor.sideCards.filter(card => !card.hidden)
  const ownUsed = Object.values(state.turn.skillPlays || {}).reduce((n, value) => n + value, 0)
  s.set([
    matchRelation(state, actor, turnPlayer), matchRelation(state, actor, target), matchRelation(state, actor, source),
    small(target?.hp, 8), small(source?.hp, 8), small(target?.hand.length, 12), small(source?.hand.length, 12),
    small(state.discard.length, 110), small(state.turn.round, 18), small(ownUsed, 10),
    small(state.turn.extraTurns?.length, 4), small(state.landlordBid, 3),
    small(ownSide.filter(c => c.hair).length, 7), small(ownSide.filter(c => c.dancer).length, 7),
    small(ownSide.filter(c => c.physicallyRemoved).length, 8), small(actor.markers.Token, 8),
    small(actor.equipment.find(c => c.slot === 'weapon')?.range, 4),
    Number(actor.equipment.some(c => c.kind === 'shield' || c.kind === 'vest')),
    small(otherHands.filter(p => p.hp <= 1 && !p.flags.ghost).length, 6),
    small(otherHands.filter(p => !p.hand.length).length, 6),
    small(active?.data?.cards?.length, 10), small(active?.data?.privateCards?.length, 12),
    Number(isAttack(incoming)), Number(incoming === 'raid' || incoming === 'volley'),
    Number(incoming === 'duel'), Number(incoming === 'strip' || incoming === 'steal'),
    Number(active?.effect?.selection === 'draft'), Number(active?.effect?.selection === 'takeCard'),
    Number(Boolean(active?.effect?.element)), Number(Boolean(active?.canceled)),
    Number(Boolean(state.turn.skipJudge)), Number(Boolean(state.turn.extraTurnId)),
    small(actor.flags.focus, 3), small(state.createdCardCount, 16),
    small(sum(otherHands, p => p.equipment.length), 16), small(sum(otherHands, p => p.judgment.length), 12),
    Number(Boolean(actor.flags.previousCard)), small(actor.disabledSkills.length + actor.extraSkills.length, 7),
    Number(Boolean(active?.data?.privateRole)),
  ], 105)
  return { state, actor, active, visible, byId, vector: s }
}

function familyOf(observation, action, kind) {
  if (action.type === 'pass' || action.type === 'end') return 0
  if (action.value === 'arrange') return 11
  if (action.type === 'discard') return 10
  if (observation.active?.kind === 'rescue') return 4
  if (observation.active && ['attack', 'dodge', 'counter'].includes(observation.active.kind)) return 5
  if (action.type === 'play') {
    if (isAttack(kind) || ['duel', 'raid', 'volley', 'fireProbe'].includes(kind)) return 1
    if (['heal', 'focus', 'groupHeal'].includes(kind)) return 4
    return cardDefinitions[kind]?.type === 'equipment' ? 3 : 2
  }
  if (action.targetIds?.length && action.cardIds?.length) return 6
  if (action.targetIds?.length) return 7
  if (action.cardId || action.cardIds?.length) return 8
  return 9
}

function optionFeatures(observation, action, rawPrior) {
  const { actor, state, active, visible, byId } = observation
  const x = new Float32Array(ACTION)
  const ids = action.cardIds || (action.cardId ? [action.cardId] : [])
  const materials = ids.map(id => visible.get(id)).filter(Boolean)
  const first = materials[0]
  const kind = action.as || first?.kind || (action.value && cardDefinitions[action.value] ? action.value : '')
  const targetIds = action.targetIds || []
  const targets = targetIds.map(id => byId.get(id)).filter(Boolean)
  const fallbackTarget = byId.get(active?.targetId || active?.data?.targetId)
  const firstTarget = targets[0] || fallbackTarget
  const family = familyOf(observation, action, kind)
  mark(x, 0, types, action.type)
  mark(x, 6, suits, first?.suit)
  if (kind) x[10 + hash(kind, 16)] = 1
  if (action.skillId) x[26 + hash(action.skillId, 20)] = 1
  if (typeof action.value === 'string') x[46 + hash(action.value.split(':')[0], 10)] = 1
  const aggregates = targets.length ? targets : firstTarget ? [firstTarget] : []
  const total = (values, fn) => values.reduce((acc, value) => acc + fn(value), 0)
  const payload = [
    small(rankValue(first || {}), 13), small(ids.length, 6), small(targetIds.length, 5),
    Number(isAttack(kind)), Number(Boolean(action.as)), Number(Boolean(action.virtualProvider)),
    Number(materials.some(card => card.kind === 'heal')), Number(materials.some(card => card.kind === 'dodge')),
    Number(materials.some(card => card.kind === 'counter')), Number(Boolean(first && isRed(first))),
    small(first?.range, 4), small(firstTarget?.hp, 8), small(firstTarget?.maxHp, 8),
    small(firstTarget?.hand.length, 12), small(firstTarget?.equipment.length, 5), small(firstTarget?.judgment.length, 4),
    Number(Boolean(firstTarget?.linked)), Number(Boolean(firstTarget?.flipped)), Number(Boolean(firstTarget?.markers.shield)),
    matchRelation(state, actor, firstTarget), small(total(aggregates, t => Number(matchRelation(state, actor, t) < 0)), 6),
    small(total(aggregates, t => Number(matchRelation(state, actor, t) > 0)), 6),
    small(total(aggregates, t => Number(t.hp <= 2)), 5),
    Number(firstTarget?.id === state.firstPlayerId), Number(Boolean(firstTarget?.flags.ghost)),
    small(action.topIds?.length, 5), small(action.bottomIds?.length, 5), Number(Boolean(action.equipment)),
    Number(Boolean(action.skillId)), Number(Boolean(action.value)), small(total(materials, c => rankValue(c)), 30),
    Number(materials.some(card => card.slot === 'armor')), Number(materials.some(card => card.slot === 'weapon')),
    Number(Boolean(firstTarget?.characterId === actor.characterId)),
    Number(Boolean(firstTarget && active?.sourceId === firstTarget.id)), Number(Boolean(active?.canceled)),
    Number(firstTarget?.id === actor.id), Number(Boolean(active?.data?.privateCards?.length)),
    Number(Boolean(active?.effect?.ignoreArmor)), Number(action.value === 'roleModel'),
  ]
  x.set(payload, 56)
  const top = action.topIds?.map(id => visible.get(id)) || []
  const bottom = action.bottomIds?.map(id => visible.get(id)) || []
  const uses = actor.id === state.turn.playerId ? state.turn.skillPlays?.[action.skillId] : 0
  const weapon = actor.equipment.find(card => card.slot === 'weapon')
  const second = materials[1]
  const incoming = active?.effect?.card
  const last = actor.flags.previousCard
  const makeup = [
    small(rankValue(second || {}), 13), Number(Boolean(second && isRed(second))),
    Number(materials.some(c => isAttack(c.kind))), Number(materials.some(c => c.kind === 'focus')),
    Number(materials.some(c => c.campusAgent)), Number(materials.some(c => c.physicallyRemoved)),
    Number(materials.some(c => c.id.startsWith('printed-') || c.kind === 'contraband')),
    Number(Boolean(first && actor.sideCards.includes(first))), Number(Boolean(first && actor.hand.includes(first))),
    Number(Boolean(first && actor.equipment.includes(first))), Number(Boolean(first && last?.suit === first.suit)),
    Number(Boolean(first && last?.rank === first.rank)), Number(Boolean(first && incoming?.suit === first.suit)),
    small(uses, 5), Number(Boolean(action.skillId && actor.extraSkills.includes(action.skillId))),
    Number(Boolean(action.as && ['dodge', 'heal', 'counter'].includes(action.as))),
    Number(top[0]?.suit === 'heart'), Number(top[0]?.suit === 'club'), Number(top[0]?.suit === 'spade'),
    Number(top[0]?.suit === 'diamond'), small(rankValue(top[0] || {}), 13), small(rankValue(top[1] || {}), 13),
    Number(top[0]?.kind === 'heal'), Number(top[0]?.kind === 'dodge'), Number(isAttack(top[0]?.kind)),
    Number(top[0]?.kind === 'drawTwo'), Number(top[1]?.kind === 'heal'), Number(top[1]?.suit === 'heart'),
    small(rankValue(bottom.at(-1) || {}), 13), Number(bottom.at(-1)?.kind === 'heal'),
    Number(Boolean(firstTarget?.equipment.some(c => c.slot === 'armor'))),
    Number(Boolean(firstTarget?.equipment.some(c => c.kind === 'vest'))),
    Number(Boolean(firstTarget && weapon?.kind === 'teacherStudentSword' &&
      characters[actor.characterId]?.nation !== characters[firstTarget.characterId]?.nation)),
    small(total(aggregates, t => Number(!t.hand.length)), 6),
    Number(action.value === 'hand'), Number(action.value === 'judge' || action.value === 'replace'),
    Number(action.value === 'repeat'), Number(action.value === 'remove' || action.value === 'recover'),
    Number(action.value === 'draw' || action.value === 'drawTwo'), Number(action.value === 'heal'),
  ]
  x.set(makeup, 96)
  return { features: x, prior: clamp((rawPrior || 0) / 6, -4, 4), family }
}

module.exports = { VERSION, K, STATE, ACTION, FAMILIES, schemas, modes, roles, windows, prepareFeatures, optionFeatures }

