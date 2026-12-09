
const { cardDefinitions, isAttack, isRed, rankValue } = require('./cards')
const { api } = require('./state')

const profiles = {
  easy: { level: 0, tactics: 0, reserve: 0.18, secondOrder: 0 },
  normal: { level: 1, tactics: 0.4, reserve: 0.30, secondOrder: 0.1 },
  hard: { level: 2, tactics: 0.8, reserve: 0.38, secondOrder: 0.45 },
  expert: { level: 3, tactics: 1, reserve: 0.46, secondOrder: 0.85 },
}

function selectedTarget(c, action) {
  const data = c.state.pending?.data || {}
  return c.player(action.targetIds?.[0] || data.targetId || c.state.pending?.targetId)
}

// Skill-specific priorities use legal options, visible zones, and the acting seat's private prompts.
function auditedSkill(c, action) {
  const { actor, state } = c
  const data = state.pending?.data || {}
  const target = selectedTarget(c, action)
  const relation = c.relation(target)
  const card = c.cards.get(action.cardIds?.[0])
  const visible = data.cards?.find(card => card.id === action.cardIds?.[0])
  const value = c.value(card)
  const v = action.value
  switch (action.skillId) {
    case 'hero_011:战争践踏':
      return c.play('raid', action, card) - (action.cardIds || []).reduce((sum, id) => sum + c.value(c.cards.get(id)) * 0.5, 0)
    case 'hero_018:榜样的力量':
      if (v?.startsWith('learn:')) return /英姿|勤学|咆哮|严肃|邻|双面|章法|卓越|摔跤/.test(v) ? 9 : /锁定|生发|理财|舰|Vibe/.test(v) ? 5 : 2
      return actor.flags.roleModelFigure ? -1 : 8
    case 'hero_018:统筹':
      if (data.sourceId) {
        const owner = c.player(data.commanderId)
        return Math.max(0, -c.relation(owner)) * 3 + c.damage(target) - value * 0.5
      }
      if (state.players.length >= 7 && (state.turn.skillPlays?.[action.skillId] || 0) >= state.players.length) return -3
      if (!target?.hand.length) return c.damage(c.player(action.targetIds?.[1])) - 4 - relation
      return 1 - relation * 3 + c.damage(c.player(action.targetIds?.[1])) * 0.45
    case 'hero_020:秋成':
      return v === 'shareCard' ? 9 - value : null
    case 'hero_028:头发护理系列': {
      if (!v?.includes(':')) return actor.flipped ? 9 : actor.markers.hair ? -5 : 0.5
      const effect = state.effects.find(item => item.type === 'cardPlay' && item.useId === data.useId)
      if (!effect) return -2
      const source = c.player(effect.sourceId)
      const targets = effect.targets.map(id => c.player(id)).filter(Boolean)
      if (v === 'suit:heart' && source?.characterId === 'hero_002' && c.relation(source) >= .75) return 3
      if (v.startsWith('suit:') && targets.some(peer => (peer.extraSkills.includes('hero_015:警觉') || peer.characterId === 'hero_015') && c.relation(peer) >= .75)) {
        const next = v.slice(5)
        return Number(isRed({ suit: next }) === isRed(effect.card)) ? -2 : 1.2
      }
      return -2
    }
    case 'hero_031:贴心':
      return v === 'discard' ? 12 - value : null
    case 'hero_032:对骂': {
      if (v === 'chooseOwn' || v === 'chooseOther') return 4 + rankValue(card) * 1.25 - value * 0.55
      if (v === 'take' || v === 'hand') return 3 - relation * (1 + c.value(visible) * 0.45)
      const rank = Math.max(0, ...actor.hand.map(rankValue))
      const targets = action.targetIds || []
      if (!rank || !targets.length) return -4
      return targets.reduce((sum, id, i) => {
        const peer = c.player(id)
        return sum + c.damage(peer) * (rank / 13) ** Math.min(peer.hand.length + i, 6)
      }, 0) - targets.length * 1.25 - (actor.markers.charge <= targets.length && actor.hand.length > targets.length ? 3 : 0)
    }
    case 'hero_033:老大': {
      const refused = actor.flags.botObservedRecruitRefusals
      return !data.step && refused?.turn === state.turn.number && refused.ids.includes(target?.id) ? -5 : null
    }
    case 'hero_039:白眼':
      if (state.pending?.data?.onPass) return 3 + c.damage(target) * 0.45 - value * 0.45
      return target ? -relation * (target.hand.length === 0 ? 6 : 3) : -2
    case 'hero_040:捡垃圾':
      return v === 'take' ? 1 + c.value(visible) : 2 + c.value(visible) * 0.2
    case 'hero_045:分贝':
      if (data.step === 'give') return 10 - value
      if (data.step === 'compare') return card ? 3 + rankValue(card) * 0.85 - value * 0.5 : -1
      return null
    case 'hero_054:引诱':
      return v === 'discard' ? 10 - value : null
    case 'hero_058:僵尸': {
      if (v === 'pay') return 18 - value + Number(card?.suit === data.suit && card.dancer) * 8
      if (v === 'repeat') {
        const effect = state.effects.find(effect => effect.zombieTicket === data.ticket)
        return effect?.pending ? 8 : effect ? c.play(effect.kind, { targetIds: effect.targets }, effect.card) * 0.9 : -1
      }
      return v === 'dancer' ? actor.sideCards.filter(card => card.dancer).length < 2 ? 5 : 1 : 4
    }
    case 'hero_059:出题':
      return 8 - value * 0.08
    case 'hero_061:杰青':
      if (v === 'redPick') return 4 - relation * (visible?.type === 'delayed' ? -4 : 4 + c.value(visible) * 0.2)
      if (v === 'redHand') return 4 - relation * 3
      if (card && isRed(card) && target) return -relation * (target.equipment.length ? 6 : target.hand.length ? 4 : 0) - value * 0.3
      return card && !target && actor.hand.length === 3 ? 2 - value * .35 : null
    case 'hero_062:干扰':
      if (v === 'give') return relation > 0 && target.hp <= 2 && card?.kind === 'heal' && (c.counts.heal > 1 || actor.hp > 2) ? 6 - value * 0.4 : -2
      return 2 - c.relation(c.player(data.fromId)) * 4 + (visible?.type === 'delayed' ? -2 : c.value(visible) * 0.25)
    case 'hero_065:礼贤':
      if (v === 'recover') return 3 + c.value(visible)
      if (relation < 0.6) return -5
      return 4 + (target?.hand.length || 0) * 0.8 - actor.hand.length * 0.8 - value * 0.25
    case 'hero_066:校长':
      if (v === 'extra') return 9
      if (v === 'equip') return c.play(card?.kind, action, card)
      if (v === 'donate') return c.relation(c.player(data.ownerId)) * 6 - value - 1
      return null
    case 'hero_071:铁腕治校':
      return action.virtualProvider ? c.damage(target) + 4 : null
    case 'hero_076:美食':
      if (data.step === 'trade') {
        const effect = api.pendingDamage(state, data.damageId)
        return (effect?.amount || 1) > 1 ? 8 + Number(actor.hp <= (effect?.amount || 0)) * 8 - value * 0.55 : -3
      }
      return null
    default: return null
  }
}

function tacticalDelta(c, action, kind) {
  const target = selectedTarget(c, action)
  if (action.type !== 'play' || !target) return 0
  const relation = c.relation(target)
  const focus = c.actor.flags.focus || 0
  if (action.value === 'roleModel') {
    const model = target.flags.roleModelFigure
    const vulnerable = target.hp <= 1 && !target.hand.length
    return vulnerable ? -12 : model?.skillId && relation < 0 ? .8 + Number(Boolean(target.hand.length)) * 1.7 : -12
  }
  if (isAttack(kind)) {
    const lethal = target.hp <= 1 + focus
    const gap = Number(target.hand.length === 0) - Number(target.hand.length >= 4)
    const result = c.profile.tactics * -relation * (gap + Number(lethal) * (1 + focus * 0.75))
    return result - c.profile.secondOrder * Number(target.markers.shield > 0 && target.hand.length > 0)
  }
  if (kind === 'strip' || kind === 'steal') {
    const payoff = relation < 0 && c.offense && target.hand.length === 1 ? 2.1 : 0
    return c.profile.tactics * payoff
  }
  return 0
}

module.exports = { profiles, auditedSkill, tacticalDelta }

