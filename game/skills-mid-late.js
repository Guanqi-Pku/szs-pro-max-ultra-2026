const { cardDefinitions, isAttack } = require('./cards')
const { targetSets } = require('./actions')

function cardsInPlay(player) {
  return [...player.hand, ...player.equipment, ...player.judgment]
}

function take({ state, api }, player, cardId) {
  const zone = player && api.findZoneCard(player, cardId)
  return zone ? api.removeZoneCard(state, player, zone, cardId) : null
}

function cardOptions(cards, value) {
  return cards.map(card => ({ cardIds: [card.id], ...(value === undefined ? {} : { value }) }))
}

function targetOptions(targets, value) {
  return targets.map(target => ({ targetIds: [target.id], ...(value === undefined ? {} : { value }) }))
}

function unused({ player, state }, id) {
  return player.usedSkills[id] !== state.turn.number
}

function mark({ player, state }, id) {
  player.usedSkills[id] = state.turn.number
}

function upcomingCard(state, data) {
  return state.effects.find(effect => effect.type === 'cardPlay' && effect.sourceId === data.sourceId && effect.card.id === data.cardId)
}

function cardGroups(cards, count) {
  if (count === 0) return [{ cardIds: [] }]
  if (count === 1) return cardOptions(cards)
  return cards.flatMap((card, index) => cardGroups(cards.slice(index + 1), count - 1).map(group => ({
    cardIds: [card.id, ...group.cardIds],
  })))
}

module.exports = ({ register, offer, skillEffect }) => {
  register(45, '分贝', {
    kind: 'active',
    actions(context, id) {
      const { api, state, player } = context
      if (!unused(context, id)) return []
      return player.hand.flatMap(card =>
        targetOptions(api.inOrder(state, player.id).filter(target => target.hand.length))
          .map(option => ({ ...option, cardIds: [card.id] })))
    },
    events: {
      playEnd({ player }, id) {
        return player.flags.decibel ? skillEffect(player, id, {}, { step: 'repay' }) : null
      },
      end({ player }, id) {
        return player.flags.decibel ? skillEffect(player, id, {}, { step: 'repay' }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const id = action.skillId
      if (!data) {
        mark(context, id)
        const opponent = api.player(state, action.targetIds[0])
        const options = cardOptions(opponent.hand)
        const duel = { step: 'compare', ownerId: player.id, cardId: action.cardIds[0] }
        api.queue(state, offer(opponent, id, options, '分贝：选择一张手牌拼点。', {
          ...duel, selectFromCurrentHand: true,
          onPass: skillEffect(opponent, id, {}, { ...duel, defaultCompare: true }),
        }))
        return
      }
      if (data.step === 'compare') {
        const owner = api.player(state, data.ownerId)
        if (!owner?.alive || owner.flags.decibel) return
        const first = owner.hand.find(card => card.id === data.cardId)
        const second = data.defaultCompare ? player.hand[0] : player.hand.find(card => card.id === action.cardIds?.[0])
        if (!first || !second) return
        take(context, owner, first.id)
        take(context, player, second.id)
        if (api.rankValue(first) <= api.rankValue(second) && !owner.flipped) api.flip(state, owner)
        api.discard(state, first)
        api.discard(state, second)
        api.gainHandCards(state, owner, ...cardsInPlay(player).map(card => take(context, player, card.id)))
        owner.flags.decibel = player.id
        return
      }
      const target = api.player(state, player.flags.decibel)
      if (data.step === 'repay') {
        if (!target?.alive) {
          delete player.flags.decibel
          return
        }
        const count = Math.max(0, target.hp)
        const available = cardsInPlay(player)
        const repayment = { count, selected: [] }
        api.queue(state, decibelPayment(context, id, repayment, available))
        return
      }
      if (!target?.alive) return
      const selected = [...(data.selected || []), ...(action.cardIds || [])]
      const available = cardsInPlay(player).filter(card => !selected.includes(card.id))
      if (selected.length < data.count && available.length) {
        api.queue(state, decibelPayment(context, id, { ...data, selected }, available))
        return
      }
      delete player.flags.decibel
      const given = selected.map(cardId => take(context, player, cardId)).filter(Boolean)
      api.gainHandCards(state, target, ...given)
      if (given.length < data.count) {
        api.loseHp(state, player, data.count - given.length)
        if (!player.flipped) api.flip(state, player)
      }
    },
  })

  function decibelPayment(c, id, data, available) {
    const options = cardOptions(available)
    const repayment = { ...data, step: 'give' }
    const fallback = skillEffect(c.player, id, options[0] || { cardIds: [] }, repayment)
    return offer(c.player, id, options, '分贝：逐张选择还需偿还的牌。', { ...repayment, onPass: fallback }) || fallback
  }

  function patrolMore(context, id, data) {
    const { api, state } = context
    const inspector = api.player(state, data.inspectorId)
    const target = api.player(state, data.targetId)
    if (!inspector?.alive || !target?.alive) return
    const participant = data.targetChoosing ? target : inspector
    const options = cardOptions(cardsInPlay(participant).filter(card => !data.suits.includes(card.suit)), 'discard')
    const next = skillEffect(inspector, id, {}, { ...data, step: data.targetChoosing ? 'settle' : 'target' })
    api.queue(state, offer(participant, id, options,
      '巡查：可弃一张花色与已弃置的牌不同的牌，或结束你的弃置。', { ...data, step: 'discard', onPass: next }) || next)
  }

  register(45, '巡查', {
    kind: 'active',
    note: '在你的出牌阶段发起。你先弃置牌，随后目标可继续弃置尚未出现的花色。',
    actions(context, id) {
      return unused(context, id) ? targetOptions(context.api.inOrder(context.state, context.player.id)) : []
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const id = action.skillId
      if (!data) {
        mark(context, id)
        const target = api.player(state, action.targetIds[0])
        const patrol = { step: 'start', inspectorId: player.id, targetId: target.id, suits: [], inspectorCount: 0 }
        api.queue(state, offer(player, id, [{ value: 'continue' }], '巡查：你可查看此人的手牌并继续。', {
          ...patrol, privateCards: target.hand,
        }))
        return
      }
      const inspector = api.player(state, data.inspectorId)
      const target = api.player(state, data.targetId)
      if (!inspector?.alive || !target?.alive) return
      if (data.step === 'start') {
        const { privateCards, ...progress } = data
        patrolMore(context, id, progress)
        return
      }
      if (data.step === 'target') {
        patrolMore(context, id, { ...data, targetChoosing: true })
        return
      }
      if (data.step === 'discard') {
        const card = take(context, player, action.cardIds[0])
        if (!card) return
        api.discard(state, card)
        const progress = {
          inspectorId: data.inspectorId, targetId: data.targetId, targetChoosing: data.targetChoosing,
          suits: [...data.suits, card.suit],
          inspectorCount: data.inspectorCount + Number(player.id === inspector.id),
        }
        if (progress.suits.length === 4) api.queue(state, skillEffect(inspector, id, {}, { ...progress, step: 'settle' }))
        else patrolMore(context, id, progress)
        return
      }
      if (data.inspectorCount === 0) api.draw(state, target, data.suits.length + 1)
      if (data.inspectorCount === 1) api.draw(state, target, 1)
      if (data.inspectorCount === 3) api.heal(state, inspector, 1, inspector.id)
      if (data.inspectorCount === 4) api.draw(state, inspector, 4)
    },
  })

  register(46, '任劳', {
    kind: 'passive',
    hooks: { multipleEquipment: () => true },
  })

  register(46, '任怨', {
    kind: 'active',
    note: '翻面装备暂时失效。结束阶段判定成功时保留并翻回正面，失败则弃置。',
    actions({ player, state }) {
      return player.equipment.filter(card => card.slot === 'weapon' && !card.exhausted).flatMap(card =>
        targetSets(state, player, card, 'attack').map(targetIds => ({ cardIds: [card.id], targetIds, value: 'attack' })))
    },
    responses({ player, pending }) {
      return cardOptions(player.equipment.filter(card => !card.exhausted && (
        pending.kind === 'attack' ? card.slot === 'weapon' : ['dodge', 'counter'].includes(pending.kind)
          && ['armor', 'offense', 'defense'].includes(card.slot)
      )), pending.kind)
    },
    events: {
      end({ player }, id) {
        return player.equipment.some(card => card.exhausted) ? skillEffect(player, id, {}, { step: 'refresh' }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player, data, pending } = context
      if (data?.step === 'refresh') {
        api.beginJudgment(state, player, '任怨', skillEffect(player, action.skillId, {}, { step: 'verdict' }))
        return
      }
      if (data?.step === 'verdict') {
        const exhausted = player.equipment.filter(card => card.exhausted)
        if (!data.verdict || api.rankValue(data.verdict) <= 2 * exhausted.length) {
          for (const card of exhausted) api.discard(state, take(context, player, card.id))
        } else {
          for (const card of exhausted) delete card.exhausted
        }
        return
      }
      const card = player.equipment.find(card => card.id === action.cardIds?.[0] && !card.exhausted)
      if (!card) return false
      card.exhausted = true
      if (pending) return action.value
      state.turn.attacks++
      const target = api.player(state, action.targetIds[0])
      const amount = 1 + (player.flags.focus || 0)
      player.flags.focus = 0
      api.virtualAttack(state, player, target, { amount, card })
    },
  })

  register(46, '报酬', {
    kind: 'passive',
    note: '装备牌离开本人区域或被弃置时公开并摸牌。',
    events: {
      handLost({ player, card, api, state }, id) {
        if (card.type !== 'equipment' || api.findZoneCard(player, card.id)) return null
        const play = upcomingCard(state, { sourceId: player.id, cardId: card.id })
        if (cardDefinitions[play?.kind]?.type === 'equipment') return null
        return skillEffect(player, id, {}, { card })
      },
      equipmentLost({ player, card }, id) {
        return skillEffect(player, id, {}, { card })
      },
      cardDiscarded({ player, card }, id) {
        return card.type === 'equipment' && !['hand', 'equipment'].includes(card.fromZone)
          ? skillEffect(player, id, {}, { card }) : null
      },
    },
    resolve({ api, state, player, data }) {
      const card = data.card
      api.log(state, 'skill', player.name + '因报酬展示 ' + card.name + '。', player.id, { card })
      api.draw(state, player, player.equipment.some((item) => item.slot === card.slot) ? 1 : 2)
    },
  })

  register(47, '咆哮', {
    kind: 'passive',
    hooks: { attackLimit: () => Infinity },
  })

  register(47, '愤怒', {
    kind: 'reactive',
    transforms: ({ player, api }, card) => player.flags.awakenedRage && !api.isRed(card) && !isAttack(card.kind) ? ['attack'] : [],
    hooks: {
      ignoreDistance: ({ player, kind }, value) => value || player.flags.awakenedRage && isAttack(kind),
      ignoreArmor: ({ player }, value) => value || Boolean(player.flags.awakenedRage),
    },
    events: {
      hpLost({ player }, id) {
        return player.hp <= 2 && !player.flags.awakenedRage
          ? offer(player, id, [{ value: 'awaken' }], '愤怒：降低 1 点体力上限后觉醒。') : null
      },
    },
    resolve({ api, state, player }) {
      api.changeMaxHp(state, player, -1)
      player.flags.awakenedRage = true
    },
  })

  register(48, '英姿', {
    kind: 'passive',
    hooks: { drawCount: (_, amount) => amount + 1 },
  })

  register(48, '名医', {
    kind: 'reactive',
    globalEvents: {
      afterDamage({ player, subject }, id) {
        return offer(player, id, cardOptions(cardsInPlay(player)), '名医：可弃一张牌，为 ' + subject.name + ' 进行判定。', {
          targetId: subject.id,
        })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const target = api.player(state, data.targetId)
      if (action.value !== 'verdict') {
        const cost = take(context, player, action.cardIds[0])
        if (!cost) return
        api.discard(state, cost)
        api.beginJudgment(state, player, '名医', skillEffect(player, action.skillId, { value: 'verdict' }, data))
        return
      }
      if (data.verdict && api.isRed(data.verdict)) api.heal(state, target, 1, player.id)
      else if (data.verdict) {
        api.draw(state, player, 1)
        api.draw(state, target, 1)
      }
    },
  })

  register(49, '夺旗', {
    kind: 'reactive',
    globalEvents: {
      cardUsed({ player, subject, card, kind, effect }, id) {
        if (subject.id === player.id || cardDefinitions[kind]?.type !== 'trick' || effect?.virtual && !effect.physicalCard) return null
        const costs = player.hand.filter(entry => entry.suit === card.suit)
        return offer(player, id, [...cardOptions(costs, 'obtain'), ...cardOptions(costs, 'top')],
          '夺旗：可弃一张同花色手牌，截得该计策或将它放回牌堆顶。', { sourceId: subject.id, cardId: card.id })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (action.value === 'drawBottom') {
        api.draw(state, player, 1, true)
        return
      }
      const effect = upcomingCard(state, data)
      const cost = player.hand.find(card => card.id === action.cardIds?.[0])
      if (!effect || effect.virtual && !effect.physicalCard || !cost) return
      state.effects.splice(state.effects.indexOf(effect), 1)
      api.discard(state, take(context, player, cost.id))
      if (action.value === 'obtain') api.gainHandCards(state, player, effect.card)
      else state.deck.push(effect.card)
      if (player.flags.flagCapture && player.flags.flagCapture !== action.value) {
        api.queue(state, offer(player, action.skillId, [{ value: 'drawBottom', label: '夺旗：从牌堆底摸一张牌' }], '夺旗：方式与上次不同，可从牌堆底摸一张牌。'))
      }
      player.flags.flagCapture = action.value
    },
  })

  register(49, '校长', {
    kind: 'active',
    actions({ api, state, player }) {
      return player.flags.principalUsed ? [] : targetOptions(api.inOrder(state, player.id))
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (!data?.targetId) {
        const target = api.player(state, action.targetIds[0])
        player.flags.principalUsed = true
        api.queue(state, offer(player, action.skillId, [{ value: 'gain' }, { value: 'lose' }],
          '校长：查看身份后，同时增加或减少你与该角色的体力上限。', {
            targetId: target.id, privateRole: target.role,
          }))
        return
      }
      const target = api.player(state, data.targetId)
      const amount = action.value === 'gain' ? 1 : -1
      api.changeMaxHp(state, target, amount)
      api.changeMaxHp(state, player, amount)
    },
  })

  register(50, '傲谦', {
    kind: 'reactive',
    globalEvents: {
      cardUsed({ player, subject, card, targets }, id) {
        const eligible = targets.includes(player.id) || subject.id === player.id && targets.length
        return eligible && card.suit && !player.sideCards.some(entry => entry.arrogance && entry.suit === card.suit)
          ? offer(player, id, [{ value: 'capture' }], '傲谦：停止该牌结算，并将它置于角色旁。', {
            sourceId: subject.id, cardId: card.id,
          }) : null
      },
    },
    events: {
      afterDealtDamage(context, id) {
        const { api, state, player, target } = context
        if (state.turn.playerId !== player.id || state.turn.phase !== 'play' || !unused(context, id)) return null
        const count = player.sideCards.filter(card => card.arrogance).length
        const cards = cardsInPlay(player)
        const options = Array.from({ length: Math.min(count, cards.length) }, (_, index) => cardGroups(cards, index + 1)).flat()
        return offer(player, id, options, '傲谦：可弃置牌并展示等量牌后，选择发动傲或谦。', { targetId: target.id })
      },
    },
    hooks: {
      handLimit: ({ state, player }, amount) => player.flags.modesty?.turn === state.turn.number
        ? amount + player.flags.modesty.count : amount,
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (action.value === 'capture') {
        const effect = upcomingCard(state, data)
        if (!effect || effect.virtual) return
        state.effects.splice(state.effects.indexOf(effect), 1)
        player.sideCards.push({ ...effect.card, arrogance: true })
        return
      }
      const target = api.player(state, data.targetId)
      if (!target?.alive) return
      if (!data.step) {
        mark(context, action.skillId)
        const costs = action.cardIds.map(cardId => take(context, player, cardId)).filter(Boolean)
        for (const card of costs) api.discard(state, card)
        const revealed = costs.map(() => api.takeTop(state)).filter(Boolean)
        for (const card of revealed) {
          api.log(state, 'reveal', player.name + '为傲谦展示 ' + card.name + '。', player.id, { card })
          api.discard(state, card)
        }
        const suits = revealed.map(card => card.suit)
        const split = { ...data, step: 'split', suits }
        api.queue(state, offer(player, action.skillId, [{ value: 'pride' }, { value: 'modesty' }],
          '傲谦：弃置所有「傲」并造成伤害，或取得所有「谦」并摸牌。', split))
        return
      }
      if (data.step === 'share') {
        api.draw(state, target, data.count)
        return
      }
      const pride = action.value === 'pride'
      const matches = player.sideCards.filter(card => card.arrogance && data.suits.includes(card.suit) === pride)
      for (const card of matches) {
        take(context, player, card.id)
        delete card.arrogance
        if (pride) api.discard(state, card)
      }
      if (pride) api.damage(state, target, matches.length, player.id)
      else {
        api.gainHandCards(state, player, ...matches)
        api.draw(state, player, matches.length)
        player.flags.modesty = { turn: state.turn.number, count: matches.length }
        if (matches.length) api.queue(state, offer(player, action.skillId, [{ value: 'share' }],
          '傲谦：是否也让目标摸等量牌？', { ...data, step: 'share', count: matches.length }))
      }
    },
  })

  register(51, '震慑', {
    kind: 'active',
    actions({ api, state, player }) {
      const groups = Object.values(Object.groupBy(cardsInPlay(player), card => card.suit))
        .flatMap(cards => [1, 2, 3].flatMap(count => count <= cards.length ? cardGroups(cards, count) : []))
      return targetOptions(api.inOrder(state, player.id)).flatMap(target =>
        [{ ...target, cardIds: [] }, ...groups.map(group => ({ ...target, ...group }))])
    },
    resolve(context, action) {
      const { api, state, player } = context
      const ids = action.cardIds || []
      for (const cardId of ids) api.discard(state, take(context, player, cardId))
      const target = api.player(state, action.targetIds[0])
      api.flip(state, target)
      if (ids.length < 3) api.loseHp(state, player, 3 - ids.length)
    },
  })

  register(51, '冷漠', {
    kind: 'passive',
    globalEvents: {
      cardUsed({ player, subject, card, targets }, id) {
        return targets.length === 1 && targets[0] === player.id && card.suit
          ? skillEffect(player, id, {}, { sourceId: subject.id, cardId: card.id }) : null
      },
    },
    resolve({ api, state, player, data }, action) {
      const effect = upcomingCard(state, data)
      if (!effect) return
      if (action.value !== 'verdict') {
        const source = api.player(state, effect.sourceId)
        api.beginJudgment(state, source, '冷漠', skillEffect(player, action.skillId, { value: 'verdict' }, data))
        return
      }
      if (data.verdict && api.isRed(data.verdict) !== api.isRed(effect.card)) {
        state.effects.splice(state.effects.indexOf(effect), 1)
        if (!effect.virtual) api.discard(state, effect.card, { discarded: false })
      }
    },
  })

  register(52, '阴间', {
    kind: 'passive',
    hooks: {
      handLimit: ({ player }, amount) => amount + Number((player.flags.afterlife || 0) > 0),
      drawCount: ({ player }, amount) => amount + Number((player.flags.afterlife || 0) >= 2),
    },
    events: {
      beforeDeath({ player }, id) {
        return (player.flags.afterlife || 0) < 2 ? skillEffect(player, id) : null
      },
    },
    resolve(context) {
      const { player, state, api } = context
      player.flags.afterlife = (player.flags.afterlife || 0) + 1
      for (const card of player.hand.slice(4)) api.discard(state, take(context, player, card.id))
      api.changeMaxHp(state, player, 1)
      player.hp = 1
      api.log(state, 'skill', player.name + '发动阴间，复活并将体力上限增加 1。', player.id)
    },
  })

  register(52, '怒进', {
    kind: 'active',
    note: '原文引用标准黄盖苦肉：先失去 1 点体力，仍存活则摸两张牌。',
    actions: () => [{ value: 'draw' }],
    resolve({ api, state, player }, action) {
      if (action.value === 'afterCost') api.draw(state, player, 2)
      else {
        api.queue(state, skillEffect(player, action.skillId, { value: 'afterCost' }))
        api.loseHp(state, player, 1)
      }
    },
  })

  register(53, '苟', {
    kind: 'reactive',
    transforms: ({ api, state, player }, card) => state.turn.playerId !== player.id && api.isRed(card) && card.kind !== 'heal'
      ? ['heal'] : [],
    onConversion({ api, state, player, pending }, action) {
      if (action.as === 'heal' && pending?.targetId !== player.id) {
        api.queue(state, skillEffect(player, action.skillId, {}, { step: 'ask', targetId: pending?.targetId }))
      }
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data.step === 'ask') {
        const target = api.player(state, data.targetId)
        if (!target?.alive || target.hp <= 0 || target.usedSkills[action.skillId] === state.turn.number) return
        api.queue(state, offer(target, action.skillId, cardOptions(cardsInPlay(target)),
          '苟：你已获救，可答谢一张牌。', { step: 'give', rescuerId: player.id }))
        return
      }
      const rescuer = api.player(state, data.rescuerId)
      const card = take(context, player, action.cardIds[0])
      if (card && rescuer?.alive) {
        api.gainHandCards(state, rescuer, card)
        if (state.turn.playerId === player.id) mark(context, action.skillId)
      }
    },
  })

  register(53, '奶', {
    kind: 'active',
    actions(context, id) {
      const { api, state, player } = context
      if (!unused(context, id)) return []
      return player.hand.flatMap(card => targetOptions(api.living(state).filter(target => target.hp < target.maxHp))
        .map(option => ({ ...option, cardIds: [card.id] })))
    },
    resolve(context, action) {
      const { api, state, player } = context
      const card = take(context, player, action.cardIds[0])
      const target = api.player(state, action.targetIds[0])
      api.discard(state, card)
      api.heal(state, target, 1, player.id)
      if (api.isRed(card)) {
        mark(context, action.skillId)
        api.draw(state, player, 1)
      }
    },
  })

  register(54, '跑步', {
    kind: 'passive',
    events: {
      handLost({ player }, id) {
        return player.hand.length ? null : skillEffect(player, id)
      },
    },
    resolve({ api, state, player }) {
      if (player.hand.length) return
      const cards = api.draw(state, player, player.maxHp)
      if (cards.length) api.flip(state, player)
    },
  })

  function lureOffer(c, id, actor, data) {
    const options = cardOptions(actor.hand.filter(card => !data.selected.includes(card.id)), 'discard')
    const fallback = skillEffect(actor, id, options[0] || { value: 'discard' }, data)
    return offer(actor, id, options, '引诱：请选择剩余 ' + (data.count - data.selected.length) + ' 张弃牌。', {
      ...data, onPass: fallback,
    }) || fallback
  }

  register(54, '引诱', {
    kind: 'reactive',
    responses({ player, pending }) {
      if (pending.kind !== 'dodge' || !player.flipped) return []
      return Array.from({ length: player.hand.length + 1 }, (_, n) => ({ value: 'count:' + n, label: '引诱：弃 ' + n + ' 张牌' }))
    },
    resolve(c, a) {
      const { api, state, player, pending, data } = c
      const id = a.skillId
      if (data?.step === 'discard') {
        const selected = [...(data.selected || []), ...(a.cardIds || [])]
        if (selected.length < data.count && player.hand.some(card => !selected.includes(card.id))) {
          api.queue(state, lureOffer(c, id, player, { ...data, selected }))
          return
        }
        const given = selected.map(cardId => take(c, player, cardId)).filter(Boolean)
        if (!data.sourcePayment) {
          const source = api.player(state, data.sourceId)
          const count = Math.min(given.length, source?.hand.length || 0)
          if (source?.alive && count) api.queue(state, lureOffer(c, id, source, { step: 'discard', count, selected: [], sourcePayment: true }))
        }
        for (const card of given) api.discard(state, card)
        return
      }
      const count = Number(a.value?.slice(6) || 0)
      api.flip(state, player)
      if (count) api.queue(state, lureOffer(c, id, player, { step: 'discard', count, selected: [], sourceId: pending.sourceId }))
      return 'dodge'
    },
  })

  register(55, '火候', {
    kind: 'passive',
    globalEvents: {
      beforeDamage({ source, target, player, effect }, id) {
        const count = Number(source?.id === player.id) + Number(target.id === player.id)
        return count ? skillEffect(player, id, { value: 'judge' }, { damageId: effect.damageId, count }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const effect = api.pendingDamage(state, data.damageId)
      if (!effect) return
      if (action.value === 'verdict') {
        if (data.verdict) effect.amount += api.isRed(data.verdict) ? -1 : 1
        if (data.count > 0) api.queue(state, skillEffect(player, action.skillId, { value: 'judge' }, data))
        if (player.sideCards.filter(card => card.poison).length < 3) {
          api.queue(state, offer(player, 'hero_055:下毒', [{ value: 'prepare' }], '此次火候已结算，是否发动下毒？'))
        }
        return
      }
      if (data.count > 0) api.beginJudgment(state, player, '火候', skillEffect(player, action.skillId, { value: 'verdict' },
        { damageId: data.damageId, count: data.count - 1 }))
    },
  })

  register(55, '下毒', {
    kind: 'reactive',
    events: {
      prepare({ player }, id) {
        const poison = player.sideCards.filter(card => card.poison)
        return poison.length ? skillEffect(player, id, {}, { step: 'settle' }) : null
      },
    },
    globalEvents: {
      prepare({ player, subject }, id) {
        return subject.id !== player.id && subject.sideCards.some(card => card.poison)
          ? skillEffect(subject, id, {}, { step: 'settle' }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data?.step === 'settle') {
        for (const card of player.sideCards.filter(card => card.poison)) {
          take(context, player, card.id)
          delete card.poison
          delete card.hidden
          api.log(state, 'skill', player.name + '翻开一张毒。', player.id, { card })
          if (api.isRed(card)) api.heal(state, player, 1)
          else api.damage(state, player, 1, null)
          api.discard(state, card)
        }
        return
      }
      if (action.value === 'prepare') {
        const known = api.takeTop(state)
        const unknown = api.takeTop(state)
        if (unknown) player.sideCards.push({ ...unknown, poison: true, hidden: true })
        if (!known) return
        player.flags.knownPoison = known
        const options = [{ value: 'keep' }, ...targetOptions(api.inOrder(state, player.id), 'poison')]
        api.queue(state, offer(player, action.skillId, options, '下毒：获得已看牌，或作为毒置于另一名角色旁。', {
          privateCards: [known], step: 'deliver',
        }), skillEffect(player, action.skillId, { value: 'keep' }, { step: 'deliver' }))
        return
      }
      const card = player.flags.knownPoison
      if (!card) return
      delete player.flags.knownPoison
      if (action.value === 'keep') api.gainHandCards(state, player, card)
      else api.player(state, action.targetIds[0]).sideCards.push({ ...card, poison: true, hidden: true })
    },
  })
}
