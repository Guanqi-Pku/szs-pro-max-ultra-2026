const { grantSkills } = require('./skills')
const { targetSets } = require('./actions')
const { modify } = require('./skills')
const AGENT_SKILL = 'hero_077:Vibe Research'
const MASTER_SKILL = 'hero_077:宗师'

function agents(player) {
  return player.sideCards.filter(card => card.campusAgent)
}

function agentLimit(player) {
  return 2 + Number(player.role === 'lord') + (player.flags.agentUpgrades || 0)
}

function agentCards(player, pending) {
  return agents(player).filter(card => !card.exhausted && (!pending
    || pending.kind === 'rescue' && (card.kind === 'heal' || card.kind === 'focus' && pending.targetId === player.id)
    || pending.kind !== 'rescue' && (pending.kind === 'attack' ? ['attack', 'fireAttack', 'thunderAttack'].includes(card.kind) : card.kind === pending.kind)))
}

module.exports = ({ register, offer, skillEffect, takeCard, logSkill, isStudent, unusedInPlayPhase, markUsedInPlayPhase,
  targetOptions, singleCards, cardDefinitions, isAttack }) => {
  register(76, '营养', {
    kind: 'passive',
    globalHooks: {
      damage({ kind, effect }, amount) {
        if (effect.canteenMeal) return Math.min(1, amount)
        return isAttack(kind) ? amount + 1 : amount
      },
    },
  })

  register(76, '消毒', {
    kind: 'passive',
    hooks: { damageReceived: ({ source }, amount) => source ? amount : 0 },
  })

  register(76, '美食', {
    kind: 'reactive',
    globalEvents: {
      beforeApplyDamage(context, id) {
        const { target, player, amount, effect } = context
        if (target.id === player.id || amount <= 1) return null
        return offer(player, id, singleCards(player.hand), '美食：向受到伤害的角色展示一张手牌。', {
          step: 'display', targetId: target.id, damageId: effect.damageId,
        })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const damage = api.pendingDamage(state, data.damageId)
      if (!damage) return
      if (data.step === 'display') {
        const card = player.hand.find(entry => entry.id === action.cardIds[0])
        const target = api.player(state, data.targetId)
        if (!card || !target?.alive) return
        const choices = singleCards([...target.hand, ...target.equipment].filter(entry => api.rankValue(entry) > api.rankValue(card)))
        api.log(state, 'skill', player.name + '展示了 ' + card.name + '（' + card.rank + '）。', player.id, {
          targetId: target.id, card,
        })
        api.queue(state, offer(target, action.skillId, choices, '美食：交出一张更大点数的牌，可交换并将此次伤害降为 1。', {
          ...data, step: 'trade', managerId: player.id, shownId: card.id,
        }))
        return
      }
      const manager = api.player(state, data.managerId)
      const offered = [...player.hand, ...player.equipment].find(card => card.id === action.cardIds[0])
      const display = manager?.hand.find(card => card.id === data.shownId)
      if (!manager?.alive || !offered || !display || api.rankValue(offered) <= api.rankValue(display) || damage.amount <= 1) return
      const higher = takeCard(context, player, offered.id)
      const shown = takeCard(context, manager, display.id)
      api.gainHandCards(state, manager, higher)
      api.gainHandCards(state, player, shown)
      damage.amount = 1
    },
  })

  register(76, '新食堂', {
    kind: 'active',
    actions(context, id) {
      const { api, state, player } = context
      if (player.flags.usedCanteen || !unusedInPlayPhase(context, id) || !player.hand.length) return []
      return targetOptions(api.inOrder(state, player.id).filter(target => target.hand.length))
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const id = action.skillId
      if (!data) {
        markUsedInPlayPhase(context, id)
        player.flags.usedCanteen = true
        api.queue(state, skillEffect(player, id, {}, {
          step: 'next', managerId: player.id, opponentId: action.targetIds[0],
        }))
        return
      }
      const manager = api.player(state, data.managerId)
      const opponent = api.player(state, data.opponentId)
      if (data.step === 'next') {
        if (!manager?.alive || !opponent?.alive || !manager.hand.length || !opponent.hand.length) {
          if (manager?.alive && opponent?.alive && !manager.hand.length && opponent.hand.length) delete manager.flags.usedCanteen
          return
        }
        const cards = singleCards(manager.hand)
        const ticket = ++state.createdCardCount
        api.queue(state, offer(manager, id, cards, '新食堂：选一张手牌与 ' + opponent.name + ' 拼点。', {
          ...data, ticket, step: 'selectA',
        }), skillEffect(manager, id, cards[0], { ...data, ticket, step: 'fallbackA' }))
        return
      }
      if (data.step === 'selectA' || data.step === 'fallbackA') {
        if (!opponent?.alive || !opponent.hand.length || manager.flags.canteenA >= data.ticket) return
        manager.flags.canteenA = data.ticket
        const cards = singleCards(opponent.hand)
        api.queue(state, offer(opponent, id, cards, '新食堂：选一张手牌与 ' + manager.name + ' 拼点。', {
          ...data, step: 'selectB', managerCard: action.cardIds[0],
        }), skillEffect(opponent, id, cards[0], {
          ...data, step: 'fallbackB', managerCard: action.cardIds[0],
        }))
        return
      }
      if (opponent.flags.canteenB >= data.ticket) return
      opponent.flags.canteenB = data.ticket
      const first = takeCard(context, manager, data.managerCard)
      const second = takeCard(context, opponent, action.cardIds[0])
      if (!first || !second) return
      const firstRank = api.rankValue(first)
      const secondRank = api.rankValue(second)
      logSkill(context, '新食堂拼点：' + manager.name + ' ' + first.rank + '，' + opponent.name + ' ' + second.rank + '。')
      api.queue(state, skillEffect(manager, id, {}, { ...data, step: 'next' }))
      if (firstRank > secondRank) api.virtualAttack(state, manager, opponent)
      if (secondRank > firstRank) api.virtualAttack(state, opponent, manager)
      api.discard(state, first)
      api.discard(state, second)
    },
  })

  register(77, 'Vibe Research', {
    kind: 'active',
    actions({ state, player }, id) {
      const options = []
      if (agents(player).length < agentLimit(player)) {
        const available = player.hand.filter(card => ['basic', 'trick'].includes(card.type) && cardDefinitions[card.kind])
        options.push(...singleCards(available, 'register'))
      }
      for (const card of agentCards(player)) {
        for (const targetIds of targetSets(state, player, card, card.kind, id)) {
          options.push({ value: 'use', cardIds: [card.id], targetIds })
        }
      }
      return options
    },
    responses({ player, pending }) {
      return singleCards(agentCards(player, pending), 'respond')
    },
    events: {
      end({ player }, id) {
        return agents(player).filter(card => card.exhausted).map(card =>
          skillEffect(player, id, {}, { step: 'settle', agentId: card.id }))
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const id = action.skillId
      const cardId = data?.agentId || action.cardIds?.[0]
      if (action.value === 'register') {
        const card = takeCard(context, player, cardId)
        if (card) player.sideCards.push({ ...card, campusAgent: true, public: true })
        return
      }
      const card = agents(player).find(card => card.id === cardId)
      if (!card) return
      if (action.value === 'respond') {
        card.exhausted = true
        return card.kind
      }
      if (action.value === 'use') {
        card.exhausted = true
        const damageBonus = isAttack(card.kind) ? player.flags.focus : 0
        if (isAttack(card.kind)) {
          if (modify('countAttack', { state, player, card, kind: card.kind, api }, true)) state.turn.attacks++
          player.flags.focus = 0
        }
        state.turn.plays++
        api.virtualCard(state, player, card.kind, action.targetIds || [], { card, skillId: id, damageBonus })
        logSkill(context, player.name + '启用了 Agent：' + card.name + '。')
        return
      }
      if (data.step === 'settle') {
        api.queue(state, offer(player, id, singleCards(player.hand, 'pay'), '为 ' + card.name + ' 弃一张 Token，否则弃置此 Agent。', {
          ...data, step: 'pay',
        }), skillEffect(player, id, {}, { ...data, step: 'expire' }))
        return
      }
      if (data.step === 'expire') {
        delete card.campusAgent
        api.discard(state, takeCard(context, player, card.id))
        return
      }
      const token = takeCard(context, player, action.cardIds[0])
      if (!token) return
      api.discard(state, token)
      takeCard(context, player, card.id)
      delete card.campusAgent
      delete card.exhausted
      delete card.public
      api.gainHandCards(state, player, card)
      player.flags.paidTokens = (player.flags.paidTokens || 0) + 1
      if (player.flags.paidTokens % 4 === 0 && (player.flags.agentUpgrades || 0) < 3) {
        player.flags.agentUpgrades = (player.flags.agentUpgrades || 0) + 1
        api.changeMaxHp(state, player, -1)
      }
      if (player.role === 'lord' && player.flags.agentSupportRound !== state.turn.round) {
        const teachers = api.inOrder(state, player.id).filter(target => !isStudent(target) && target.hand.length)
        api.queue(state, offer(player, MASTER_SKILL, targetOptions(teachers), '宗师：可邀请一名老师资助 Token。'))
      }
    },
  })

  register(77, '群师', {
    kind: 'active',
    actions({ player }) {
      const ready = agents(player).filter(card => !card.exhausted)
      return !player.flags.substituteSkills && ready.length === 1 ? singleCards(ready) : []
    },
    hooks: {
      damageReceived(context, amount) {
        const { player } = context
        if (amount <= 0 || !player.flags.substituteSkills) return amount
        grantSkills(context, 'substitute', [])
        delete player.flags.substituteSkills
        return 0
      },
    },
    resolve(context, action) {
      const { api, state, player } = context
      const selected = new Set(state.players.map(entry => entry.characterId))
      const choices = Object.values(require('./catalog').characters).filter(entry =>
        entry.nation === 'T' && !selected.has(entry.id))
      if (!choices.length) return
      const substitute = choices[api.random(state, choices.length)]
      const card = takeCard(context, player, action.cardIds[0])
      delete card.campusAgent
      api.discard(state, card)
      const added = substitute.skills.filter(skill => skill.kind !== 'manual').map(skill => skill.id)
      grantSkills(context, 'substitute', added)
      player.flags.substituteSkills = added
      api.changeMaxHp(state, player, 1)
      logSkill(context, substitute.name + '在名师工作室代打。')
    },
  })

  register(77, '宗师', {
    kind: 'reactive',
    note: '成为主公时 Agent 上限自动增加 1。支付 Token 后，你可以主动邀请一名老师资助。',
    resolve(context, action) {
      const { api, state, player, data } = context
      if (!data || !data.masterId) {
        const teacher = api.player(state, action.targetIds[0])
        api.queue(state, offer(teacher, action.skillId, singleCards(teacher.hand), '宗师：可交出一张手牌资助 Token，然后摸一张。', {
          masterId: player.id,
        }))
        return
      }
      const master = api.player(state, data.masterId)
      const card = takeCard(context, player, action.cardIds[0])
      if (!card || !master?.alive || master.flags.agentSupportRound === state.turn.round) return
      master.flags.agentSupportRound = state.turn.round
      master.hand.push(card)
      api.draw(state, player, 1)
    },
  })
}
