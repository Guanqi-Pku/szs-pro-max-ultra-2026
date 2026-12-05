const { cardDefinitions, isAttack } = require('./cards')

function ownedCards(player) {
  return ['hand', 'equipment', 'judgment'].flatMap(zone => player[zone])
}

function takeCard(context, player, id) {
  const zone = context.api.findZoneCard(player, id)
  return zone && context.api.removeZoneCard(context.state, player, zone, id)
}

function playPhaseKey({ state: { turn } }) {
  return `${turn.number}:${turn.playPhaseNumber || 1}`
}

function unusedInPlayPhase(context, key) {
  const { turn } = context.state
  const used = context.player.usedSkills[key]
  if (used === turn.number) return (turn.playPhaseNumber || 1) > 1
  return used !== playPhaseKey(context)
}

function markUsedInPlayPhase(context, key) {
  context.player.usedSkills[key] = playPhaseKey(context)
}

function logSkill({ api, state, player }, message, targetId) {
  api.log(state, 'skill', message, player.id, { targetId })
}

function inRange({ api, state }, source, target) {
  return api.distance(state, source, target) <= api.attackRange(state, source)
}

function isStudent(player) {
  return require('./catalog').characters[player.characterId]?.nation === 'S'
}

function targetOptions(players) {
  return players.map(player => ({ targetIds: [player.id] }))
}

function singleCards(cards, value) {
  return cards.map(card => ({ cardIds: [card.id], ...(value === undefined ? {} : { value }) }))
}

module.exports = ({ register, offer, skillEffect }) => {
  register(69, '宴请', {
    kind: 'active',
    note: '先选一张开席牌，随后可继续逐张加入自己的区域牌。点放弃结束备牌并开席。',
    actions(context, id) {
      if (!unusedInPlayPhase(context, id)) return []
      return singleCards(ownedCards(context.player))
    },
    resolve(context, action) {
      const { api, state, player } = context
      const id = action.skillId
      const data = context.data
      if (!data) {
        markUsedInPlayPhase(context, id)
        player.flags.banquet = {
          table: action.cardIds.map(cardId => takeCard(context, player, cardId)),
          remaining: api.inOrder(state, player.id).map(entry => entry.id),
          joined: [], awarded: {}, opening: true, openingCards: 1,
        }
        logSkill(context, player.name + '发起宴请。')
        api.queue(state, skillEffect(player, id, {}, { step: 'prepare' }))
        return
      }

      const host = api.player(state, data.hostId || player.id)
      const banquet = host?.flags.banquet
      if (!banquet) return
      const next = step => skillEffect(host, id, {}, { step })
      if (data.step === 'prepare') {
        const size = banquet.openingCards
        api.queue(state, offer(host, id, singleCards(ownedCards(host)), '宴请：再加入一张区域牌，或点放弃开席。', {
          step: 'addOpeningCard',
        }), skillEffect(host, id, {}, { step: 'open', size }))
      } else if (data.step === 'addOpeningCard') {
        const card = takeCard(context, host, action.cardIds[0])
        if (!card) return
        banquet.table.push(card)
        banquet.openingCards++
        api.queue(state, next('prepare'))
      } else if (data.step === 'open') {
        if (!banquet.opening || banquet.openingCards !== data.size) return
        banquet.opening = false
        api.queue(state, next('invite'))
      } else if (data.step === 'invite') {
        const guestId = banquet.remaining.shift()
        if (!guestId) {
          api.queue(state, next('distribute'))
          return
        }
        const guest = api.player(state, guestId)
        const cards = guest?.alive ? ownedCards(guest) : []
        if (!cards.length) {
          api.queue(state, next('invite'))
          return
        }
        api.queue(state, offer(guest, id, [{ value: 'join' }], host.name + '邀请你参加宴请。', {
          step: 'join', hostId: host.id,
        }), next('invite'))
      } else if (data.step === 'join') {
        banquet.joined.push(player.id)
        const needed = banquet.table.length + 1
        api.gainHandCards(state, player, ...banquet.table)
        banquet.table = []
        api.queue(state, skillEffect(player, id, {}, { step: 'offerCard', hostId: host.id, needed }))
      } else if (data.step === 'offerCard') {
        if (!data.needed) return
        const cards = ownedCards(player)
        if (!cards.length) return
        const needed = data.needed - 1
        const options = singleCards(cards)
        api.queue(state, offer(player, id, options, '宴请：请选择放下的牌，还需放下 ' + data.needed + ' 张。', {
          step: 'place', hostId: host.id,
        }), skillEffect(player, id, { cardIds: [cards[0].id] }, {
          step: 'placeFallback', hostId: host.id, size: banquet.table.length,
        }), skillEffect(player, id, {}, { step: 'offerCard', hostId: host.id, needed }))
      } else if (data.step === 'place' || data.step === 'placeFallback') {
        if (data.step === 'placeFallback' && banquet.table.length !== data.size) return
        const card = takeCard(context, player, action.cardIds[0])
        if (card) banquet.table.push(card)
      } else if (data.step === 'distribute') {
        const recipients = api.living(state).filter(entry => !banquet.joined.includes(entry.id))
        if (!banquet.table.length || !recipients.length) {
          const awarded = Object.entries(banquet.awarded).sort((a, b) => b[1] - a[1])
          const target = awarded[0] && awarded[0][1] !== awarded[1]?.[1] ? api.player(state, awarded[0][0]) : null
          const responses = target?.alive ? banquet.joined.map(guestId => {
            const guest = api.player(state, guestId)
            if (!guest?.alive) return null
            return offer(guest, id, singleCards(guest.hand), '宴请：可弃一张手牌，对 ' + target.name + ' 使用雷击。', {
              step: 'strike', hostId: host.id, targetId: target.id,
            })
          }) : []
          api.queue(state, ...responses, next('clear'))
          return
        }
        const choices = targetOptions(recipients)
        api.queue(state, offer(host, id, choices, '宴请：请选择下一张桌牌的收牌角色。', {
          step: 'award', hostId: host.id,
        }), skillEffect(host, id, choices[0], {
          step: 'awardFallback', hostId: host.id, size: banquet.table.length,
        }), next('distribute'))
      } else if (data.step === 'award' || data.step === 'awardFallback') {
        if (data.step === 'awardFallback' && banquet.table.length !== data.size) return
        const target = api.player(state, action.targetIds[0])
        const card = banquet.table.shift()
        if (card) {
          api.gainHandCards(state, target, card)
          banquet.awarded[target.id] = (banquet.awarded[target.id] || 0) + 1
        }
      } else if (data.step === 'strike') {
        const target = api.player(state, data.targetId)
        if (!target?.alive) return
        const card = takeCard(context, player, action.cardIds[0])
        if (!card) return
        api.discard(state, card)
        api.virtualAttack(state, player, target, { element: 'thunder', card })
      } else if (data.step === 'clear') {
        for (const card of banquet.table) api.discard(state, card)
        delete host.flags.banquet
      }
    },
  })

  register(69, '赋卡', {
    kind: 'reactive',
    events: {
      afterDamage(context, id) {
        const { api, state, player } = context
        return offer(player, id, targetOptions(api.living(state)), '赋卡：可令一人按你已失去的体力摸牌，然后翻面。')
      },
    },
    resolve({ api, state, player }, action) {
      api.draw(state, api.player(state, action.targetIds[0]), Math.max(0, player.maxHp - player.hp))
      api.flip(state, player)
    },
  })

  register(69, '秃头', {
    kind: 'passive',
    hooks: { handLimit: ({ player }, count) => player.flipped ? count : 1 },
  })

  function cutChoices(context, targets, id) {
    const { api, player } = context
    const eligible = targets.filter(target => target && api.ownedCount(target) >= api.ownedCount(player) && api.ownedCount(target) > 1)
    return offer(player, id, targetOptions(eligible), '造秃：可暂时扣置一个目标的牌至一张。')
  }

  register(70, '造秃', {
    kind: 'reactive',
    note: '随机保留目标的一张区域牌，其余牌于回合结束归还到手中。',
    events: {
      cardUsed(context, id) {
        const { api, state, kind, targets } = context
        return isAttack(kind) ? cutChoices(context, targets.map(target => api.player(state, target)), id) : null
      },
      cardResponded(context, id) {
        return isAttack(context.kind) ? cutChoices(context, [context.api.player(context.state, context.pending.sourceId)], id) : null
      },
    },
    globalEvents: {
      turnClosed: ({ player }, id) => player.flags.sealed ? skillEffect(player, id, {}, { step: 'restore' }) : null,
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data?.step === 'restore') {
        for (const [targetId, cards] of Object.entries(player.flags.sealed || {})) {
          const target = api.player(state, targetId)
          if (target?.alive) api.gainHandCards(state, target, ...cards)
          else for (const card of cards) api.discard(state, card)
        }
        delete player.flags.sealed
        return
      }
      const target = api.player(state, action.targetIds[0])
      while (api.ownedCount(target) > 1) {
        const card = api.takeOwnedCard(state, target)
        card.returnToHandAtTurnClose = state.turn.number
        card.hidden = true
        target.sideCards.push(card)
      }
      logSkill(context, player.name + '扣置了 ' + target.name + ' 的区域牌。', target.id)
    },
  })

  register(70, '求援', {
    kind: 'active',
    note: '受邀者自选一张区域牌。若放弃选择，则交出随机一张；求援牌置于角色旁。',
    actions(context, id) {
      const { api, state, player } = context
      const donors = unusedInPlayPhase(context, id) && !player.sideCards.length
        ? targetOptions(api.inOrder(state, player.id).filter(target => api.ownedCount(target))) : []
      return donors
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (!data) {
        markUsedInPlayPhase(context, action.skillId)
        const donor = api.player(state, action.targetIds[0])
        api.queue(state, offer(donor, action.skillId, singleCards(ownedCards(donor)), '求援：请选择交给 ' + player.name + ' 的一张牌。', {
          step: 'give', receiver: player.id,
        }), skillEffect(donor, action.skillId, {}, { step: 'fallback', receiver: player.id }))
        return
      }
      if (data.step === 'used') {
        api.draw(state, player, 1)
        api.draw(state, api.player(state, data.donor), 1)
        return
      }
      const receiver = api.player(state, data.receiver)
      if (!receiver?.alive || receiver.sideCards.some(card => card.aidFrom === player.id)) return
      const card = action.cardIds ? takeCard(context, player, action.cardIds[0]) : api.takeOwnedCard(state, player)
      if (card) receiver.sideCards.push({ ...card, aidFrom: player.id, playableSide: true, public: true })
    },
    events: {
      cardUsed(context, id) {
        return context.card.aidFrom ? skillEffect(context.player, id, {}, {
          step: 'used', donor: context.card.aidFrom,
        }) : null
      },
      cardResponded(context, id) {
        return context.card?.aidFrom ? skillEffect(context.player, id, {}, {
          step: 'used', donor: context.card.aidFrom,
        }) : null
      },
    },
  })

  require('./skills-late-campus')({ register, offer, skillEffect, ownedCards, takeCard, unusedInPlayPhase,
    markUsedInPlayPhase, logSkill, inRange, isStudent, targetOptions, singleCards, cardDefinitions, isAttack })
}
