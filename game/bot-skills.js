const { isAttack, isRed, rankValue } = require('./cards')
const { api } = require('./state')
const { judgmentScore, hairScore, physicsScore, bioScore, studioScore, insectScore } = require('./bot-skill-adjustments')

function protectHair(c, action, target, price, priceFactor, data) {
  if (action.value === 'draw') return 5
  if (action.value === 'reset') {
    const protectsAgain = c.state.effects.some(effect => {
      if (effect.type !== 'damage' || effect.healthLoss || effect.targetId === c.actor.id) return false
      const next = c.player(effect.targetId)
      return next && next.hand.length <= 1 && next.hp <= effect.amount && c.relation(next) > 0
    })
    return protectsAgain ? 6 : 2
  }
  if (!target || c.relation(target) <= 0) return -4
  const incoming = api.pendingDamage(c.state, data.damageId)
  const harm = Math.max(0, (incoming?.amount ?? 1) - Number(Boolean(target.markers.shield)))
  if (!harm) return -2
  const payment = new Set([...(data.selected || []), ...(action.cardIds || [])])
  const remaining = (data.cost || 1) - payment.size
  let totalPrice = price + (data.selected || []).reduce((sum, id) => sum + c.value(c.cards.get(id)) * priceFactor, 0)
  if (remaining > 0) {
    const available = [...c.actor.hand, ...c.actor.equipment]
      .filter(card => !payment.has(card.id)).map(c.value).sort((a, b) => a - b)
    totalPrice += available.slice(0, remaining).reduce((sum, value) => sum + value * priceFactor, 0)
  }
  return c.relation(target) * (4 * harm + (target.hp <= harm ? 7 : 0)) - totalPrice
}

function kickScore(c, action, target, price) {
  const { actor, counts } = c
  const kind = action.value
  if (kind) {
    if (kind === 'heal' && actor.hp >= actor.maxHp - 1) return -5
    const lastMaxHpPenalty = actor.maxHp <= 2 ? 5 : 0
    const physicalCopy = isAttack(kind) ? c.attackCount : counts[kind]
    const maxHpCost = 6 + Number(actor.hp === actor.maxHp) * 2 + lastMaxHpPenalty
    const lethalAttack = isAttack(kind) && target?.hp === 1 && !target.hand.length && c.relation(target) < 0
    return c.play(kind, action, null) - maxHpCost - Number(Boolean(physicalCopy)) * 5 +
      Number(Boolean(lethalAttack)) * 3
  }
  if (actor.hp < actor.maxHp) return (actor.hp <= 2 ? 10 : 7) - price
  const spare = actor.hand.length - api.handLimit(c.state, actor)
  return spare >= action.cardIds.length ? 3.5 - price : -2
}

function godSightScore(c, target, price, data) {
  if (!target) return -4
  const relation = c.relation(target)
  if (data.step === 'gift') return 10 - price
  if (data.step === 'take') {
    // The engine selects from all occupied zones, so removing an ally’s delay is a risk.
    return -relation * (target.hand.length * 3 + target.equipment.length * 5 - target.judgment.length * 5) /
      Math.max(1, api.ownedCount(target))
  }
  const cheapest = Math.min(...c.actor.hand.map(c.value))
  return relation > 0 ? relation * (target.hand.length <= 1 ? 7 : 4) - cheapest * 0.6 : -1
}

// Score the actual decision offered by the engine. Borrowed skills use the original ID.
// No target hand cards, unrevealed roles or future deck order are needed.
function skillScore(c, action) {
  const { state, actor } = c
  const data = state.pending?.data || {}
  const ids = action.targetIds || []
  const target = c.player(ids[0] || data.targetId || state.pending?.targetId)
  if (!target && (ids.length || data.targetId || state.pending?.targetId)) return -5
  const second = c.player(ids[1])
  const rel = c.relation(target)
  const v = action.value
  const card = c.cards.get(action.cardIds?.[0])
  const cost = (action.cardIds || []).reduce((n, id) => n + c.value(c.cards.get(id)), 0)
  const priceFactor = c.level === 0 ? 0.20 : c.level === 3 ? 0.44 : 0.32
  const price = cost * priceFactor
  const rank = card ? rankValue(card) : 0
  const excess = actor.hand.length - actor.hp
  const hit = () => c.damage(target)
  const aid = () => rel * (5 + Math.max(0, 3 - (target?.hp || 0)))
  switch (action.skillId) {
    case 'hero_003:贴贴':
      return hit() + (ids[0] === actor.flags.bond ? -2 : 0)
    case 'hero_004:纠缠':
      return hit() - Math.max(0, actor.hand.length - 2) * 0.6
    case 'hero_004:原谅': case 'hero_017:反咬': case 'hero_018:榜样的力量':
    case 'hero_034:住院': case 'hero_036:金牌': case 'hero_042:胜利':
    case 'hero_047:愤怒': case 'hero_058:舞王': case 'hero_057:连营':
    case 'hero_059:出题': case 'hero_065:书记':
      return 7
    case 'hero_005:鸡汤':
      return c.living.reduce((n, p) => n + (p === actor ? 0 : c.damage(p) * 0.5 +
        (p.hp < p.maxHp ? c.relation(p) * 1.8 : 0)), 0)
    case 'hero_005:收大小本':
      return ids.reduce((n, id) => n + 2 - 4 * c.relation(c.player(id)), 0)
    case 'hero_006:留作业': case 'hero_007:估分': case 'hero_012:晦气':
    case 'hero_039:狂暴': case 'hero_042:愤怒':
    case 'hero_067:优秀': case 'hero_070:造秃': case 'hero_075:神取':
      return hit()
    case 'hero_006:巧克力':
      return data.distribution ? aid() - price : 9
    case 'hero_008:绝顶': case 'hero_029:智顶': {
      const seen = data.cards?.find(item => item.id === action.cardIds?.[0])
      const delay = actor.judgment.at(-1)
      if (delay && state.turn.playerId === actor.id && state.turn.phase === 'start' && seen) {
        const kind = delay.effectiveKind || delay.kind
        if (kind === 'skipPlay') return seen.suit === 'heart' ? 15 : 1
        if (kind === 'skipDraw') return seen.suit === 'club' ? 13 : 1
        if (kind === 'lightning' && seen.suit === 'spade' && rankValue(seen) >= 2 && rankValue(seen) <= 9) return -8
      }
      return c.value(seen)
    }
    case 'hero_008:背书':
      if (v === 'show') return 9 - cost * 0.6
      if (v === 'match') return 8 - rel * 3
      return -rel * 3 + c.damage(second) * Math.pow(0.75, second?.hand.length || 0)
    case 'hero_009:共舞': return 5
    case 'hero_009:摸鱼': return actor.hp === 1 && state.turn.skipPlay && !actor.markers.shield ? 1 : -1
    case 'hero_010:降雷': return actor.flags.lightningGuess ? -1 : 1
    case 'hero_010:伏雷': {
      const incoming = api.pendingDamage(state, data.damageId)
      const victim = c.player(incoming?.targetId)
      return c.damage(victim) * (v === 'increase' ? 1 : -1.5) - price
    }
    case 'hero_011:战争践踏': return c.play('raid', action, card) - price
    case 'hero_011:粉碎': {
      const effect = state.effects.find(e => e.interruptId === data.interruptId)
      if (!effect) return -1
      if (effect.type === 'finishResponse') return -5 * c.relation(c.player(effect.pending.playerId))
      return -c.damage(c.player(effect.targetId))
    }
    case 'hero_012:贵妃': return actor.hp > 1 && target?.hp === 1 && rel < -0.5 ? hit() - price - 3 : -2
    case 'hero_013:孝道': return v === 'damage' ? hit() : target?.hand.length ? 1 - 3 * rel : -1
    case 'hero_014:抄词': return v === 'two' ? 2 + rel * 2 : 2
    case 'hero_014:假压': return -price // Changing attribution alone rarely justifies spending a card.
    case 'hero_015:警觉': return v ? 2 : 2 + (c.value(actor.sideCards.find(item => item.guard)) - cost) * 0.5
    case 'hero_016:逻辑': return 4.5 * action.cardIds.length + (action.cardIds.length === actor.hand.length ? 4 : 0) - cost
    case 'hero_018:统筹': return second ? -rel * 2 + c.damage(second) * 0.8 : hit() - price + 1
    case 'hero_018:放弃（限定技）': return actor.maxHp - actor.hp >= 2 && actor.hp <= 2 ? 11 - actor.hand.length - actor.equipment.length : -1
    case 'hero_019:自律':
      if (v === 'store') return 5
      if (v === 'move') {
        const chosen = data.cards?.find(item => item.id === action.cardIds[0])
        const from = c.living.find(p => [...p.equipment, ...p.judgment].some(card => card.id === chosen?.id))
        return (rel - c.relation(from)) * (chosen?.type === 'equipment' ? 4 : -6)
      }
      return Math.max(0, excess) * 1.6 + 1 - action.cardIds.length * 2 - price
    case 'hero_019:纵欲': {
      if (v === 'health' || v === 'maxHealth') {
        return v === 'maxHealth' ? actor.hp <= data.amount ? 15 : 4 : actor.hp > data.amount ? 8 : -4
      }
      const assigned = data.assigned?.filter(item => item.targetId === target?.id).length || 0
      const marginal = c.damage(target, assigned + 1, 'fire') - (assigned ? c.damage(target, assigned, 'fire') : 0)
      return 20 + marginal - (assigned >= 2 ? 10 : 0)
    }
    case 'hero_020:秋成': return actor.hand.length <= 1 ? 9 + rel : 5 * rel
    case 'hero_020:复读': return 5 - c.value(data.cards?.find(item => item.id === action.cardIds?.[0])) * 0.3
    case 'hero_021:渐秃': {
      if (v.startsWith('study-')) return actor.maxHp > 2 ? 3 : -2
      if (v === 'armor') return 12
      if (v === 'weapon') return c.attackCount >= 2 ? 9 : 2
      return 1
    }
    case 'hero_021:领导': return state.turn.skillPlays?.[action.skillId] ? -1 : 2 + rel * 2.5 - price * 0.3
    case 'hero_022:原神':
      if (v === 'discard') return (state.turn.originalSkips || 0) * 2 + Math.max(0, excess) * 1.8 + (excess > 0 ? 2 : -2) - price
      if (v === 'judge') return actor.judgment.length * 6 - price
      if (v === 'draw') {
        const enemies = c.living.filter(p => p !== actor && c.relation(p) < -0.25 && (p.hand.length || p.equipment.length))
        return enemies.length >= 2 ? 5 - price : actor.markers.homework && enemies.length ? 4 - price : -2
      }
      if (v === 'play') return state.turn.skipDraw && !c.offense && !c.counts.heal && actor.hand.length <= 3 && c.living.some(p => p !== actor && p.hand.length) ? 2 - price : -3
      if (v === 'take' || v === 'revealHand') return -rel * 6 + Number(target?.equipment.length > 0) + Number(target?.hand.length > 0)
      if (v === 'collectHand') return 2.8 - rel * 2.5
      if (v === 'store') return 10 - cost
      if (v === 'collect' || v === 'move' || v === 'give') {
        const chosen = data.cards?.find(item => item.id === action.cardIds[0])
        if (v === 'collect') return 2 + c.value(chosen) * 0.5 + (chosen?.type === 'delayed' ? rel * 5 : -rel * 4)
        if (v === 'move') {
          const from = c.living.find(p => [...p.equipment, ...p.judgment].some(card => card.id === chosen?.id))
          return (rel - c.relation(from)) * (chosen?.type === 'equipment' ? 4 : -6)
        }
        const from = c.player(data.fromId)
        return (rel - c.relation(from)) * c.value(chosen)
      }
      return -2
    case 'hero_022:启动': {
      const effect = state.effects.find(item => item.targetId === actor.id && item.sourceId === target?.id)
      const wouldHit = effect && (isAttack(effect.kind) || ['duel', 'volley', 'raid', 'fireProbe'].includes(effect.kind))
      if (actor.hp <= 1 || !wouldHit) return -2
      return ((effect.damageBonus || 0) > 0 || (!c.counts.dodge && isAttack(effect.kind)) ? 5 : 1) - price
    }
    case 'hero_023:选拔': {
      const student = actor.sideCards.find(item => item.id === action.cardIds[1] && item.student) || actor.sideCards.find(item => item.student)
      return c.value(student) - cost - 0.35
    }
    case 'hero_023:独占':
      return (target.flipped ? rel : -rel) * (target.hp <= 2 ? 7 : 5) - price * 0.6
    case 'hero_023:停课':
      return rel * (target.hp <= 2 ? 6 : 3.2) - price * 0.6 - (actor.sideCards.filter(item => item.student).length <= 1 ? 2 : 0)
    case 'hero_025:护发': return protectHair(c, action, target, price, priceFactor, data)
    case 'hero_048:名医':
    case 'hero_062:锻炼': case 'hero_065:礼贤': case 'hero_066:校长':
      return rel > 0 ? aid() + (action.skillId === 'hero_048:名医' ? 2 : 0) - price : -4
    case 'hero_024:偏科': return 5.5 - cost + Number(card?.suit === data.suit) * 2
    case 'hero_024:补习':
      if (data.step === 'discard') return rel < 0 ? 2 + c.value(data.privateCards?.find(item => item.id === action.cardIds?.[0])) : -1
      if (data.step === 'compare') return data.privateCards?.some(item => item.suit === card?.suit) ? -rel * 5 : rel * 6
      return rel * 4
    case 'hero_025:贤助': return judgmentScore(c, action)
    case 'hero_025:生发': return v === 'grow' ? aid() : hit() + (target === actor && actor.hp > 2 ? 2 : 0)
    case 'hero_026:理财': {
      if (v === 'payout') {
        const top = actor.sideCards.find(item => item.funds && item.public)
        return 7 + rel * (3 + c.value(top) * 0.35)
      }
      const owner = c.player(data.fundOwnerId)
      if (!owner || c.relation(owner) <= 0) return -2
      const top = owner.sideCards.find(item => item.funds && item.public)
      const size = owner.sideCards.filter(item => item.funds).length
      const count = Number(v.split(':')[1])
      return v.startsWith('fundBottom:') && count <= state.turn.remainingDraw && top &&
        size < rankValue(top) && size + count >= rankValue(top) ? 2 + rankValue(top) * 0.5 - count * 2.5 : -2
    }
    case 'hero_026:书记':
      return c.living.reduce((n, p) => n - c.relation(p) * (p.hand.length + p.equipment.length), 0) - 1
    case 'hero_027:双面': return v === 'reduce' ? 3 : 2
    case 'hero_028:头发护理系列': return actor.flipped || !actor.markers.hair ? 5 : -1
    case 'hero_028:精工': return data.step === 'build' ? 7 : v ? c.play(v, action, card) : hit()
    case 'hero_029:秃威': return data.step === 'pay' ? 2 - price : actor.hp >= 3 && rel < -0.4 ? hit() - 2 : -2
    case 'hero_030:虫飞': return insectScore(c, action, data)
    case 'hero_031:贴心': {
      const diff = target.hand.length - actor.hand.length
      return diff * (v === 'self' ? 1 : -rel)
    }
    case 'hero_031:弃尊': return data.step === 'return' ? aid() + Number(target === actor) : excess > 0 ? 3 - price : -1
    case 'hero_032:对骂': {
      const high = Math.max(0, ...actor.hand.map(rankValue))
      return hit() * (high / 13) ** Math.min(target.hand.length, 8) - (actor.markers.charge === 1 ? 3 : 1)
    }
    case 'hero_033:老大':
      if (data.step === 'gift' || data.step === 'accept') return 6 - price
      if (data.step === 'borrow') return ['hero_052:怒进', 'hero_053:奶', 'hero_013:孝道'].includes(v) ? 7 : 4
      return 4 + rel
    case 'hero_033:消息': return actor.maxHp > 1 ? 2 : -1
    case 'hero_033:手眼通天': return c.relation(c.player(data.pending?.playerId)) * 7 - price
    case 'hero_034:极限': {
      const draws = actor.maxHp - actor.hp + (actor.flags.hospital?.length || 0)
      return draws >= 1 ? 3 * draws + (c.offense ? 3 : 0) - (actor.flipped ? 0 : 3) : -1
    }
    case 'hero_035:起舞': return v === 'judge' ? 1 : card?.suit === data.card?.suit ? 5 - price : -2
    case 'hero_035:不倦': return v === 'take' ? 6 : target?.hp <= 2 && rel < 0 ? 6.5 - price : -1
    case 'hero_037:欻': return v === 'basic' ? 5 : 1
    case 'hero_037:熬夜': return c.attackCount && actor.hand.length > 1 ? 5 - price : -1
    case 'hero_038:白嫖': return 6 - price
    case 'hero_039:白眼': return hit() - price + (card && actor.hp === 1 ? 5 : 0)
    case 'hero_040:捡垃圾': return 2
    case 'hero_041:大个': return aid() + 2 - price
    case 'hero_044:规矩': return v === 'draw' ? 7 : excess >= 4 ? 8 : 1
    case 'hero_045:分贝':
      if (data.step === 'compare') return 3 + rank * 0.75 - price * 0.3
      if (data.step === 'give') return 20 - price
      return hit() + (target.hand.length + target.equipment.length - target.hp) * 1.2 + (rank - 7) * 0.45 - price
    case 'hero_045:巡查': return data.step === 'discard' ? 2.5 - price : v === 'continue' ? 4 : 4 + rel
    case 'hero_046:任怨': return c.play('attack', action, card) + 0.5
    case 'hero_049:校长': return v ? v === 'gain' ? 4 + rel : -2 - rel : 4 + rel * 2
    case 'hero_049:夺旗': return v === 'drawBottom' ? 6 : -5 * c.relation(c.player(data.sourceId)) + (v === 'obtain' ? 2 : 0) - price
    case 'hero_050:傲谦': {
      if (v === 'capture') return -4 * c.relation(c.player(data.sourceId))
      if (v === 'share') return rel * 4
      if (v === 'pride' || v === 'modesty') {
        const n = actor.sideCards.filter(item => item.arrogance && data.suits.includes(item.suit) === (v === 'pride')).length
        return v === 'pride' ? (n ? c.damage(target, n) : 0) : 3.5 * n
      }
      return 5 - price
    }
    case 'hero_051:震慑': {
      const hpCost = 3 - action.cardIds.length
      if (target.flipped || rel >= 0 || actor.hp <= hpCost) return -5
      return -rel * 7.5 - hpCost * (actor.hp <= 3 ? 4 : 2.6) - price
    }
    case 'hero_052:怒进': return actor.hp >= 3 && actor.hand.length < 8 ? (actor.hp >= 4 ? 8 : 2) : -1
    case 'hero_053:苟': return c.relation(c.player(data.rescuerId)) * 3 - price
    case 'hero_053:奶': return rel > 0 ? aid() + (card && isRed(card) ? 2 : 0) - price : -5
    case 'hero_054:引诱': return 20 - price
    case 'hero_055:下毒': {
      if (v === 'prepare') return 5
      const known = actor.flags.knownPoison
      if (v === 'keep') return c.value(known) * 0.6
      return known && isRed(known) ? aid() : hit()
    }
    case 'hero_056:攻心': return v === 'continue' ? 0.2 : v ? -rel * (v === 'deck' ? 3 : 4) : hit()
    case 'hero_057:爱信不信':
      if (v === 'challenge') return c.relation(c.player(data.bluff?.sourceId)) < 0 && actor.hp > 1 && !isAttack(data.bluff?.kind) ? 2 : -1
      return c.play(v, action, card) - price + (card?.kind === v ? 2 : 0)
    case 'hero_059:反向指定': return -4 * c.relation(c.player(state.turn.playerId)) - price
    case 'hero_060:踢球': return kickScore(c, action, target, price)
    case 'hero_060:围攻': return rel * (v === 'protect' ? 5 : -5)
    case 'hero_061:杰青': return target ? hit() * (card && isRed(card) ? 0.7 : 1) - price : -1
    case 'hero_062:干扰': return 2.8 * (v === 'take' ? 1 : rel) - 3 * c.relation(c.player(data.fromId))
    case 'hero_063:药理': return actor.hp >= actor.maxHp || c.counts.heal > 1 ? 4 : -1
    case 'hero_063:基金': return c.play('fireProbe', action, null) + rel * 1.5
    case 'hero_064:变换': return hairScore(c, action) ?? (target ? hit() - price : 3 - price)
    case 'hero_065:禅让': return 10 + rel * 2 + Math.min(4, target.hp) * 0.2
    case 'hero_067:蝴蝶': return c.play(v.split('.')[0], action, null) + 1
    case 'hero_068:教务': return c.damage(c.player(data.targetId)) + 2 - price
    case 'hero_069:宴请':
      if (data.step === 'addOpeningCard') return -1
      if (data.step === 'award') return 4 + aid()
      if (data.step === 'strike') return c.damage(target, 1, 'thunder') - price
      if (data.step === 'place') return 10 - price
      if (data.step === 'join') return c.relation(c.player(data.hostId)) * 3
      return 3 - price
    case 'hero_069:赋卡': return aid() * (actor.maxHp - actor.hp) * 0.6 - (actor.flipped ? -3 : 4)
    case 'hero_070:求援': return data.step === 'give' ? 8 - price : 4 - rel * 2
    case 'hero_071:执教':
      if (data.step === 'redirect' || data.step === 'redirectTarget') {
        return ['lab', 'groupHeal', 'supplyDraft'].includes(data.kind) ? -1 : hit() - price + 3
      }
      if (typeof v !== 'string') return -1
      return c.damage(c.player(v.replace(/^bonus:/, '')), v.startsWith('bonus:') ? 2 : 1) + rel * 1.8 - price - Number(v.startsWith('bonus:'))
    case 'hero_071:师道': return data.step === 'answer' ? v === 'immune' && actor.hp <= 2 && !['lab', 'groupHeal', 'supplyDraft'].includes(data.kind) ? 8 : v === 'draw' ? 6 : 1 : aid()
    case 'hero_071:铁腕治校': return v === 'school' ? c.play('raid', action, null) : hit() - price + 3
    case 'hero_072:贪赃': return data.step === 'pay' ? v === 'discard' ? 10 - price : v === 'damage' ? 2 : 1 : hit()
    case 'hero_073:Phys': return physicsScore(c, action, card, target)
    case 'hero_073:Bio': return bioScore(c, action, data)
    case 'hero_074:杨明轩小盆友': {
      const order = { dodge: 6, heal: 5, attack: 4, focus: 3 }
      return data.step === 'prevent' ? 10 - (order[v] || 1) : order[v] || 1
    }
    case 'hero_075:神观': return godSightScore(c, target, price, data)
    case 'hero_075:神望':
      return ['club', 'spade'].includes(card?.suit) &&
        actor.sideCards.find(item => item.divineWatch)?.suit !== card.suit ? 6 - price : -1
    case 'hero_076:美食': return data.step === 'trade' ? 7 - price : rel * 6 - rank / 6
    case 'hero_076:新食堂': return card ? 2 + rank * 0.85 - price * 0.45 : hit() + actor.hand.length - target.hand.length
    case 'hero_077:Vibe Research': return studioScore(c, action, card, data)
    case 'hero_077:群师': return 11 - price
    case 'hero_077:宗师': return data.masterId ? 3 + 3 * c.relation(c.player(data.masterId)) - price : 4 + rel
    default: return target ? hit() - price : 3 - price
  }
}

module.exports = { skillScore }
