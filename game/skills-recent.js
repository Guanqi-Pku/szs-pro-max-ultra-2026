const { grantSkills, FOUR_EXPERTS } = require('./skills')
const { arrangeDeckOffer } = require('./deck-arrangement')
const { SUITS, cardDefinitions, isAttack, isRed, rankValue } = require('./cards')

module.exports = ({ register, offer, skillEffect }) => {
  const others = (c) => c.api.inOrder(c.state, c.player.id)
  const people = (c, test = () => true) => others(c).filter(test).map((p) => ({ targetIds: [p.id] }))
  const target = (c, a) => c.api.player(c.state, a.targetIds?.[0] || c.data?.targetId)
  const ready = (c, id) => c.player.usedSkills[id] !== c.state.turn.number
  const use = (c, id) => { c.player.usedSkills[id] = c.state.turn.number }
  const take = (c, id) => c.api.removeZoneCard(c.state, c.player, c.api.findZoneCard(c.player, id), id)
  const discard = (c, card) => c.api.discard(c.state, card)
  const give = (c, p, ...cards) => c.api.gainHandCards(c.state, p, ...cards)
  const stack = (c, flag) => c.player.sideCards.filter((card) => card[flag])

  register(56, '蛰伏', {
    kind: 'reactive',
    responses: (c) => !c.player.flags.awoken && !c.player.flipped && c.player.id !== c.state.turn.playerId &&
      ['attack', 'dodge'].includes(c.pending.kind) ? [{}] : [],
    resolve(c) { c.api.flip(c.state, c.player); return true },
  })
  const enduring = (c) => !c.player.flags.awoken && c.player.flipped && c.player.id !== c.state.turn.playerId
  const storeEndurance = (c, amount) => {
    for (let i = 0; i < amount; i++) {
      const card = c.api.takeTop(c.state)
      if (card) c.player.sideCards.push({ ...card, hiddenEndurance: true, hidden: true })
    }
  }
  function offerEndurance(c, id, available, recipients = []) {
    const cards = c.player.hand.filter((card) => available.includes(card.id))
    const choices = cards.flatMap((card, index) => [[card.id], ...cards.slice(index + 1).map((next) => [card.id, next.id])])
    const options = people(c, (peer) => !recipients.includes(peer.id))
      .flatMap((option) => choices.map((cardIds) => ({ ...option, cardIds, value: 'give' })))
    c.api.queue(c.state, offer(c.player, id, options, '隐忍：可选择一名尚未分得藏牌的角色并交给其至多两张藏牌。', {
      available, recipients,
    }))
  }
  register(56, '隐忍', {
    kind: 'passive',
    events: {
      handLost: (c, id) => enduring(c) ?
        skillEffect(c.player, id, { value: 'store' }, { amount: 1 }) : null,
      equipmentLost: (c, id) => enduring(c) ?
        skillEffect(c.player, id, { value: 'store' }, { amount: 1 }) : null,
      hpLost: (c, id) => enduring(c) ?
        skillEffect(c.player, id, { value: 'store' }, { amount: c.amount }) : null,
      dying: (c, id) => !c.player.flags.awoken ? skillEffect(c.player, id, { value: 'awake' }) : null,
    },
    hooks: { handLimit: (c, n) => c.player.flags.awoken && c.state.turn.attacks === 0 ? Math.max(n, c.player.hand.length) : n },
    resolve(c, a) {
      if (a.value === 'awake') {
        // 兼容旧版已排队的觉醒。新结算在 hpLost 时已经放入藏牌。
        if (c.data.amount) storeEndurance(c, c.data.amount)
        c.player.flags.awoken = true
        c.player.disabledSkills.push('hero_056:蛰伏')
        c.api.changeMaxHp(c.state, c.player, -1)
        c.api.heal(c.state, c.player, 1, c.player.id)
        const stored = stack(c, 'hiddenEndurance')
        const reclaimed = stored.map((entry) => {
          const card = take(c, entry.id)
          delete card.hiddenEndurance
          delete card.hidden
          return card
        })
        give(c, c.player, ...reclaimed)
        offerEndurance(c, a.skillId, stored.map((card) => card.id))
      } else if (a.value === 'give') {
        const peer = target(c, a)
        if (!peer?.alive) return
        give(c, peer, ...a.cardIds.map((id) => take(c, id)))
        offerEndurance(c, a.skillId, c.data.available.filter((id) => !a.cardIds.includes(id)), [...c.data.recipients, peer.id])
      } else if (!c.player.flags.awoken) {
        storeEndurance(c, c.data.amount)
      }
    },
  })
  register(56, '攻心', {
    kind: 'active',
    actions: (c, id) => c.player.flags.awoken && ready(c, id) ? people(c, (p) => p.hand.length > 0) : [],
    resolve(c, a) {
      const peer = target(c, a)
      if (!c.data?.inspected) {
        use(c, a.skillId)
        const options = peer.hand.filter((card) => card.suit === 'heart')
          .flatMap((card) => ['deck', 'discard'].map((value) => ({ cardIds: [card.id], value })))
        if (!options.length) options.push({ value: 'continue' })
        c.api.queue(c.state, offer(c.player, a.skillId, options, '查看目标手牌，可公开一张红桃并弃置或置顶。', {
          targetId: peer.id, inspected: true, privateCards: peer.hand,
        }))
        return
      }
      if (a.value === 'continue') return
      const card = c.api.removeZoneCard(c.state, peer, 'hand', a.cardIds[0])
      if (!card) return
      c.api.log(c.state, 'reveal', `${peer.name}的${card.name}被攻心展示。`, c.player.id, { card, targetId: peer.id })
      if (a.value === 'deck') c.state.deck.push(card)
      else discard(c, card)
    },
  })
  register(57, '爱信不信', {
    kind: 'active',
    hooks: {
      canUseCard(c, allowed) {
        const blocked = c.player.flags.bluffBlocked
        return allowed && !(blocked?.turn === c.state.turn.number && blocked.kind === c.kind)
      },
    },
    responses(c, id) {
      if (!ready(c, id) || !c.player.hand.length) return []
      const { kind, targetId } = c.pending
      let declarations = [kind]
      if (kind === 'attack') declarations = Object.keys(cardDefinitions).filter(isAttack)
      if (kind === 'rescue') declarations = targetId === c.player.id ? ['heal', 'focus'] : ['heal']
      return c.player.hand.flatMap((card) => declarations.map((value) => ({ value, cardIds: [card.id] })))
    },
    actions(c, id) {
      if (!ready(c, id) || !c.player.hand.length) return []
      const { targetSets } = require('./actions')
      return c.player.hand.flatMap((card) => Object.values(cardDefinitions)
        .filter((definition) => ['basic', 'trick'].includes(definition.type))
        .flatMap((definition) => targetSets(c.state, c.player, card, definition.kind, id)
          .map((targetIds) => ({ value: definition.kind, cardIds: [card.id], targetIds }))))
    },
    resolve(c, a) {
      const { state, player, api } = c
      if (!c.data?.bluff) {
        use(c, a.skillId)
        const bluff = {
          card: take(c, a.cardIds[0]), kind: a.value, sourceId: player.id, targets: a.targetIds,
          response: c.pending, order: others(c).map((p) => p.id),
        }
        if (!bluff.card) return
        api.log(state, 'skill', `${player.name}声明一张${cardDefinitions[bluff.kind].name}。`, player.id)
        nextBluff(c, a.skillId, bluff)
        return c.pending ? 'handled' : undefined
      }
      const { bluff } = c.data
      if (a.value === 'continue') { nextBluff(c, a.skillId, bluff); return }
      api.log(state, 'reveal', `质疑翻开了${bluff.card.name}。`, player.id, { card: bluff.card })
      if (bluff.kind === bluff.card.kind) {
        resolveBluff(c, a.skillId, bluff)
        api.loseHp(state, player, 1)
      } else {
        const source = api.player(state, bluff.sourceId)
        if (source?.alive && state.turn.playerId !== source.id) {
          source.flags.bluffBlocked = { turn: state.turn.number, kind: bluff.kind }
        }
        if (bluff.response) api.queue(state, { type: 'resumePending', pending: bluff.response })
        api.discard(state, bluff.card, { discarded: false })
        api.draw(state, player, 1)
      }
    },
  })
  function nextBluff(c, id, bluff) {
    const next = bluff.order.shift()
    const peer = c.api.player(c.state, next)
    if (!next) { resolveBluff(c, id, bluff); return }
    if (!peer?.alive) { nextBluff(c, id, bluff); return }
    const host = c.api.player(c.state, bluff.sourceId)
    c.api.queue(c.state, offer(peer, id, [{ value: 'challenge' }], `是否质疑${host.name}声明的${cardDefinitions[bluff.kind].name}？`,
      { bluff, onPass: skillEffect(host, id, { value: 'continue' }, { bluff }) }))
  }
  function resolveBluff(c, id, bluff) {
    const { api, state } = c
    const source = api.player(state, bluff.sourceId)
    if (bluff.response) {
      const { response, card, kind } = bluff
      api.queue(state, { type: 'skillEvent', name: 'cardResponded', playerId: source.id, pending: response, card, kind },
        { type: 'assistedResponse', pending: response, kind, card, physicalCard: true })
      return
    }
    if (isAttack(bluff.kind)) c.state.turn.attacks++
    c.state.turn.plays++
    const bonus = isAttack(bluff.kind) ? source.flags.focus || 0 : 0
    if (bonus) source.flags.focus = 0
    api.virtualCard(state, source, bluff.kind, bluff.targets, { card: bluff.card, skillId: id, damageBonus: bonus, physicalCard: true })
  }
  register(58, '舞王', {
    kind: 'reactive',
    events: {
      prepare: (c, id) => offer(c.player, id, [{}], '把舞伴补至当前人数（至多四张）。'),
      beforeDamage: (c, id) => c.card?.suit ? offer(c.player, id, stack(c, 'dancer').filter((card) => card.suit === c.card.suit)
        .map((card) => ({ cardIds: [card.id] })), '弃一张同花色舞伴，防止此次伤害。') : null,
    },
    hooks: {
      damageReceived(c, n) {
        if (!c.player.flags.danceShield) return n
        delete c.player.flags.danceShield
        return 0
      },
    },
    resolve(c, a) {
      if (a.cardIds?.length) {
        discard(c, take(c, a.cardIds[0]))
        c.player.flags.danceShield = true
      } else {
        const count = Math.min(4, c.api.living(c.state).length) - stack(c, 'dancer').length
        for (let i = 0; i < count; i++) {
          const card = c.api.takeTop(c.state)
          if (card) c.player.sideCards.push({ ...card, dancer: true })
        }
      }
    },
  })
  function zombieCost(c, id) {
    const responding = Boolean(c.pending)
    if (c.effect?.zombieBonus) return null
    const effect = responding ? c.state.effects.find(item => item.type === 'assistedResponse' && item.pending.playerId === c.player.id) : c.effect
    if (!effect) return null
    const payment = [...c.player.hand, ...stack(c, 'dancer')]
    if (!payment.length) {
      effect.canceled = true
      return null
    }
    const ticket = c.state.lastZombieTicket = (c.state.lastZombieTicket || 0) + 1
    effect.zombieTicket = ticket
    const options = payment.map(card => ({ value: 'pay', cardIds: [card.id] }))
    const data = { ticket, suit: c.card?.suit, kind: c.kind, responding }
    return offer(c.player, id, options, '僵尸：选择一张其他手牌或舞伴作为费用。', {
      ...data, onPass: skillEffect(c.player, id, options[0], data),
    })
  }

  register(58, '僵尸', {
    kind: 'passive',
    note: '费用自行选择。同花色舞伴可补入手牌或舞伴区，或让同一次用牌再生效一次。重复的虚拟牌免支付本技能。',
    hooks: {
      canPlay: (c, n) => n && c.player.hand.length + stack(c, 'dancer').length >= 2,
      canRespond: (c, n) => n && c.player.hand.length + stack(c, 'dancer').length >= 2,
    },
    events: { cardUsed: zombieCost, cardResponded: zombieCost },
    resolve(c, a) {
      const { api, state, player, data } = c
      const id = a.skillId
      if (!data?.ticket) {
        const legacy = [...stack(c, 'dancer'), ...player.hand].find(card => card.suit === data?.suit) || player.hand[0]
        if (legacy) discard(c, take(c, legacy.id))
        return
      }
      const effect = state.effects.find(effect => effect.zombieTicket === data.ticket)
      if (a.value === 'repeat') {
        if (effect?.pending) effect.pending.required = Math.max(1, effect.pending.required - 1)
        else if (effect?.type === 'cardPlay' && ['basic', 'trick'].includes(cardDefinitions[effect.kind]?.type)) {
          const repeated = skillEffect(player, id, { value: 'copy' }, { kind: effect.kind, card: effect.card, targets: effect.targets, ticket: data.ticket })
          state.effects.splice(state.effects.indexOf(effect) + 1, 0, repeated)
        }
        return
      }
      if (a.value === 'copy') {
        api.virtualCard(state, player, data.kind, data.targets, { card: data.card, zombieBonus: true })
        return
      }
      if (a.value === 'hand' || a.value === 'dancer') {
        if (a.value === 'hand') api.draw(state, player, 1)
        else {
          const card = api.takeTop(state)
          if (card) player.sideCards.push({ ...card, dancer: true })
        }
        return
      }
      if (!effect) return
      const card = player.hand.find(card => card.id === a.cardIds[0]) || stack(c, 'dancer').find(card => card.id === a.cardIds[0])
      if (!card) { effect.canceled = true; return }
      const same = card.dancer && data.suit && card.suit === data.suit
      discard(c, take(c, card.id))
      if (!same) return
      const options = [{ value: 'hand', label: '摸入手牌' }, { value: 'dancer', label: '补入舞伴区' }]
      if (effect.pending?.required > 1 || effect.type === 'cardPlay' && ['basic', 'trick'].includes(cardDefinitions[effect.kind]?.type)) {
        options.push({ value: 'repeat', label: '再使用或打出一次同名牌' })
      }
      api.queue(state, offer(player, id, options, '僵尸：同花色舞伴的奖励。', {
        ...data, onPass: skillEffect(player, id, options[0], data),
      }))
    },
  })
  register(59, '出题', {
    kind: 'reactive',
    globalEvents: {
      beforeTarget(c, id) {
        if (c.source !== c.player || c.subject === c.player || !c.effect.useId || !c.card?.suit ||
            c.subject.hand.length > c.player.hand.length) return null
        const options = c.subject.hand.filter((card) => card.suit === c.card.suit).map((card) => ({ cardIds: [card.id] }))
        const failure = skillEffect(c.player, id, { value: 'failed' }, { targetId: c.subject.id, useId: c.effect.useId })
        return options.length ? offer(c.subject, id, options, '展示一张同花色手牌，否则你无法响应此牌且受到的伤害加一。',
          { onPass: failure }) : failure
      },
    },
    globalHooks: {
      canRespond(c, allowed) {
        const effect = c.pending.effect
        return allowed && !(effect?.useId && effect.sourceId === c.player.id && effect.targetId === c.subject.id &&
          c.player.flags.popQuiz?.[c.subject.id] === effect.useId)
      },
    },
    hooks: {
      forceHit: (c, n) => n || Boolean(c.effect?.useId && c.player.flags.popQuiz?.[c.target.id] === c.effect.useId),
      damageDealt(c, n) {
        return c.effect?.useId && c.player.flags.popQuiz?.[c.target.id] === c.effect.useId ? n + 1 : n
      },
    },
    note: '杀、锦囊以及有花色的虚拟牌在指定其他目标时检查出题。延时锦囊首次入区时登记其目标。',
    resolve(c, a) {
      if (a.value === 'failed') {
        const quiz = c.player.flags.popQuiz ||= {}
        quiz[c.data.targetId] = c.data.useId
      } else {
        const card = c.player.hand.find((entry) => entry.id === a.cardIds[0])
        if (card) c.api.log(c.state, 'reveal', `${c.player.name}亮出${card.name}回答出题。`, c.player.id, { card })
      }
    },
  })
  register(59, '反向指定', {
    kind: 'reactive',
    globalEvents: {
      cardUsed: (c, id) => c.subject !== c.player && c.api.living(c.state).length > 2 &&
        cardDefinitions[c.kind]?.target === 'allOthers' ? offer(c.player, id, c.player.hand.map((card) => ({ cardIds: [card.id] })),
        '可弃一张手牌，让出牌者也成为此牌目标。', { cardId: c.card.id }) : null,
    },
    globalHooks: {
      massTargets(c, ids) {
        if (c.player.flags.reversedCard !== c.card.id) return ids
        delete c.player.flags.reversedCard
        return ids.includes(c.subject.id) ? ids : [...ids, c.subject.id]
      },
    },
    resolve(c, a) {
      discard(c, take(c, a.cardIds[0]))
      c.player.flags.reversedCard = c.data.cardId
    },
  })
  register(60, '瘦身', {
    kind: 'passive',
    events: { dying: (c, id) => c.player.maxHp > 1 ? skillEffect(c.player, id) : null },
    hooks: { healAmount: () => 0, handLimit: (c, n) => n + c.player.maxHp, attackRange: (c, n) => n - c.player.maxHp },
    resolve(c) {
      c.api.changeMaxHp(c.state, c.player, -1)
      c.player.hp = 1
      c.api.draw(c.state, c.player, Math.ceil(c.player.maxHp / 2))
    },
  })
  register(60, '锻炼', {
    kind: 'passive',
    events: { prepare: (c, id) => !c.player.flags.fit && c.player.maxHp <= 5 ? skillEffect(c.player, id) : null },
    resolve(c) {
      c.player.flags.fit = true
      c.player.disabledSkills.push('hero_060:瘦身')
      for (const card of [...c.player.judgment]) discard(c, take(c, card.id))
      c.player.hp = c.player.maxHp
    },
  })
  register(60, '健康', {
    kind: 'passive',
    hooks: {
      attackLimit: (c, n) => c.player.flags.fit && c.player.hp === c.player.maxHp ? 100 : n,
      ignoreDistance: (c, v) => c.player.flags.fit && c.player.hp === c.player.maxHp || v,
    },
  })
  register(60, '踢球', {
    kind: 'active',
    note: '牺牲体力上限可使用非装备牌。无素材的延时锦囊无花色、无点数，印制独立实体进入判定区。',
    responses: (c) => c.player.flags.fit && !c.player.flags.kick && c.player.maxHp > 1 ? [{}] : [],
    actions(c, id) {
      if (!c.player.flags.fit) return []
      if (c.player.flags.kick) return c.player.hand.flatMap((card, i) =>
        c.player.hand.slice(i + 1).map((second) => ({ cardIds: [card.id, second.id] })))
      if (c.player.maxHp <= 1) return []
      const { targetSets } = require('./actions')
      return Object.values(cardDefinitions).filter(definition => definition.type !== 'equipment')
        .flatMap(({ kind }) => targetSets(c.state, c.player, { kind, suit: null, rank: null }, kind, id)
          .filter((targets) => kind !== 'link' || targets.length)
          .map((targetIds) => ({ value: kind, targetIds })))
    },
    resolve(c, a) {
      if (c.pending) {
        c.player.flags.kick = true
        c.api.changeMaxHp(c.state, c.player, -1)
        return true
      }
      if (a.value) {
        c.player.flags.kick = true
        c.api.changeMaxHp(c.state, c.player, -1)
        const kind = a.value
        const card = { kind, suit: null, rank: null }
        let damageBonus = 0
        if (isAttack(kind)) {
          const { modify } = require('./skills')
          if (modify('countAttack', { ...c, kind, card }, true)) c.state.turn.attacks++
          damageBonus = c.player.flags.focus || 0
          c.player.flags.focus = 0
        }
        c.state.turn.plays++
        c.api.log(c.state, 'skill', `${c.player.name}因踢球视为使用了${cardDefinitions[kind].name}。`, c.player.id,
          { kind, targetIds: a.targetIds })
        c.api.virtualCard(c.state, c.player, kind, a.targetIds, { card, skillId: a.skillId, damageBonus, materialize: true })
        return
      }
      for (const id of a.cardIds) discard(c, take(c, id))
      c.player.flags.kick = false
      c.api.heal(c.state, c.player, 1)
    },
  })
  register(60, '围攻', {
    kind: 'reactive',
    events: {
      afterDealtDamage: (c, id) => c.player.flags.fit && c.target !== c.player && c.target.alive ?
        offer(c.target, id, [{ value: 'protect' }, { value: 'punish' }], '选择让进攻者增加体力上限，或令他失去体力。', { targetId: c.player.id }) : null,
    },
    globalEvents: {
      beforeTarget(c, id) {
        if (c.source !== c.player || !c.effect.useId ||
            c.subject.flags.siegeOptions?.[c.player.id]?.protect !== c.state.turn.number) return null
        return offer(c.subject, id, [{ value: 'cancel' }], '围攻：可使这张牌对你无效。',
          { sourceId: c.player.id, useId: c.effect.useId })
      },
    },
    globalHooks: {
      canRespond(c, allowed) {
        return allowed && !(c.pending.effect?.sourceId === c.player.id &&
          c.subject.flags.siegeOptions?.[c.player.id]?.punish === c.state.turn.number)
      },
      cancelTarget(c, canceled) {
        return canceled || Boolean(c.effect.useId && c.source === c.player &&
          c.subject.flags.siegeOptions?.[c.player.id]?.canceledUse === c.effect.useId)
      },
    },
    resolve(c, a) {
      if (a.value === 'cancel') {
        const option = c.player.flags.siegeOptions?.[c.data.sourceId]
        if (option) option.canceledUse = c.data.useId
        return
      }
      const p = target(c, a)
      if (!p?.alive) return
      const options = c.player.flags.siegeOptions ||= {}
      const option = options[p.id] ||= {}
      option[a.value] = c.state.turn.number
      if (a.value === 'protect') c.api.changeMaxHp(c.state, p, 1)
      else c.api.loseHp(c.state, p, 1)
    },
  })
  register(61, '脊梁', {
    kind: 'passive',
    events: {
      handLost: (c, id) => c.state.turn.playerId !== c.player.id ?
        skillEffect(c.player, id, {}, { suit: c.card.suit }) : null,
    },
    note: '原文将颜色和花色混写，按判定牌与失去牌的颜色一致解释。',
    resolve(c, a) {
      if (a.value !== 'verdict') {
        c.api.beginJudgment(c.state, c.player, '脊梁', skillEffect(c.player, a.skillId, { value: 'verdict' }, c.data))
        return
      }
      const { verdict, suit } = c.data
      if (verdict && isRed(verdict) === isRed({ suit })) {
        give(c, c.player, c.api.removeCard(c.state.discard, verdict.id))
      }
    },
  })
  function brilliant(c, id) {
    if (![2, 3].includes(c.player.hand.length)) return null
    const options = c.player.hand.length === 3 ? [] : people(c)
    const cards = c.player.hand.map((card) => ({ cardIds: [card.id] }))
    return offer(c.player, id, options.length ? options.flatMap((p) => cards.map((card) => ({ ...p, ...card }))) : cards,
      '杰青：选择一张牌弃置。', { handCount: c.player.hand.length })
  }
  register(61, '杰青', {
    kind: 'reactive',
    events: { handLost: brilliant, handGained: brilliant },
    resolve(c, a) {
      if (a.value === 'redPick' || a.value === 'redHand') {
        const peer = target(c, a)
        if (!peer?.alive) return
        const zone = a.value === 'redHand' ? 'hand' : c.api.findZoneCard(peer, a.cardIds[0])
        const card = zone === 'hand' ? c.api.takeOwnedCard(c.state, peer, ['hand']) :
          ['equipment', 'judgment'].includes(zone) ? c.api.removeZoneCard(c.state, peer, zone, a.cardIds[0]) : null
        discard(c, card)
        return
      }
      if (c.player.hand.length !== c.data.handCount || !c.player.hand.some(card => card.id === a.cardIds[0])) return false
      const p = target(c, a)
      const card = take(c, a.cardIds[0])
      if (card && p) {
        c.api.log(c.state, 'reveal', `${c.player.name}展示了手牌。`, c.player.id, { cards: [card, ...c.player.hand] })
        if (isRed(card)) {
          const cards = [...p.equipment, ...p.judgment]
          const options = cards.map(card => ({ cardIds: [card.id], value: 'redPick' }))
          if (p.hand.length) options.push({ value: 'redHand' })
          const data = { targetId: p.id }
          if (options.length) c.api.queue(c.state, offer(c.player, a.skillId, options, '杰青：选择从其哪个区域弃牌。', {
            ...data, cards, onPass: skillEffect(c.player, a.skillId, options[0], data),
          }))
        }
        else c.api.damage(c.state, p, 1, c.player.id)
      }
      discard(c, card)
    },
  })
  register(62, '干扰', {
    kind: 'reactive',
    globalEvents: {
      handGained(c, id) {
        const originPhase = c.originPhase || c.state.turn.phase
        const originPlayerId = c.originTurnPlayerId || c.state.turn.playerId
        if (c.subject === c.player || !c.subject.hand.length || (originPhase === 'draw' && originPlayerId === c.subject.id) ||
          c.player.flags.interference?.[c.subject.id] === c.state.turn.round) return null
        const cards = [...c.subject.equipment, ...c.subject.judgment]
        const options = [{ value: 'hand' }, ...cards.map(card => ({ value: 'pick', cardIds: [card.id] }))]
        return offer(c.player, id, options, '干扰：可获得其区域内一张牌。', { fromId: c.subject.id, cards })
      },
    },
    resolve(c, a) {
      if (a.value === 'give') {
        const to = target(c, a)
        if (to?.alive) give(c, to, c.api.removeZoneCard(c.state, c.player, 'hand', a.cardIds[0]))
        return
      }
      const from = c.api.player(c.state, c.data.fromId)
      if (!from?.alive) return
      const used = c.player.flags.interference ||= {}
      if (used[from.id] === c.state.turn.round) return
      const zone = a.value === 'pick' ? c.api.findZoneCard(from, a.cardIds[0]) : 'hand'
      const card = zone === 'hand' ? c.api.takeOwnedCard(c.state, from, ['hand']) :
        ['equipment', 'judgment'].includes(zone) ? c.api.removeZoneCard(c.state, from, zone, a.cardIds[0]) : null
      if (!card) return
      used[from.id] = c.state.turn.round
      delete card.originId
      delete card.effectiveKind
      give(c, c.player, card)
      c.api.queue(c.state, offer(c.player, a.skillId, people(c).map(option => ({ ...option, value: 'give', cardIds: [card.id] })),
        '干扰：可以把刚取得的牌交给另一名角色。'))
    },
  })
  function activeTraining(c) {
    const training = c.subject.flags.training?.[c.player.id]
    return training?.turn === c.state.turn.number ? training : null
  }
  function countTraining(c, id) {
    return activeTraining(c) ? skillEffect(c.player, id, { value: 'count' }, { targetId: c.subject.id }) : null
  }
  register(62, '锻炼', {
    kind: 'reactive',
    globalEvents: {
      prepare: (c, id) => c.player !== c.subject ? offer(c.player, id, c.player.hand.map((card) => ({ cardIds: [card.id] })),
        '交给当前角色一张牌并要求其完成出牌目标。', { targetId: c.subject.id }) : null,
      cardUsed: countTraining,
      cardResponded: countTraining,
      end(c, id) {
        const training = activeTraining(c)
        if (training && training.count >= training.goal) {
          return offer(c.subject, id, [{ value: 'finished' }], '锻炼：已完成出牌目标，可摸一张牌。')
        }
        return null
      },
    },
    globalHooks: {
      handLimit(c, n) {
        const training = activeTraining(c)
        return training && training.count < training.goal ? n - 1 : n
      },
    },
    resolve(c, a) {
      if (a.value === 'finished') {
        c.api.draw(c.state, c.player, 1)
        return
      }
      const p = target(c, a)
      if (!p?.alive) return
      const records = p.flags.training ||= {}
      if (a.value === 'count') {
        if (records[c.player.id]?.turn === c.state.turn.number) records[c.player.id].count++
        return
      }
      give(c, p, take(c, a.cardIds[0]))
      records[c.player.id] = { turn: c.state.turn.number, goal: p.hp, count: 0 }
    },
  })
  register(63, '药理', {
    kind: 'active',
    actions: (c) => c.player.hand.filter((card) => card.kind === 'heal').map((card) => ({ cardIds: [card.id] })),
    resolve(c, a) { discard(c, take(c, a.cardIds[0])); c.api.draw(c.state, c.player, 2) },
  })
  register(63, '基金', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? people(c) : [],
    events: {
      afterDealtDamage: (c, id) => c.kind === 'fireProbe' ? skillEffect(c.player, id, { value: 'hit' },
        { targetId: c.target.id, grantRepeat: c.effect.converted === id }) : null,
    },
    resolve(c, a) {
      const peer = target(c, a)
      if (a.value === 'hit') {
        c.api.draw(c.state, c.player, 1)
        if (c.data.grantRepeat && peer?.alive && peer.hp > 0) c.api.queue(c.state,
          offer(c.player, a.skillId, [{ targetIds: [peer.id] }], '可再次对同一角色发动基金。'))
      } else if (peer?.alive) {
        use(c, a.skillId)
        c.api.draw(c.state, peer, 1)
        c.api.virtualCard(c.state, c.player, 'fireProbe', [peer.id], { skillId: a.skillId })
      }
    },
  })
  register(64, '生发', {
    kind: 'passive',
    events: {
      setup: (c, id) => skillEffect(c.player, id, { value: 'grow' }),
      turnStart: (c, id) => skillEffect(c.player, id, { value: 'grow' }),
      handLost(c, id) {
        if (c.player.hand.length) return null
        const play = c.state.effects.find((effect) => effect.type === 'cardPlay' &&
          effect.sourceId === c.player.id &&
          (effect.card?.id === c.card.id || effect.card?.id === c.player.flags.pendingHairShed))
        if (play) {
          c.player.flags.pendingHairShed = play.card.id
          return null
        }
        return skillEffect(c.player, id, { value: 'shed' })
      },
      cardDiscarded(c, id) {
        return c.player.flags.pendingHairShed === c.card.id ? skillEffect(c.player, id, { value: 'shed' }) : null
      },
      afterCard(c, id) {
        return c.player.flags.pendingHairShed === c.card.id ? skillEffect(c.player, id, { value: 'shed' }) : null
      },
    },
    hooks: { immuneTarget: (c, n) => !c.player.hand.length && (isAttack(c.kind) || c.kind === 'duel') || n },
    resolve(c, a) {
      if (a.value === 'shed') {
        delete c.player.flags.pendingHairShed
        if (c.player.hand.length) return
        for (const card of stack(c, 'hair')) discard(c, take(c, card.id))
        return
      }
      const card = c.api.takeTop(c.state)
      if (!card) return
      c.api.log(c.state, 'reveal', `${c.player.name}为生发翻开${card.name} ${card.rank}。`, c.player.id, { card })
      const count = rankValue(card)
      for (let i = 0; i < count; i++) {
        const next = c.api.takeTop(c.state)
        if (next) c.player.sideCards.push({ ...next, hair: true })
      }
      discard(c, card)
      updateHair(c)
    },
  })
  function updateHair(c) {
    const pile = stack(c, 'hair')
    for (const card of pile) {
      card.public = card === pile.at(-1)
      card.hidden = !card.public
    }
  }
  function offerHairTargets(c, id, effect, remaining) {
    if (remaining <= 0) return
    const { kind, card, targets } = effect
    const attack = isAttack(kind)
    if (!attack && !['strip', 'steal', 'fireProbe', 'link'].includes(kind)) return
    const { modify } = require('./skills')
    const options = c.api.living(c.state).filter((peer) => {
      if (targets.includes(peer.id) || (peer === c.player && kind !== 'link')) return false
      if ((attack || kind === 'steal') && c.api.distance(c.state, c.player, peer) > c.api.attackRange(c.state, c.player)) return false
      if ((kind === 'strip' || kind === 'steal') && !c.api.ownedCount(peer)) return false
      if (kind === 'fireProbe' && !peer.hand.length) return false
      return !modify('immuneTarget', { state: c.state, player: peer, source: c.player, kind, card, api: c.api }, false)
    }).map((peer) => ({ targetIds: [peer.id], value: 'extra' }))
    c.api.queue(c.state, offer(c.player, id, options, '黑桃发型：可为这张牌另外指定一名角色。', {
      useId: effect.useId, remaining,
    }))
  }
  function offerHairReturn(c, id, receiver, owner) {
    if (!receiver?.alive || !owner?.alive) return
    const options = [...receiver.hand, ...receiver.equipment].map((card) => ({ cardIds: [card.id], value: 'return' }))
    c.api.queue(c.state, offer(receiver, id, options, '红桃发型：可逐张回赠牌，或结束回赠。', { ownerId: owner.id }))
  }
  function offerHairAppend(c, id, data, required) {
    const options = c.player.hand.map((card) => ({ cardIds: [card.id], value: 'append' }))
    const next = required && options.length ? options[0] : { value: 'reorder' }
    const continuation = skillEffect(c.player, id, next, data)
    c.api.queue(c.state, offer(c.player, id, options, required ? '方块发型：选一张手牌补入发型牌堆。' :
      '方块发型：可继续补入手牌，或交给目标调整顺序。', { ...data, onPass: continuation }) || continuation)
  }
  function orderHair(c, id, owner, chooser, ordered) {
    const pile = stack({ ...c, player: owner }, 'hair')
    const remaining = pile.filter((card) => !ordered.includes(card.id))
    if (remaining.length <= 1) {
      const byId = new Map(pile.map((card) => [card.id, card]))
      const topToBottom = [...ordered.filter((id) => byId.has(id)), ...remaining.map((card) => card.id)]
      owner.sideCards = [...owner.sideCards.filter((card) => !card.hair), ...topToBottom.reverse().map((id) => byId.get(id))]
      updateHair({ ...c, player: owner })
      return
    }
    const options = remaining.map((card) => ({ cardIds: [card.id], value: 'order' }))
    const data = { ownerId: owner.id, ordered }
    c.api.queue(c.state, offer(chooser, id, options, '方块发型：选择下一张牌，从牌堆顶向下排列。', {
      ...data, privateCards: remaining, onPass: skillEffect(chooser, id, options.at(-1), data),
    }))
  }
  register(64, '变换', {
    kind: 'passive',
    events: { cardUsed: (c, id) => stack(c, 'hair').length ?
      skillEffect(c.player, id, {}, { suit: c.card.suit, useId: c.effect?.useId }) : null },
    hooks: {
      countAttack: (c, n) => stack(c, 'hair').at(-1)?.suit === 'club' ? false : n,
      attackLimit: (c, n) => stack(c, 'hair').at(-1)?.suit === 'club' ? 100 : n,
      forceHit: (c, n) => n || Boolean(c.effect?.useId && c.player.flags.hairUnopposed === c.effect.useId),
    },
    globalHooks: {
      canRespond(c, allowed) {
        const effect = c.pending.effect
        return allowed && !(effect?.useId && effect.sourceId === c.player.id &&
          c.player.flags.hairUnopposed === effect.useId)
      },
    },
    resolve(c, a) {
      if (a.value === 'append') {
        const selected = c.player.hand.find((card) => card.id === a.cardIds[0])
        if (!selected) return
        c.player.sideCards.push({ ...take(c, selected.id), hair: true, hidden: true })
        if (!c.player.hand.length) c.player.flags.pendingHairShed = c.data.playedCardId
        offerHairAppend(c, a.skillId, { playedCardId: c.data.playedCardId, chooserId: c.data.chooserId }, false)
        return
      }
      if (a.value === 'reorder') {
        const chooser = c.api.player(c.state, c.data.chooserId)
        if (chooser?.alive) orderHair(c, a.skillId, c.player, chooser, [])
        else updateHair(c)
        return
      }
      if (a.value === 'order') {
        const owner = c.api.player(c.state, c.data.ownerId)
        if (owner?.alive) orderHair(c, a.skillId, owner, c.player, [...c.data.ordered, a.cardIds[0]])
        return
      }
      if (a.value === 'gift') {
        const peer = target(c, a)
        if (!peer?.alive) return
        const card = c.player.hand.find((item) => item.id === a.cardIds[0])
        if (!card) return
        give(c, peer, take(c, card.id))
        offerHairReturn(c, a.skillId, peer, c.player)
        return
      }
      if (a.value === 'return') {
        const owner = c.api.player(c.state, c.data.ownerId)
        if (!owner?.alive) return
        give(c, owner, take(c, a.cardIds[0]))
        offerHairReturn(c, a.skillId, c.player, owner)
        return
      }
      const effect = c.state.effects.find((item) => item.type === 'cardPlay' && item.sourceId === c.player.id &&
        item.useId && item.useId === c.data.useId)
      if (a.value === 'extra') {
        const peer = target(c, a)
        if (!effect || !peer?.alive || effect.targets.includes(peer.id)) return
        effect.targets = [...effect.targets, peer.id]
        c.api.log(c.state, 'skill', `${c.player.name}因黑桃发型额外指定${peer.name}。`, c.player.id, { targetId: peer.id })
        offerHairTargets(c, a.skillId, effect, c.data.remaining - 1)
        return
      }
      const top = stack(c, 'hair').at(-1)
      if (!top) return
      c.player.flags.hairUnopposed = top.suit === 'club' ? c.data.useId : null
      discard(c, take(c, top.id))
      updateHair(c)
      if (c.data.suit === top.suit) c.api.draw(c.state, c.player, 1)
      if (top.suit === 'diamond' && effect && c.player.hand.length) {
        const targeting = cardDefinitions[effect.kind].target
        const first = effect.targets[0] ||
          (targeting === 'allOthers' ? c.api.inOrder(c.state, c.player.id)[0]?.id : c.player.id)
        offerHairAppend(c, a.skillId, { playedCardId: effect.card.id, chooserId: first }, true)
        return
      }
      if (!stack(c, 'hair').length) for (const card of [...c.player.hand]) discard(c, take(c, card.id))
      if (top.suit === 'heart') {
        const options = people(c).flatMap((peer) => c.player.hand.map((card) =>
          ({ ...peer, cardIds: [card.id], value: 'gift' })))
        if (options.length) c.api.queue(c.state, offer(c.player, a.skillId, options, '红桃发型：将一张手牌交给一名其他角色。', {
          onPass: skillEffect(c.player, a.skillId, options[0]),
        }))
      }
      if (top.suit === 'spade' && effect) offerHairTargets(c, a.skillId, effect, 2)
    },
  })
  register(65, '礼贤', {
    kind: 'reactive',
    events: {
      prepare: (c, id) => people(c).length ? offer(c.player, id, c.player.hand.filter((card) => card.type !== 'basic')
        .flatMap((card) => people(c).map((p) => ({ ...p, cardIds: [card.id] }))), '弃一张非基本牌并令其他角色获得额外回合。') : null,
    },
    hooks: { handLimit: (c, n) => c.player.flags.courtesyLimit === c.state.turn.number ? c.player.maxHp : n },
    resolve(c, a) {
      if (a.value === 'recover') {
        give(c, c.player, c.api.removeCard(c.state.discard, a.cardIds[0]))
        return
      }
      const card = take(c, a.cardIds[0])
      const peer = target(c, a)
      if (!card || !peer?.alive) return
      discard(c, card)
      c.state.turn.skipPlay = true
      c.state.turn.extraTurnId = peer.id
      const cards = c.state.discard.filter(item => item.type === 'basic' && item.suit !== card.suit)
      c.api.queue(c.state, offer(c.player, a.skillId, cards.map(item => ({ value: 'recover', cardIds: [item.id] })),
        '礼贤：可以从弃牌堆获得一张不同花色的基本牌。', { cards }))
      if (peer.role === 'lord' || peer.markers.lord) {
        c.api.draw(c.state, c.player, 1)
        c.player.flags.courtesyLimit = c.state.turn.number
      }
    },
  })
  register(65, '书记', {
    kind: 'reactive',
    events: {
      afterDiscard: (c, id) => offer(c.player, id, c.cards.filter((card) => card.type === 'equipment' && !c.player.disabledSlots.includes(card.slot))
        .map((card) => ({ cardIds: [card.id] })), '可装备刚弃置的一张器材。', { cards: c.cards }),
    },
    resolve(c, a) {
      const card = c.api.removeCard(c.state.discard, a.cardIds[0])
      if (!card) return
      c.api.putEquipment(c.state, c.player, card)
      const cards = c.data.cards.filter(item => item.id !== card.id && item.type === 'equipment' &&
        !c.player.disabledSlots.includes(item.slot) && c.state.discard.some(discard => discard.id === item.id))
      c.api.queue(c.state, offer(c.player, a.skillId, cards.map(item => ({ cardIds: [item.id] })), '书记：可继续装备刚弃置的装备牌。', { cards }))
    },
  })
  register(65, '禅让', {
    kind: 'reactive',
    events: {
      beforeDeath: (c, id) => c.player.role === 'lord' && !c.player.flags.abdicated ?
        offer(c.player, id, people(c), '选择接班角色，并复回一点体力。') : null,
    },
    globalEvents: {
      dying: (c, id) => c.subject.id === c.player.flags.abdicated ?
        skillEffect(c.player, id, { value: 'successor' }, { targetId: c.subject.id }) : null,
    },
    hooks: {
      damageReceived: (c, n) => c.player.flags.abdicated && c.api.player(c.state, c.player.flags.abdicated)?.markers.lord && n >= c.player.hp ? 0 : n,
    },
    resolve(c, a) {
      const p = target(c, a)
      if (!p?.alive) return
      if (a.value === 'successor') {
        p.hp = 1
        delete p.markers.lord
        c.api.loseHp(c.state, c.player, c.player.hp)
      } else {
        c.player.flags.abdicated = p.id
        c.player.hp = 1
        c.api.changeMaxHp(c.state, c.player, -1)
        p.markers.lord = 1
        c.api.changeMaxHp(c.state, p, 1)
        c.api.heal(c.state, p, 1)
      }
    },
  })
  register(66, '得权', {
    kind: 'passive',
    events: { playStart: (c, id) => skillEffect(c.player, id) },
    hooks: {
      damageReceived(c, n) {
        const reserve = stack(c, 'authority')
        if (n <= 0 || reserve.length < n) return n
        for (const card of reserve.slice(0, n)) discard(c, take(c, card.id))
        c.api.queue(c.state, { type: 'skillEvent', name: 'authoritySpent', playerId: c.player.id, amount: n })
        return 0
      },
    },
    resolve(c, a) {
      if (!c.data?.placing) {
        c.api.draw(c.state, c.player, 1)
        const options = c.player.hand.map((card) => ({ cardIds: [card.id] }))
        if (options.length) {
          const data = { placing: true }
          c.api.queue(c.state, offer(c.player, a.skillId, options, '得权：选择一张手牌置为「权」。', {
            ...data, onPass: skillEffect(c.player, a.skillId, options.at(-1), data),
          }))
        }
        return
      }
      const card = take(c, a.cardIds[0])
      if (card) c.player.sideCards.push({ ...card, authority: true, public: true })
    },
  })
  register(66, '权力', {
    kind: 'passive',
    hooks: {
      attackLimit: (c, n) => n + stack(c, 'authority').length,
      handLimit: (c, n) => n + stack(c, 'authority').length,
      drawCount: (c, n) => n + stack(c, 'authority').length,
    },
  })
  register(66, '校长', {
    kind: 'reactive',
    events: {
      authoritySpent: (c, id) => Array.from({ length: c.amount || 1 }, () => headmasterOffer(c, id)).filter(Boolean),
      afterDamage: (c, id) => Array.from({ length: c.amount || 1 }, () => headmasterOffer(c, id)).filter(Boolean),
    },
    resolve(c, a) {
      const { api, state, player, data } = c
      if (a.value === 'equip') {
        const card = api.removeZoneCard(state, player, 'hand', a.cardIds[0])
        if (card) api.putEquipment(state, player, card)
        api.queue(state, headmasterEquipment(c, a.skillId))
        return
      }
      if (a.value === 'donate') {
        const owner = api.player(state, data.ownerId)
        const card = owner?.alive && api.removeZoneCard(state, player, 'equipment', a.cardIds[0])
        if (card) owner.sideCards.push({ ...card, authority: true, public: true })
        return
      }
      if (a.value === 'asked') {
        const options = [{ value: 'extra', label: '再摸一张牌' }, { value: 'readyEquip', label: '直接选择装备' }]
        api.queue(state, offer(player, a.skillId, options, '校长：可额外摸一张，再选择要使用的装备。', {
          onPass: skillEffect(player, a.skillId, { value: 'readyEquip' }),
        }))
        return
      }
      if (a.value === 'extra') {
        api.queue(state, skillEffect(player, a.skillId, { value: 'readyEquip' }))
        api.draw(state, player, 1)
        return
      }
      if (a.value === 'readyEquip') {
        api.queue(state, headmasterEquipment(c, a.skillId))
        return
      }
      const peer = target(c, a)
      if (!peer?.alive) return
      const smaller = api.living(state).some(p => p.equipment.length > peer.equipment.length)
      if (smaller) api.queue(state, skillEffect(peer, a.skillId, { value: 'asked' }))
      else api.queue(state, offer(peer, a.skillId, peer.equipment.map(card => ({ value: 'donate', cardIds: [card.id] })),
        '校长：可将装备区的一张牌交作「权」。', { ownerId: player.id }))
      api.draw(state, peer, 1)
    },
  })
  function headmasterEquipment(c, id) {
    const options = c.player.hand.filter(card => card.type === 'equipment' && !c.player.disabledSlots.includes(card.slot))
      .map(card => ({ value: 'equip', cardIds: [card.id] }))
    return offer(c.player, id, options, '校长：可依次装备任意张手牌中的装备。')
  }

  function headmasterOffer(c, id) {
    return c.player.role === 'lord' || c.player.markers.lord ? offer(c.player, id, people(c), '令一名其他角色摸牌并处理器材。') : null
  }
  register(67, '蝴蝶', {
    kind: 'active',
    actions(c) {
      const { targetSets } = require('./actions')
      const ranks = ['attack', 'fireAttack', 'thunderAttack']
      return c.player.linked ? [] : ranks.flatMap((kind) => SUITS.flatMap((suit) =>
        targetSets(c.state, c.player, { kind, suit, rank: '' }, kind).map((targetIds) => ({ targetIds, value: `${kind}.${suit}` }))))
    },
    responses: c => c.player.linked ? (['dodge', 'counter'].includes(c.pending.kind) ? [{}] : []) :
      c.pending.kind === 'attack' ? ['attack', 'fireAttack', 'thunderAttack'].flatMap(kind =>
        SUITS.map(suit => ({ value: kind + '.' + suit }))) : [],
    resolve(c, a) {
      c.player.linked = !c.player.linked
      if (c.pending) {
        if (!a.value) return true
        const [kind, suit] = a.value.split('.')
        return { kind, card: { kind, suit, rank: null } }
      }
      c.state.turn.attacks++
      c.state.turn.plays++
      const [kind, suit] = a.value.split('.')
      c.api.virtualCard(c.state, c.player, kind, a.targetIds, { card: { kind, suit, rank: '' }, damageBonus: c.player.flags.focus })
      c.player.flags.focus = 0
    },
  })
  register(67, '优秀', {
    kind: 'reactive',
    globalEvents: {
      afterPrepare(c, id) {
        if (!c.player.linked) return null
        const options = c.api.living(c.state).flatMap((peer) => {
          const cards = [...peer.equipment, ...peer.judgment, ...(peer === c.player ? peer.hand : [])]
          const choices = cards.map((card) => ({ targetIds: [peer.id], cardIds: [card.id] }))
          if (peer !== c.player && peer.hand.length) choices.push({ targetIds: [peer.id], value: 'hand' })
          return choices
        })
        return offer(c.player, id, options, '重置自己，选择一张区域内的牌置于牌堆顶。')
      },
    },
    note: '选择其他角色的手牌区时，随机取得一张未公开的手牌。',
    resolve(c, a) {
      const p = target(c, a)
      if (!p?.alive) return
      const cardId = a.cardIds?.[0]
      const card = a.value === 'hand' ? c.api.takeOwnedCard(c.state, p, ['hand']) :
        c.api.removeZoneCard(c.state, p, c.api.findZoneCard(p, cardId), cardId)
      if (!card) return
      c.player.linked = false
      c.state.deck.push(card)
    },
  })
  const experts = FOUR_EXPERTS
  register(68, '四杰', {
    kind: 'passive',
    events: { prepare: (c, id) => skillEffect(c.player, id) },
    resolve(c) {
      const candidates = [...experts]
      const chosen = []
      const count = Math.min(4, Math.max(1, c.player.maxHp - c.player.hp))
      for (let i = 0; i < count; i++) chosen.push(candidates.splice(c.api.random(c.state, candidates.length), 1)[0])
      const alreadyHadObservation = c.player.extraSkills.includes(experts[0])
      grantSkills(c, 'fourExperts', chosen)
      if (alreadyHadObservation && !c.player.extraSkills.includes(experts[0])) {
        c.state.effects = c.state.effects.filter(effect => effect.type !== 'skillOffer' ||
          effect.playerId !== c.player.id || effect.skillId !== experts[0])
      }
      // The prepare event has already been collected. Offer only a newly acquired 绝顶 here.
      if (chosen.includes(experts[0]) && !alreadyHadObservation) {
        c.api.queue(c.state, arrangeDeckOffer(c.state, c.player, experts[0], c.api.living(c.state).length >= 4 ? 5 : 3))
      }
      return chosen.length
    },
  })
  register(68, '教务', {
    kind: 'reactive',
    globalEvents: {
      cardUsed(c, id) {
        if (!isAttack(c.kind) || c.subject === c.player ||
            c.api.distance(c.state, c.player, c.subject) > c.api.attackRange(c.state, c.player)) return null
        const { characters } = require('./catalog')
        const data = { sourceId: c.subject.id, cardId: c.card.id }
        if (characters[c.subject.characterId].nation === 'T') return skillEffect(c.player, id, { value: 'teacher' }, data)
        const options = [...c.subject.hand, ...c.subject.equipment].map((card) => ({ cardIds: [card.id] }))
        const cancel = skillEffect(c.subject, id, { value: 'cancel' }, data)
        return options.length ? offer(c.subject, id, options, '教务：弃一张牌，否则该突袭失效。', { ...data, onPass: cancel }) : cancel
      },
    },
    globalHooks: {
      cancelCard(c, n) {
        if (c.subject.flags.schoolCancel !== c.card.id) return n
        delete c.subject.flags.schoolCancel
        return true
      },
    },
    resolve(c, a) {
      if (a.value === 'teacher') c.api.draw(c.state, c.player, 1)
      else if (a.value === 'cancel') c.player.flags.schoolCancel = c.data.cardId
      else discard(c, take(c, a.cardIds[0]))
    },
    note: '老师的摸牌费用自动支付，学生可选择支付或放弃本次突袭。',
  })
}
