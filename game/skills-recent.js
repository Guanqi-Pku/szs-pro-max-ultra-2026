const { SUITS, cardDefinitions, isAttack, isRed, rankValue } = require('./cards')

module.exports = ({ register, offer, skillEffect }) => {
  const others = (c) => c.api.inOrder(c.state, c.player.id)
  const people = (c, test = () => true) => others(c).filter(test).map((p) => ({ targetIds: [p.id] }))
  const target = (c, a) => c.api.player(c.state, a.targetIds?.[0] || c.data?.targetId)
  const ready = (c, id) => c.player.usedSkills[id] !== c.state.turn.number
  const use = (c, id) => { c.player.usedSkills[id] = c.state.turn.number }
  const take = (c, id) => c.api.removeZoneCard(c.state, c.player, c.api.findZoneCard(c.player, id), id)
  const discard = (c, card) => c.api.discard(c.state, card)
  const give = (p, card) => { if (card && p?.alive) p.hand.push(card) }
  const judges = (c, name) => c.api.judge(c.state, c.player, name)
  const stack = (c, flag) => c.player.sideCards.filter((card) => card[flag])

  register(56, '蛰伏', {
    kind: 'reactive',
    responses: (c) => !c.player.flags.awoken && !c.player.flipped && c.player.id !== c.state.turn.playerId &&
      ['attack', 'dodge'].includes(c.pending.kind) ? [{}] : [],
    resolve(c) { c.api.flip(c.state, c.player); return true },
  })
  register(56, '隐忍', {
    kind: 'passive',
    note: '阶段外翻面时失牌或失血将藏牌；觉醒后先自动取回，额外分发可手动处理。',
    events: {
      handLost: (c, id) => !c.player.flags.awoken && c.player.flipped && c.player.id !== c.state.turn.playerId ?
        skillEffect(c.player, id, { value: 'store' }, { amount: 1 }) : null,
      hpLost: (c, id) => !c.player.flags.awoken && c.player.flipped && c.player.id !== c.state.turn.playerId ?
        skillEffect(c.player, id, { value: 'store' }, { amount: c.amount }) : null,
      dying: (c, id) => !c.player.flags.awoken ? skillEffect(c.player, id, { value: 'awake' }) : null,
    },
    hooks: { handLimit: (c, n) => c.player.flags.awoken && c.state.turn.attacks === 0 ? Math.max(n, c.player.hand.length) : n },
    resolve(c, a) {
      if (a.value === 'awake') {
        c.player.flags.awoken = true
        c.player.disabledSkills.push('hero_056:蛰伏')
        c.api.changeMaxHp(c.state, c.player, -1)
        c.player.hp = 1
        for (const entry of stack(c, 'hiddenEndurance')) {
          const card = take(c, entry.id)
          delete card.hiddenEndurance
          give(c.player, card)
        }
      } else if (!c.player.flags.awoken) {
        for (let i = 0; i < c.data.amount; i++) {
          const card = c.api.takeTop(c.state)
          if (card) c.player.sideCards.push({ ...card, hiddenEndurance: true })
        }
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
    note: '当前自动支持主动出牌的质疑轮次，回合外声明仍由房主裁定。',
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
        const bluff = { card: take(c, a.cardIds[0]), kind: a.value, sourceId: player.id, targets: a.targetIds, order: others(c).map((p) => p.id) }
        if (!bluff.card) return
        api.log(state, 'skill', `${player.name}声明一张${cardDefinitions[bluff.kind].name}。`, player.id)
        nextBluff(c, a.skillId, bluff)
        return
      }
      const { bluff } = c.data
      if (a.value === 'continue') { nextBluff(c, a.skillId, bluff); return }
      api.log(state, 'reveal', `质疑翻开了${bluff.card.name}。`, player.id, { card: bluff.card })
      if (bluff.kind === bluff.card.kind) {
        resolveBluff(c, bluff)
        api.loseHp(state, player, 1)
      } else {
        discard(c, bluff.card)
        api.draw(state, player, 1)
      }
    },
  })
  function nextBluff(c, id, bluff) {
    const next = bluff.order.shift()
    const peer = c.api.player(c.state, next)
    if (!next) { resolveBluff(c, bluff); return }
    if (!peer?.alive) { nextBluff(c, id, bluff); return }
    const host = c.api.player(c.state, bluff.sourceId)
    c.api.queue(c.state, offer(peer, id, [{ value: 'challenge' }], `是否质疑${host.name}声明的${cardDefinitions[bluff.kind].name}？`,
      { bluff, onPass: skillEffect(host, id, { value: 'continue' }, { bluff }) }))
  }
  function resolveBluff(c, bluff) {
    if (isAttack(bluff.kind)) c.state.turn.attacks++
    c.state.turn.plays++
    const bonus = isAttack(bluff.kind) && c.api.player(c.state, bluff.sourceId)?.flags.focus || 0
    if (bonus) c.api.player(c.state, bluff.sourceId).flags.focus = 0
    c.api.virtualCard(c.state, c.api.player(c.state, bluff.sourceId), bluff.kind, bluff.targets, { card: bluff.card, damageBonus: bonus })
    discard(c, bluff.card)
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
  register(58, '僵尸', {
    kind: 'passive',
    note: '出牌、应答须支付另一张牌，优先消耗同花色舞伴并自动补一张手牌。',
    hooks: {
      canPlay: (c, n) => n && c.player.hand.length + stack(c, 'dancer').length >= 2,
      canRespond: (c, n) => n && c.player.hand.length + stack(c, 'dancer').length >= 2,
    },
    events: {
      cardUsed: (c, id) => skillEffect(c.player, id, {}, { suit: c.card.suit }),
      cardResponded: (c, id) => skillEffect(c.player, id, {}, { suit: c.card.suit }),
    },
    resolve(c) {
      const dancers = stack(c, 'dancer')
      const same = dancers.find((card) => card.suit === c.data.suit)
      const card = same || dancers[0] || c.player.hand[0]
      if (card) discard(c, take(c, card.id))
      if (same) c.api.draw(c.state, c.player, 1)
    },
  })
  register(59, '出题', {
    kind: 'reactive',
    globalEvents: {
      beforeTarget(c, id) {
        if (c.source?.id !== c.player.id || !isAttack(c.kind) || !c.card?.suit || c.subject.hand.length > c.player.hand.length) return null
        const options = c.subject.hand.filter((card) => card.suit === c.card.suit).map((card) => ({ cardIds: [card.id] }))
        const failure = skillEffect(c.player, id, { value: 'failed' }, { targetId: c.subject.id, usedCardId: c.card.id })
        return options.length ? offer(c.subject, id, options, '展示一张同花色手牌，否则此突袭不可闪身且伤害加一。',
          { onPass: failure }) : failure
      },
    },
    hooks: {
      forceHit: (c, n) => Boolean(c.player.flags.popQuiz?.[c.target.id] === c.card?.id && c.card?.id) || n,
      damageDealt(c, n) {
        if (!c.card?.id || c.player.flags.popQuiz?.[c.target.id] !== c.card.id) return n
        delete c.player.flags.popQuiz[c.target.id]
        return n + 1
      },
    },
    note: '突袭的亮牌应答和加伤已自动化，其他类型规定可手动裁定。',
    resolve(c, a) {
      if (a.value === 'failed') {
        const quiz = c.player.flags.popQuiz ||= {}
        quiz[c.data.targetId] = c.data.usedCardId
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
    note: '牺牲体力上限的形态用于应答，另一形态在自己回合丢两张手牌回复体力。',
    responses: (c) => c.player.flags.fit && !c.player.flags.kick && c.player.maxHp > 1 ? [{}] : [],
    actions: (c) => c.player.flags.fit && c.player.flags.kick ? c.player.hand.flatMap((card, i) =>
      c.player.hand.slice(i + 1).map((second) => ({ cardIds: [card.id, second.id] }))) : [],
    resolve(c, a) {
      if (c.pending) {
        c.player.flags.kick = true
        c.api.changeMaxHp(c.state, c.player, -1)
        return true
      }
      for (const id of a.cardIds) discard(c, take(c, id))
      c.player.flags.kick = false
      c.api.heal(c.state, c.player, 1)
    },
  })
  register(60, '围攻', {
    kind: 'reactive',
    events: {
      afterDealtDamage: (c, id) => c.player.flags.fit && c.target !== c.player && c.target.hp > 0 ?
        offer(c.target, id, [{ value: 'protect' }, { value: 'punish' }], '选择让进攻者增加体力上限，或令他失去体力。', { targetId: c.player.id }) : null,
    },
    hooks: {
      forceHit: (c, n) => c.player.flags.siege?.target === c.target.id && c.player.flags.siege.turn === c.state.turn.number || n,
      canPlay: (c, n) => n,
      immuneTarget: (c, n) => c.player.flags.siegeShield?.from === c.source?.id && c.player.flags.siegeShield.turn === c.state.turn.number || n,
    },
    note: '本回合对单体牌的免疫及突袭不可响应自动生效。',
    resolve(c, a) {
      const p = target(c, a)
      if (!p?.alive) return
      if (a.value === 'protect') {
        c.api.changeMaxHp(c.state, p, 1)
        c.player.flags.siegeShield = { from: p.id, turn: c.state.turn.number }
      } else {
        c.api.loseHp(c.state, p, 1)
        p.flags.siege = { target: c.player.id, turn: c.state.turn.number }
      }
    },
  })
  register(61, '脊梁', {
    kind: 'passive',
    events: {
      handLost: (c, id) => c.state.turn.playerId !== c.player.id ?
        skillEffect(c.player, id, {}, { suit: c.card.suit }) : null,
    },
    note: '原文将颜色和花色混写，按判定牌与失去牌的颜色一致解释。',
    resolve(c) {
      const card = judges(c, '脊梁')
      if (card && isRed(card) === isRed({ suit: c.data.suit })) give(c.player, card)
      else discard(c, card)
    },
  })
  function brilliant(c, id) {
    if (![2, 3].includes(c.player.hand.length) || !ready(c, id)) return null
    const options = c.player.hand.length === 3 ? [] : people(c)
    const cards = c.player.hand.map((card) => ({ cardIds: [card.id] }))
    return offer(c.player, id, options.length ? options.flatMap((p) => cards.map((card) => ({ ...p, ...card }))) : cards,
      '杰青：选择一张牌弃置。')
  }
  register(61, '杰青', {
    kind: 'reactive',
    events: { handLost: brilliant, handGained: brilliant },
    note: '首个达到指定手牌数的事件可发动一次，避免同一批次连续出牌反复触发。',
    resolve(c, a) {
      use(c, a.skillId)
      const p = target(c, a)
      const card = take(c, a.cardIds[0])
      if (card && p) {
        c.api.log(c.state, 'reveal', `${c.player.name}展示了手牌。`, c.player.id, { cards: [card, ...c.player.hand] })
        if (isRed(card)) discard(c, c.api.takeOwnedCard(c.state, p))
        else c.api.damage(c.state, p, 1, c.player.id)
      }
      discard(c, card)
    },
  })
  register(62, '干扰', {
    kind: 'reactive',
    globalEvents: {
      handGained(c, id) {
        if (c.subject === c.player || !c.subject.hand.length || c.state.turn.phase === 'draw' ||
          c.player.flags.interference?.[c.subject.id] === c.state.turn.round) return null
        return offer(c.player, id, [{ value: 'take' }, ...people(c, (p) => p !== c.subject)], '获得其一张牌，可交给另一名角色。',
          { fromId: c.subject.id })
      },
    },
    resolve(c, a) {
      const from = c.api.player(c.state, c.data.fromId)
      const to = target(c, a) || c.player
      const used = c.player.flags.interference ||= {}
      used[from.id] = c.state.turn.round
      give(to, c.api.takeOwnedCard(c.state, from, ['hand']))
    },
  })
  register(62, '锻炼', {
    kind: 'reactive',
    globalEvents: {
      prepare: (c, id) => c.player !== c.subject ? offer(c.player, id, c.player.hand.map((card) => ({ cardIds: [card.id] })),
        '交给当前角色一张牌并要求其完成出牌目标。', { targetId: c.subject.id }) : null,
      end: (c, id) => c.subject.flags.training?.turn === c.state.turn.number && c.state.turn.plays >= c.subject.flags.training.goal ?
        skillEffect(c.player, id, { value: 'finished' }, { targetId: c.subject.id }) : null,
    },
    resolve(c, a) {
      const p = target(c, a)
      if (!p?.alive) return
      if (a.value === 'finished') c.api.draw(c.state, p, 1)
      else {
        give(p, take(c, a.cardIds[0]))
        p.flags.training = { turn: c.state.turn.number, goal: p.hp }
      }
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
      prepare: (c, id) => skillEffect(c.player, id, { value: 'grow' }),
      handLost: (c, id) => !c.player.hand.length ? skillEffect(c.player, id, { value: 'shed' }) : null,
    },
    hooks: { immuneTarget: (c, n) => !c.player.hand.length && (isAttack(c.kind) || c.kind === 'duel') || n },
    resolve(c, a) {
      if (a.value === 'shed') {
        if (c.player.hand.length) return
        for (const card of stack(c, 'hair')) discard(c, take(c, card.id))
        return
      }
      const card = judges(c, '生发')
      if (!card) return
      const count = rankValue(card)
      discard(c, card)
      for (let i = 0; i < count; i++) {
        const next = c.api.takeTop(c.state)
        if (next) c.player.sideCards.push({ ...next, hair: true })
      }
      updateHair(c)
    },
  })
  function updateHair(c) {
    const pile = stack(c, 'hair')
    for (const card of pile) card.public = false
    if (pile.length) pile.at(-1).public = true
  }
  register(64, '变换', {
    kind: 'passive',
    note: '自动结算发型牌的移去、摸牌、梅花免响应/次数及黑桃额外突袭目标。红桃与方块的自选交易可手动处理。',
    events: { cardUsed: (c, id) => stack(c, 'hair').length ? skillEffect(c.player, id, {}, { suit: c.card.suit, cardId: c.card.id }) : null },
    hooks: {
      countAttack: (c, n) => stack(c, 'hair').at(-1)?.suit === 'club' ? false : n,
      attackLimit: (c, n) => stack(c, 'hair').at(-1)?.suit === 'club' ? 100 : n,
      attackTargetCount: (c, n) => stack(c, 'hair').at(-1)?.suit === 'spade' ? 2 : n,
      forceHit: (c, n) => c.player.flags.hairUnopposed === c.card?.id || n,
      cannotCounter: (c, n) => c.player.flags.hairUnopposed === c.card?.id || n,
    },
    resolve(c) {
      const top = stack(c, 'hair').at(-1)
      if (!top) return
      c.player.flags.hairUnopposed = top.suit === 'club' ? c.data.cardId : null
      discard(c, take(c, top.id))
      updateHair(c)
      if (c.data.suit === top.suit) c.api.draw(c.state, c.player, 1)
      if (!stack(c, 'hair').length) for (const card of [...c.player.hand]) discard(c, take(c, card.id))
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
      const card = take(c, a.cardIds[0])
      const peer = target(c, a)
      if (!card || !peer?.alive) return
      discard(c, card)
      c.state.turn.skipPlay = true
      c.state.turn.extraTurnId = peer.id
      const chosen = c.state.discard.find((item) => item.type === 'basic' && item.suit !== card.suit)
      if (chosen) give(c.player, c.api.removeCard(c.state.discard, chosen.id))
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
      if (card) c.api.putEquipment(c.state, c.player, card)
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
        c.api.queue(c.state, { type: 'skillEvent', name: 'authoritySpent', playerId: c.player.id })
        return 0
      },
    },
    resolve(c) {
      c.api.draw(c.state, c.player, 1)
      const card = c.player.hand.at(-1)
      if (card) c.player.sideCards.push({ ...take(c, card.id), authority: true, public: true })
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
      authoritySpent: headmasterOffer,
      afterDamage: headmasterOffer,
    },
    resolve(c, a) {
      const peer = target(c, a)
      if (!peer?.alive) return
      const smaller = c.api.living(c.state).some((p) => p.equipment.length > peer.equipment.length)
      c.api.draw(c.state, peer, smaller ? 2 : 1)
      if (smaller) {
        const item = peer.hand.find((card) => card.type === 'equipment' && !peer.disabledSlots.includes(card.slot))
        if (item) c.api.putEquipment(c.state, peer, c.api.removeZoneCard(c.state, peer, 'hand', item.id))
      } else {
        const item = peer.equipment[0]
        if (item) c.player.sideCards.push({ ...c.api.removeZoneCard(c.state, peer, 'equipment', item.id), authority: true, public: true })
      }
    },
    note: '目标获得装备或上交第一张可用器材，自动选择。',
  })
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
    responses: (c) => c.player.linked ? (['dodge', 'counter'].includes(c.pending.kind) ? [{}] : []) :
      (c.pending.kind === 'attack' ? [{}] : []),
    resolve(c, a) {
      c.player.linked = !c.player.linked
      if (c.pending) return true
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
      afterJudgment: (c, id) => c.player.linked ? offer(c.player, id, people(c, (p) => c.api.ownedCount(p) > 0),
        '重置自己，将所选角色的一张牌置顶。') : null,
    },
    note: '目标的牌从可选区域随机选出。',
    resolve(c, a) {
      const p = target(c, a)
      if (!p?.alive) return
      c.player.linked = false
      const card = c.api.takeOwnedCard(c.state, p)
      if (card) c.state.deck.push(card)
    },
  })
  const experts = ['hero_008:绝顶', 'hero_034:极限', 'hero_061:杰青', 'hero_005:收大小本']
  register(68, '四杰', {
    kind: 'passive',
    events: { prepare: (c, id) => skillEffect(c.player, id) },
    resolve(c) {
      c.player.extraSkills = c.player.extraSkills.filter((id) => !experts.includes(id))
      const candidates = [...experts]
      const count = Math.min(4, Math.max(1, c.player.maxHp - c.player.hp))
      for (let i = 0; i < count; i++) c.player.extraSkills.push(candidates.splice(c.api.random(c.state, candidates.length), 1)[0])
      const context = { ...c, data: {} }
      // A newly granted preparation skill takes effect during this same start phase.
      if (c.player.extraSkills.includes(experts[0])) {
        const cards = c.state.deck.slice(-(c.api.living(c.state).length >= 4 ? 5 : 3)).reverse()
        c.api.queue(c.state, offer(c.player, experts[0], cards.map((card) => ({ cardIds: [card.id] })), '绝顶：决定下一张牌。', { cards }))
      }
      return context.player.extraSkills.length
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
        const options = c.subject.hand.map((card) => ({ cardIds: [card.id] }))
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
