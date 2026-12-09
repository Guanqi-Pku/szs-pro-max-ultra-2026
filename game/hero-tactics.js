const { api } = require('./state')
const { buildDeck, isAttack, rankValue, rulesCardName } = require('./cards')

const effects = ['larger', 'equal', 'smaller']
const deckLengths = new Map()

function insectOutcomes(c) {
  const { actor, state } = c
  const key = state.packs.join(',')
  if (!deckLengths.has(key)) deckLengths.set(key, buildDeck(state.packs).map(card => [card.id, rulesCardName(card).length]))
  const publiclyLocated = new Set([...actor.hand, ...state.players.flatMap(p =>
    [...p.equipment, ...p.judgment, ...p.sideCards.filter(card => !card.hidden && (p === actor || card.public || card.physicallyRemoved))]),
  state.discard.at(-1), state.pending?.data?.previous].filter(Boolean).map(card => card.id))
  const counts = Array(9).fill(0)
  for (const [id, length] of deckLengths.get(key)) {
    if (!publiclyLocated.has(id)) counts[Math.min(length, counts.length - 1)]++
  }
  const count = counts.reduce((a, b) => a + b, 0)
  const weights = counts.map(n => n / Math.max(1, count))
  function scores(previous, continuation, initial) {
    const values = [0, 0, 0]
    weights.forEach((weight, length) => {
      const index = length > previous ? 0 : length === previous ? 1 : 2
      values[index] += weight * (initial + continuation[length])
    })
    return values
  }
  let remaining = counts.map(() => 0)
  for (let depth = 0; depth < 5; depth++) remaining = remaining.map((_, length) => Math.max(...scores(length, remaining, 1)))
  const normalDraw = state.turn.remainingDraw ?? 2
  const opening = weights.reduce((sum, probability, length) => sum +
    probability * Math.max(...scores(length, remaining, 2)), 0)
  const previous = state.pending?.data?.previous
  return { opening, normalDraw, guesses: previous ? scores(rulesCardName(previous).length, remaining, 1) : [] }
}

const tactics = {
  'hero_025'(c, a, score, h) {
    if (h.skill === '生发' && a.value === 'grow' && h.target) {
      const gain = h.target.maxHp - h.target.hand.length
      return h.relation > .6 ? gain * 2.2 - (c.actor.hp <= 2 ? 9 : c.actor === h.target ? 4 : 5) : -9
    }
    if (h.skill === '护发' && h.card && h.target) {
      const incoming = api.pendingDamage(c.state, h.data.damageId)
      const lethal = h.target.hp <= (incoming?.amount || 1)
      return score + (h.relation >= .75 && lethal ? 4 : 0) -
        (c.actor.hp <= 2 && ['heal', 'dodge'].includes(h.card.kind) && !lethal ? 5 : 0)
    }
  },
  'hero_026'(c, a, score, h) {
    if (h.skill === '书记') return score - c.counts.heal * 4 - Number(c.actor.hp <= 2 && c.counts.dodge) * 2
    if (h.skill !== '理财' || !a.value?.startsWith('fund')) return
    const owner = c.player(h.data.fundOwnerId)
    if (owner !== c.actor) return
    const count = Number(a.value.split(':')[1])
    const pile = owner.sideCards.filter(card => card.funds)
    const threshold = pile.find(card => card.public)
    if (!threshold || !(count > 0)) return
    const issued = pile.length + count
    return issued >= rankValue(threshold) ? 3 + issued * .7 - count * 1.6 : -2
  },
  'hero_028'(c, a, score, h) {
    if (h.skill === '头发护理系列' && !a.value?.includes(':')) return c.actor.flipped ? 12 : -7
    if (h.skill !== '精工') return
    if (a.value === 'assist') return 15
    if (a.value === 'attack' || a.value === 'strip') return score + (h.target?.hp === 1 ? 4 : .75)
    if (a.targetIds?.length && h.target && !h.data.step) {
      return 2 + Math.max(0, -h.relation) * (1.5 + h.target.hand.length * .3) + Math.min(4, c.actor.hand.length) * .2
    }
  },
  'hero_029'(c, a, score, h) {
    if (h.skill !== '秃威' || h.data.step || !h.target) return
    const { actor } = c
    if (actor.hp <= 2 || h.relation >= -.65) return -12
    const trade = 1 + h.target.hand.length * .65 + (h.target === c.player(c.state.firstPlayerId) ? .75 : 0)
      + (actor.flipped ? 4 : -3) - (actor.hp === 3 ? 3.5 : 1.8)
    return trade
  },
  'hero_030'(c, a, score, h) {
    if (h.skill !== '虫飞') return
    const options = c.insectOutcomes ||= insectOutcomes(c)
    if (a.value === 'start') return (options.opening - options.normalDraw - .2) * 5
    const index = effects.indexOf(a.value)
    if (index >= 0) return 1 + 8 * options.guesses[index]
  },
  'hero_031'(c, a, score, h) {
    if (h.skill !== '贴心' || !h.target || !['friend', 'self'].includes(a.value)) return
    const own = c.actor.hand.length
    const other = h.target.hand.length
    const enemyPressure = Math.max(0, -h.relation)
    const futureEnd = opening => Math.min(h.target.hp + 1, Math.max(0, opening + 2 - Math.min(4, opening + 1)))
    if (a.value === 'friend') return (futureEnd(own) - own) * 2 + h.relation * (own - other) * (2 + enemyPressure)
    return (other - own) * 2.2 + h.relation * (other - futureEnd(other)) * 1.25
  },
  'hero_033'(c, a, score, h) {
    if (h.skill === '消息') return score - (c.actor.maxHp <= 3 ? 2.4 : .75)
    if (h.skill !== '老大' || h.data.step || !h.target) return
    if (c.actor.hand.length < 3 && c.actor.hp <= 2) return score - 6
    return score + 2 * h.relation - Number(h.target.hand.length < 2) * 1.5
  },
  'hero_045'(c, a, score, h) {
    if (h.skill === '分贝' && !h.data.step && h.card && h.target) {
      const chance = ((rankValue(h.card) - 1) / 13) ** Math.min(6, h.target.hand.length)
      const gain = h.target.hand.length + h.target.equipment.length * 1.2 - h.target.hp - 1.5
      const loss = (1 - chance) * (c.actor.flipped ? 2 : 6)
      return -h.relation * (gain * 2 + h.target.equipment.length) - loss - c.value(h.card) * .3 -
        Math.max(0, h.target.hp - c.actor.hand.length + 1) * 1.5
    }
    if (h.skill === '巡查' && h.data.step === 'discard' && h.card) {
      const suits = new Set(c.actor.hand.map(card => card.suit).filter(Boolean))
      return score + (suits.size >= 3 && c.actor.hand.length >= 4 ? 1.5 : -1.25)
    }
  },
  'hero_058'(c, a, score, h) {
    const dancers = c.actor.sideCards.filter(card => card.dancer)
    if (h.skill === '舞王' && !h.card) return 6 + (Math.min(4, c.living.length) - dancers.length) * 2
    if (h.skill === '僵尸' && a.value === 'pay' && h.card?.dancer) {
      const same = h.card.suit === h.data.suit
      const duplicate = dancers.some(card => card !== h.card && card.suit === h.card.suit)
      return score + (same ? 1.5 : 2.75) - (duplicate ? 0 : c.actor.hp <= 2 ? 2.7 : .75)
    }
    if (h.skill === '僵尸' && a.value === 'hand') return score + Number(c.actor.hand.length <= 1) * 4
    if (a.type !== 'play' || !h.card) return
    const kind = a.as || h.card.kind
    if (dancers.some(card => card.suit === h.card.suit)) return score + 2.4
    if (kind !== 'heal' && kind !== 'drawTwo' && kind !== 'skipPlay' && c.actor.hand.length <= 3 && dancers.length <= 1) return score - 3
  },
  'hero_064'(c, a, score, h) {
    if (a.type !== 'play' || !h.card) return
    const hair = c.actor.sideCards.find(card => card.hair && card.public && !card.hidden)
    if (!hair) return
    const kind = a.as || h.card.kind
    const lastHand = c.actor.hand.length === 1
    const removesPile = c.actor.sideCards.filter(card => card.hair).length === 1
    const useful = (isAttack(kind) || ['strip', 'steal', 'skipPlay', 'duel'].includes(kind)) && h.target && h.relation < -.55
    const safe = lastHand && !useful && !['heal', 'drawTwo'].includes(kind) ? -4 : 0
    return score + safe + (hair.suit === h.card.suit ? 2.6 : 0)
      + (hair.suit === 'club' && useful ? 2 : 0) - (removesPile && c.actor.hand.length >= 3 && hair.suit !== h.card.suit ? 4 : 0)
  },
  'hero_065'(c, a, score, h) {
    if (h.skill !== '礼贤' || a.value === 'recover' || !h.target || !h.card) return
    if (h.relation < .75) return -12
    const playable = c.actor.hand.filter(card => card !== h.card &&
      (isAttack(card.kind) || ['heal', 'drawTwo', 'steal', 'strip', 'skipPlay'].includes(card.kind))).length
    return score + (h.target.markers.lord || h.target.id === c.state.firstPlayerId && c.state.mode === 'identity' ? 2 : 0)
      - Math.min(10, playable * 2.8) + (c.actor.hand.length <= 2 ? 3 : 0)
  },
  'hero_069'(c, a, score, h) {
    if (h.skill === '宴请' && !h.data.step && h.card) {
      const threats = c.living.filter(p => p !== c.actor && c.relation(p) < -.65 && p.hand.length)
      return score - (c.actor.hp <= 2 ? 1.5 + threats.length : .25 * threats.length)
        + Number(c.actor.judgment.includes(h.card) && h.card.kind !== 'lightning') * 7
    }
    if (h.skill === '赋卡') return score - Number(!c.actor.flipped && c.actor.hp <= 2 && c.actor.hand.length <= 1) * 3
  },
  'hero_072'(c, a, score, h) {
    if (h.skill !== '贪赃') return
    if (h.data.step !== 'pay' && h.target) return -h.relation * (h.target.hp <= 2 ? 8 : 5) - h.target.hand.length * .2
    if (h.data.step === 'pay' && a.value === 'discard' && h.card?.kind === 'contraband') return score + 3
  },
  'hero_073'(c, a, score, h) {
    const previous = c.actor.flags.lastPhysOption
    if (h.skill === 'Phys' && previous && previous !== a.value) {
      return score + (c.actor.hand.length < 3 ? 3.4 : 1.1) +
        (a.value === 'link' && h.target && h.relation < -.75 ? .6 : 0)
    }
    if (h.skill === 'Bio' && h.data.outgoing && c.actor.hand.length >= 2 && c.actor.hp <= 2) {
      return score - 1.5 * c.actor.hand.filter(card => ['heal', 'dodge'].includes(card.kind)).length
    }
  },
  'hero_074'(c, a, score, h) {
    if (h.skill === '文数') {
      const progress = c.actor.flags.literacyCount || 0
      const upgrade = (c.actor.flags.literacyUpgrades || []).includes(a.as)
      const reserve = h.card && h.card.kind !== a.as && (h.card.kind === 'heal' || h.card.kind === 'dodge' && c.counts.dodge === 1)
      return score + (progress === 3 ? 4.4 : 1.65) + Number(upgrade) * 1.1 -
        (reserve && a.type === 'play' && a.as !== 'heal' ? 2.75 : 0)
    }
    if (h.skill === '杨明轩小盆友' && ['prevent', 'upgrade'].includes(h.data.step)) {
      const priorities = { attack: c.living.length > 2 ? 4 : 1, heal: c.actor.hp < c.actor.maxHp ? 6 : 3, dodge: 7, focus: 2 }
      return h.data.step === 'prevent' ? 10 - (priorities[a.value] || 1) : priorities[a.value] || 1
    }
  },
}

function physicsCycle(c, action, score, h) {
  if (h.skill !== 'Phys') return tactics.hero_073(c, action, score, h)
  const { actor, state } = c
  const marks = actor.markers.Phys || 0
  const previous = actor.flags.lastPhysOption
  const alternates = previous && previous !== action.value
  if (action.value === 'extract' && h.card) {
    if (actor.judgment.includes(h.card)) return ({ skipPlay: 11, skipDraw: 9, lightning: 7 })[h.card.effectiveKind || h.card.kind] || 3
    if (!actor.hand.includes(h.card) || ['heal', 'dodge', 'counter'].includes(h.card.kind) ||
        actor.hand.length <= Math.min(4, actor.hp)) return -6
    const spare = Math.max(0, actor.hand.length - actor.hp)
    return (marks >= 3 ? 2 : 0) + (alternates ? 2.5 : 0) + Math.min(3, spare) - c.value(h.card) * .6
  }
  if (action.value === 'return' && h.target) {
    const card = h.target.sideCards.find(card => card.id === action.cardIds[0] && card.physicallyRemoved)
    if (!card) return -8
    const order = api.inOrder(state, actor.id)
    const recipient = c.player(state.turn.extraTurnId) || order.find(p => !p.flipped) || order[0]
    const give = c.relation(recipient) * (c.value(card) - 4.5) * .85
    return give + (alternates ? 3.7 : -1) + (h.target === actor ? 0 : 2 * Math.max(0, -h.relation))
  }
  if (action.value === 'link' && h.target?.linked && !alternates) return -8
  return score + (alternates && actor.hand.length < 4 ? 1.3 : 0)
}

function heroAdjustment(id, profile, state) {
  const blend = typeof profile === 'number' ? profile : profile?.blend
  const scoring = profile?.recipe === 'phys-cycle' && id === 'hero_073' ? physicsCycle : tactics[id]
  if (!scoring || !Number.isFinite(blend) || blend <= 0 || blend > 1) return
  if (profile?.seats && state?.players.length !== profile.seats) return
  if (Array.isArray(profile?.requiresCharacters) &&
      profile.requiresCharacters.some(character => !state?.players.some(player => player.characterId === character))) return
  return (context, action, original) => {
    const { actor, state } = context
    const data = state.pending?.data || {}
    const target = context.player(action.targetIds?.[0] || state.pending?.targetId || data.targetId)
    const card = context.cards.get(action.cardId || action.cardIds?.[0])
    const isOwnSkill = action.skillId?.startsWith(actor.characterId + ':')
    const skill = isOwnSkill ? action.skillId.slice(actor.characterId.length + 1) : ''
    const revised = scoring(context, action, original, { data, target, card, skill, relation: context.relation(target) })
    return Number.isFinite(revised) ? original + (revised - original) * blend : original
  }
}

module.exports = { heroAdjustment, tunedHeroes: Object.keys(tactics) }
