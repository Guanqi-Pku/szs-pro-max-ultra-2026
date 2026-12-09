const { isAttack, isRed } = require('./cards')
const { responseActions } = require('./actions')
const { getEvents, onConversion, grantSkills, nativeSkills } = require('./skills')

const RECRUIT = 'hero_033:老大'
const GUIDE = 'hero_033:消息'
const COMMAND = 'hero_033:手眼通天'

const cardChoices = (cards, value) => cards.map(({ id }) => ({ cardIds: [id], value }))
const seatChoices = (players, value) => players.map(({ id }) => ({ targetIds: [id], value }))
const paymentCards = (player) => [...player.hand, ...player.equipment]
const otherPlayers = ({ api, state, player }) => api.inOrder(state, player.id)
const foundPlayer = ({ api, state, data }, action) => api.player(state, action.targetIds?.[0] || data?.targetId)
const ready = ({ state, player }, id) => player.usedSkills[id] !== state.turn.number
const use = ({ state, player }, id) => { player.usedSkills[id] = state.turn.number }

function take({ api, state }, entry, id) {
  return api.removeZoneCard(state, entry, api.findZoneCard(entry, id), id)
}

function pay(context, id) {
  const card = take(context, context.player, id)
  context.api.discard(context.state, card)
  return card
}

function pendingEffect(state, key, number) {
  return state.effects.find((effect) => effect[key] === number)
}

function show({ api, state }, entry, card) {
  if (card) api.log(state, 'reveal', `${entry.name}展示了${card.name}。`, entry.id, { card })
}

function lord(player) {
  return player.role === 'lord' || player.markers.lord
}

function recruits(player) {
  return player.flags.recruits || []
}

function removeRecruit(context, targetId) {
  const { player } = context
  const relations = recruits(player)
  const gone = relations.filter((relation) => relation.targetId === targetId || player.id === targetId)
  for (const relation of gone) grantSkills(context, 'recruit:' + relation.targetId, [])
  player.flags.recruits = relations.filter((relation) => !gone.includes(relation))
  player.markers.recruits = player.flags.recruits.length
}

function recruitLimit(player) {
  return 1 + (player.flags.recruitLimitBonus || 0) + Number(Boolean(lord(player)))
}

function availableRecruit({ api, state, player }, target) {
  return target?.alive && !target.flags.ghost && target.id !== player.id && recruits(player).length < recruitLimit(player) &&
    !recruits(player).some((relation) => relation.targetId === target.id) &&
    !api.living(state).some((owner) => owner.id === target.id && recruits(owner).some(({ targetId }) => targetId === player.id))
}

function borrowedChoices(player, target) {
  const { characters } = require('./catalog')
  const owned = new Set([...nativeSkills(player), ...player.extraSkills])
  const offered = new Set([...nativeSkills(target), ...target.extraSkills])
  const sources = new Set([...offered].map(id => id.split(':')[0]))
  return [...sources].flatMap(id => characters[id]?.skills || []).filter(({ id, kind, description }) =>
    offered.has(id) && !owned.has(id) && !target.disabledSkills.includes(id) &&
    kind !== 'manual' && (kind !== 'passive' || /可以|可选择/u.test(description)) &&
    !/^\s*[：:]?\s*锁定技/u.test(description) && ![RECRUIT, GUIDE, COMMAND].includes(id))
    .map(({ id, name }) => ({ value: id, label: '获得「' + name + '」' }))
}

module.exports = ({ register, offer, skillEffect }) => {
  register(10, '伏雷', {
    kind: 'reactive',
    globalEvents: {
      beforeDamageAttribution(context, id) {
        const { player, subject, effect } = context
        if (player.id === subject.id || effect.kind !== 'lightning' || effect.chain || effect.bond) return null
        const options = paymentCards(player).flatMap(({ id: cardId }) => [
          { cardIds: [cardId], value: 'increase', label: '伤害增加 1 点' },
          { cardIds: [cardId], value: 'decrease', label: '伤害减少 2 点' },
        ])
        return offer(player, id, options, '伏雷：可弃一张牌改变雷暴伤害，并成为伤害来源。', { damageId: effect.damageId })
      },
    },
    resolve(context, action) {
      const damage = context.api.pendingDamage(context.state, context.data.damageId)
      if (!damage || !pay(context, action.cardIds[0])) return
      damage.amount += action.value === 'increase' ? 1 : -2
      damage.sourceId = context.player.id
    },
  })

  register(11, '粉碎', {
    kind: 'reactive',
    globalEvents: {
      interruptCard(context, id) {
        const { player, subject, kind, interruptId } = context
        if (!ready(context, id)) return null
        return offer(player, id, [{ label: '令此牌无效' }], `粉碎：可令${subject.name}的${kind === 'dodge' ? '闪身' : '突袭'}无效。`, { interruptId })
      },
    },
    resolve(context, action) {
      const effect = pendingEffect(context.state, 'interruptId', context.data.interruptId)
      if (!effect || effect.canceled || !ready(context, action.skillId)) return
      use(context, action.skillId)
      effect.canceled = true
      context.api.log(context.state, 'skill', `${context.player.name}以粉碎令牌无效。`, context.player.id)
    },
  })

  register(14, '假压', {
    kind: 'reactive',
    note: '重指定伤害来源，并向新来源结算视为用牌效果。原牌的目标和结算顺序保留。',
    globalEvents: {
      beforeDamageAttribution(context, id) {
        const { state, api, player, subject, source, effect } = context
        const candidates = api.inOrder(state, subject.id).filter((entry) => entry.id !== source?.id &&
          api.distance(state, entry, subject) <= api.attackRange(state, entry))
        const options = paymentCards(player).flatMap(({ id: cardId }) =>
          candidates.map(({ id: targetId }) => ({ cardIds: [cardId], targetIds: [targetId] })))
        return offer(player, id, options, '假压：可弃一张牌，改由攻击范围包含受伤者的角色造成伤害。', { damageId: effect.damageId })
      },
    },
    resolve(context, action) {
      const { state, api, data } = context
      const damage = api.pendingDamage(state, data.damageId)
      const source = foundPlayer(context, action)
      if (!damage || !source?.alive || damage.sourceId === source.id) return
      const target = api.player(state, damage.targetId)
      if (api.distance(state, source, target) > api.attackRange(state, source) || !pay(context, action.cardIds[0])) return
      damage.sourceId = source.id
      if (damage.card && damage.kind) api.queue(state, {
        type: 'skillEvent', name: 'cardUsed', playerId: source.id, kind: damage.kind,
        card: damage.card, targets: [damage.targetId], action: {}, attributed: true,
      })
    },
  })

  register(24, '补习', {
    kind: 'reactive',
    events: {
      end(context, id) {
        return offer(context.player, id, seatChoices(otherPlayers(context).filter(({ hand }) => hand.length)), '补习：可请一名其他角色查看你的全部手牌。')
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (!data?.step) {
        const target = foundPlayer(context, action)
        if (!target?.alive) return
        api.queue(state, offer(target, action.skillId, cardChoices(target.hand), '补习：你可以展示一张手牌，比较花色。', {
          step: 'compare', targetId: player.id, privateCards: player.hand.map((card) => ({ ...card })),
        }))
        return
      }
      if (data.step === 'draw') {
        const available = state.deck.length + state.discard.length
        for (let index = 0; index < available; index++) {
          const card = api.takeTop(state)
          if (!card) break
          api.gainHandCards(state, player, card)
          show(context, player, card)
          if (card.suit === data.suit) break
        }
        return
      }
      const target = foundPlayer(context, action)
      if (!target?.alive) return
      if (data.step === 'discard') {
        api.discard(state, take(context, target, action.cardIds[0]))
        return
      }
      const shown = player.hand.find(({ id }) => id === action.cardIds[0])
      if (!shown) return
      show(context, player, shown)
      const matching = target.hand.filter(({ suit }) => suit === shown.suit)
      if (matching.length) {
        api.queue(state, offer(player, action.skillId, cardChoices(matching), '补习：可弃掉对方一张同花色手牌。', {
          step: 'discard', targetId: target.id, privateCards: matching.map((card) => ({ ...card })),
        }))
        return
      }
      api.queue(state, offer(target, action.skillId, [{ value: 'draw' }],
        '补习：可展示并获得牌堆顶的牌，直至获得同花色的牌。', { step: 'draw', suit: shown.suit }))
    },
  })

  register(25, '贤助', {
    kind: 'reactive',
    note: '可改判延时计策及折射盾，也可改判采用公开选择窗口的角色技能。',
    globalEvents: {
      judgmentRevealed({ player, card, judgmentId }, id) {
        return offer(player, id, cardChoices(player.hand.filter((item) => isRed(item) !== isRed(card))), '贤助：用一张不同颜色的手牌改判，并获得原判定牌。', { judgmentId, cards: [card] })
      },
    },
    resolve(context, action) {
      const { player, state } = context
      const judgment = pendingEffect(state, 'judgmentId', context.data.judgmentId)
      const replacement = player.hand.find(({ id }) => id === action.cardIds[0])
      if (!judgment?.verdict || !replacement || isRed(replacement) === isRed(judgment.verdict)) return
      const old = judgment.verdict
      judgment.verdict = take(context, player, replacement.id)
      player.hand.push(old)
      show(context, player, judgment.verdict)
    },
  })

  register(28, '精工', {
    kind: 'reactive',
    note: '智能代打持续至你的下一个结束阶段。可对展示牌的角色发起一次突袭或清点，也可代你应答该角色造成的一次突袭或闪身要求。',
    globalEvents: {
      end(context, id) {
        const { state, player, subject, api } = context
        if (subject.id !== player.id && api.inOrder(state, subject.id)[0]?.id !== player.id) return null
        const expire = player.flags.automaton && subject.id === player.id ? skillEffect(player, id, {}, { step: 'expire' }) : null
        const build = ready(context, id) && player.hand.length ? offer(player, id,
          seatChoices(api.living(state).filter((entry) => entry.id !== player.id && entry.hand.length)),
          '精工：可展示目标一张手牌。若你有相同花色和点数的手牌，可制造智能代打工具。') : null
        return [expire, build]
      },
    },
    actions(context) {
      const { api, state, player } = context
      const target = api.player(state, player.flags.automaton)
      if (!target?.alive) return []
      const options = []
      if (api.distance(state, player, target) <= api.attackRange(state, player) && state.turn.attacks < api.attackLimit(state, player)) {
        options.push({ targetIds: [target.id], value: 'attack', label: '代打：突袭' })
      }
      if (api.ownedCount(target)) options.push({ targetIds: [target.id], value: 'strip', label: '代打：清点' })
      return options
    },
    responses({ player, pending }) {
      return player.flags.automaton === pending.sourceId && ['attack', 'dodge'].includes(pending.kind) ? [{ value: 'assist', label: '交给智能代打工具应答' }] : []
    },
    resolve(context, action) {
      const { api, state, player, data, pending } = context
      if (action.value === 'attack' || action.value === 'strip' || action.value === 'assist' || data?.step === 'expire') {
        delete player.flags.automaton
        delete player.markers.automaton
        if (action.value === 'assist') return pending.kind
        if (action.value === 'attack') state.turn.attacks++
        if (action.value === 'attack' || action.value === 'strip') api.virtualCard(state, player, action.value, action.targetIds)
        return
      }
      if (data?.step === 'build') {
        player.flags.automaton = data.targetId
        player.markers.automaton = 1
        show(context, player, player.hand.find(({ id }) => id === action.cardIds[0]))
        return
      }
      const target = foundPlayer(context, action)
      if (!target?.alive) return
      const shown = api.randomOwnedCard(state, target, ['hand'])?.card
      if (!shown) return
      use(context, action.skillId)
      show(context, target, shown)
      api.queue(state, offer(player, action.skillId, cardChoices(player.hand.filter((card) => card.suit === shown.suit && card.rank === shown.rank)),
        '精工：可展示匹配的手牌制造代打工具。', { step: 'build', targetId: target.id, cards: [shown] }))
    },
  })

  register(29, '秃威', {
    kind: 'reactive',
    globalEvents: {
      prepare({ player, subject }, id) {
        return player.id !== subject.id ? offer(player, id, [{}], `秃威：可失去 1 点体力并判定，对${subject.name}施压。`, { targetId: subject.id }) : null
      },
      turnClosed({ player, state }, id) {
        return player.flags.baldFlipTurn === state.turn.number ? skillEffect(player, id, {}, { step: 'flip' }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const target = foundPlayer(context, action)
      if (data.step === 'flip') {
        delete player.flags.baldFlipTurn
        api.flip(state, player)
        return
      }
      if (data.step === 'restrict') {
        if (player.flags.baldPaidTurn !== state.turn.number && target?.alive) {
          if (target.flags.baldRestriction?.turn !== state.turn.number) target.flags.baldRestriction = { turn: state.turn.number, colors: [] }
          target.flags.baldRestriction.colors.push(data.red)
        }
        return
      }
      if (data.step === 'pay') {
        if (!target?.alive) return
        const card = take(context, player, action.cardIds[0])
        if (!card) return
        target.hand.push(card)
        sendBaldPayment(context, action.skillId, target, player, data, [...data.paid, card.id])
        return
      }
      if (!target?.alive) return
      if (data.step === 'startJudgment') {
        api.beginJudgment(state, player, '秃威', skillEffect(player, action.skillId, {}, { step: 'judgment', targetId: target.id }))
        return
      }
      if (data.step === 'judgment') {
        const { verdict } = data
        if (!verdict) return
        player.flags.baldFlipTurn = state.turn.number
        const count = Math.max(1, player.maxHp - player.hp)
        const restriction = skillEffect(player, action.skillId, {}, { step: 'restrict', targetId: target.id, red: isRed(verdict) })
        const plan = { step: 'pay', targetId: player.id, count, suit: verdict.suit, paid: [] }
        const choices = paymentCards(target).filter(({ suit }) => suit === verdict.suit)
        const payment = choices.length >= count ? offer(target, action.skillId, cardChoices(choices),
          `秃威：可交给对方 ${count} 张同花色牌，或本回合禁用同色牌。`, { ...plan, onPass: restriction }) : null
        api.queue(state, payment || restriction)
        return
      }
      api.queue(state, skillEffect(player, action.skillId, {}, { step: 'startJudgment', targetId: target.id }))
      api.loseHp(state, player, 1)
    },
  })

  function sendBaldPayment(context, id, owner, actor, data, paid) {
    const { api, state } = context
    if (paid.length === data.count) {
      owner.flags.baldPaidTurn = state.turn.number
      return
    }
    const choices = paymentCards(actor).filter(({ suit }) => suit === data.suit)
    if (!choices.length) return
    const remaining = { ...data, paid }
    api.queue(state, offer(actor, id, cardChoices(choices), `秃威：还需交 ${data.count - paid.length} 张同花色牌。`, {
      ...remaining, onPass: skillEffect(actor, id, { cardIds: [choices[0].id] }, remaining),
    }))
  }

  function pledgeOffer(context, id) {
    const { player, subject } = context
    if (subject.id === player.id || !ready(context, id) || player.maxHp <= player.hp) return null
    return offer(player, id, cardChoices(paymentCards(player)), '弃尊：可把至多等于已损失体力的牌暂扣至角色旁。')
  }

  register(31, '弃尊', {
    kind: 'reactive',
    globalEvents: {
      prepare: pledgeOffer,
      beforeDiscard: pledgeOffer,
      turnClosed(context, id) {
        const { state, player, api } = context
        if (!player.sideCards.some(({ pledgeTurn }) => pledgeTurn === state.turn.number)) return null
        const onPass = skillEffect(player, id, { targetIds: [player.id] }, { step: 'return' })
        return offer(player, id, seatChoices(api.living(state)), '弃尊：把本回合扣置的牌交给一名角色。', { step: 'return', onPass })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data?.step === 'return') {
        const target = foundPlayer(context, action)
        const recipient = target?.alive ? target : player
        for (const card of player.sideCards.filter(({ pledgeTurn }) => pledgeTurn === state.turn.number)) {
          take(context, player, card.id)
          delete card.pledgeTurn
          delete card.hidden
          recipient.hand.push(card)
        }
        return
      }
      const card = take(context, player, action.cardIds[0])
      if (!card) return
      use(context, action.skillId)
      card.pledgeTurn = state.turn.number
      card.hidden = true
      player.sideCards.push(card)
      if (player.sideCards.filter(({ pledgeTurn }) => pledgeTurn === state.turn.number).length < player.maxHp - player.hp) {
        api.queue(state, offer(player, action.skillId, cardChoices(paymentCards(player)), '弃尊：可以继续扣置一张牌。'))
      }
    },
  })

  function enlist(context, target) {
    if (!availableRecruit(context, target)) return
    const { api, state, player } = context
    player.flags.recruits = [...recruits(player), { targetId: target.id }]
    player.markers.recruits = player.flags.recruits.length
    api.log(state, 'skill', `${target.name}成为${player.name}的小弟。`, player.id, { targetId: target.id })
    const choices = borrowedChoices(player, target)
    if (choices.length) api.queue(state, offer(player, RECRUIT, choices, '老大：可获得该角色的一项非锁定技。', { step: 'borrow', targetId: target.id }))
    else api.log(state, 'skill', target.name + '没有可获得的非锁定技。', player.id, { targetId: target.id })
  }

  function offerGift(context, recipient, remaining) {
    const { api, state, player } = context
    const choices = cardChoices(player.hand)
    const data = { step: 'gift', targetId: recipient.id, remaining }
    const onPass = choices.length ? skillEffect(player, RECRUIT, choices[0], data) : null
    api.queue(state, offer(player, RECRUIT, choices, `老大：还需交给${recipient.name} ${remaining} 张手牌。`, { ...data, onPass }))
  }

  register(33, '老大', {
    kind: 'active',
    note: '可从小弟当前拥有的非锁定技中选择一项。获得后按原技能条件发动。',
    actions(context) {
      const { player, state } = context
      if (!player.hand.length || recruits(player).length >= recruitLimit(player)) return []
      const seen = player.flags.recruitRefusals?.turn === state.turn.number ? player.flags.recruitRefusals.ids : []
      return seatChoices(otherPlayers(context).filter((target) => target.hand.length && !seen.includes(target.id) && availableRecruit(context, target)))
    },
    events: {
      maxHpChanged({ player, amount }, id) {
        return amount < 0 ? skillEffect(player, id, {}, { step: 'limit', amount }) : null
      },
      skillActivated({ player, skillId }, id) {
        const relation = recruits(player).find((item) => item.skillId === skillId)
        return relation ? skillEffect(player, id, {}, { step: 'reward', targetId: relation.targetId, borrowedSkillId: skillId }) : null
      },
    },
    globalEvents: {
      afterDamage({ player, subject }, id) {
        return recruits(player).some(({ targetId }) => player.id === subject.id || targetId === subject.id) ?
          skillEffect(player, id, {}, { step: 'release', targetId: subject.id }) : null
      },
      death({ player, subject }, id) {
        return recruits(player).some(({ targetId }) => targetId === subject.id) ?
          skillEffect(player, id, {}, { step: 'release', targetId: subject.id }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const target = foundPlayer(context, action)
      switch (data?.step) {
        case 'limit':
          player.flags.recruitLimitBonus = (player.flags.recruitLimitBonus || 0) - data.amount
          return
        case 'release':
          removeRecruit(context, data.targetId)
          return
        case 'reward': {
          const gained = api.draw(state, player, 1)
          // A reward draw cannot immediately trigger the exact skill that paid for it.
          if (gained.length && state.effects[0]?.name === 'handGained' && state.effects[0].playerId === player.id) {
            state.effects[0].excludeSkillId = data.borrowedSkillId
          }
          api.draw(state, target, 1)
          return
        }
        case 'borrow': {
          const relation = recruits(player).find(({ targetId }) => targetId === target?.id)
          const choice = target?.alive && borrowedChoices(player, target).find(item => item.value === action.value)
          if (relation && !relation.skillId && choice) {
            grantSkills(context, 'recruit:' + target.id, [choice.value])
            relation.skillId = choice.value
            api.log(state, 'skill', player.name + choice.label + '，来源是' + target.name + '。', player.id,
              { targetId: target.id, skillId: choice.value })
          }
          return
        }
        case 'decline': {
          const previous = player.flags.botObservedRecruitRefusals
          const refused = previous?.turn === state.turn.number ? previous : { turn: state.turn.number, ids: [] }
          player.flags.botObservedRecruitRefusals = refused
          if (target && !refused.ids.includes(target.id)) refused.ids.push(target.id)
          api.queue(state, ...getEvents('recruitRefused', { ...context, player, target }))
          return
        }
        case 'accept': {
          if (!target?.alive || !target.hand.length) return
          const card = take(context, player, action.cardIds[0])
          if (!card) return
          target.hand.push(card)
          offerGift({ ...context, player: target }, player, 2)
          return
        }
        case 'gift': {
          if (!target?.alive) return
          const card = take(context, player, action.cardIds[0])
          if (!card) return
          target.hand.push(card)
          if (data.remaining === 1) enlist(context, target)
          else offerGift(context, target, data.remaining - 1)
          return
        }
        default: break
      }
      if (!availableRecruit(context, target)) return
      const onPass = skillEffect(player, RECRUIT, {}, { step: 'decline', targetId: target.id })
      api.queue(state, offer(target, RECRUIT, cardChoices(target.hand), `老大：可交给${player.name}一张手牌，随后获得两张牌并成为小弟。`, {
        step: 'accept', targetId: player.id, onPass,
      }))
    },
  })

  register(33, '消息', {
    kind: 'reactive',
    events: {
      recruitRefused({ player, target }, id) {
        return target?.alive && target.hand.length ? offer(player, id, [{ value: 'reveal' }],
          `消息：可随机展示${target.name}的一张手牌。`, { targetId: target.id }) : null
      },
    },
    resolve(context, action) {
      const { api, state, player } = context
      const target = foundPlayer(context, action)
      if (!target?.alive) return
      const shown = api.randomOwnedCard(state, target, ['hand'])?.card
      if (!shown) return
      if (player.flags.recruitRefusals?.turn !== state.turn.number) player.flags.recruitRefusals = { turn: state.turn.number, ids: [] }
      player.flags.recruitRefusals.ids.push(target.id)
      show(context, target, shown)
      if (!isRed(shown) && ['trick', 'delayed'].includes(shown.type)) api.changeMaxHp(state, player, -1)
      if (shown.suit === 'spade' && shown.type === 'basic') enlist(context, target)
      if (shown.kind === 'heal') {
        api.changeMaxHp(state, player, 1)
        player.hand.push(take(context, target, shown.id))
      }
    },
  })

  function recruitResponses(context, helper, pending) {
    return responseActions(context.state, helper, { ...pending, playerId: helper.id, noRecruit: true })
      .filter((action) => action.type === 'respond' && action.cardId)
  }

  register(33, '手眼通天', {
    kind: 'reactive',
    note: '主公可请小弟使用手牌及其转化牌代打基本应答。使用独立技能或装备产生的虚拟应答仍由当事角色处理。',
    globalHooks: {
      redirectDamage({ player, target }, targetId) {
        return lord(player) && targetId === target.id && recruits(player).some((relation) => relation.targetId === target.id) ? player.id : targetId
      },
    },
    responses(context) {
      const { player, pending, state, api } = context
      if (!lord(player) || pending.noRecruit || !['dodge', 'attack', 'rescue'].includes(pending.kind)) return []
      return recruits(player).filter(({ targetId }) => {
        const helper = api.player(state, targetId)
        return helper?.alive && !pending.recruitAsked?.includes(targetId) && recruitResponses(context, helper, pending).length
      }).map(({ targetId }) => ({ targetIds: [targetId], value: 'ask' }))
    },
    resolve(context, action) {
      const { api, state, player, data, pending } = context
      if (action.value === 'ask') {
        const helper = foundPlayer(context, action)
        if (!helper?.alive) return
        const choices = recruitResponses(context, helper, pending).map(({ cardId, as, skillId }) => ({
          cardIds: [cardId], as, responseSkillId: skillId, value: 'play',
        }))
        if (!choices.length) return
        const saved = { ...pending, recruitAsked: [...(pending.recruitAsked || []), helper.id] }
        api.queue(state, offer(helper, COMMAND, choices, `手眼通天：可替${player.name}打出一张应答牌。`, {
          step: 'play', pending: saved, onPass: { type: 'resumePending', pending: saved },
        }))
        return 'handled'
      }
      const saved = data.pending
      const card = take(context, player, action.cardIds[0])
      if (!card) {
        api.queue(state, { type: 'resumePending', pending: saved })
        return
      }
      const kind = action.as || card.kind
      const conversion = { ...action, skillId: action.responseSkillId }
      if (action.as) onConversion({ ...context, pending: saved, card, kind }, conversion, card)
      api.log(state, 'respond', `${player.name}替主公打出${card.name}。`, player.id, { card, kind })
      api.queue(state, { type: 'assistedResponse', pending: saved, kind, card })
      api.queue(state, ...getEvents('cardResponded', { state, api, player, pending: saved, card, kind, action: conversion }))
      api.discard(state, card)
    },
  })

  register(41, '大傻', {
    kind: 'passive',
    note: '阵亡后继续取得回合，手牌上限为零，装备保留至下一个自己的结束阶段。体力与胜负规则按已阵亡结算。',
    events: {
      beforeDeath({ player, state }, id) {
        return !player.life && !player.flags.ghost ? skillEffect(player, id, {}, { step: 'continue' }) : null
      },
      prepare({ player }, id) {
        return player.flags.ghost && !player.flags.ghostEquipmentSpent ? skillEffect(player, id, {}, { step: 'prepare' }) : null
      },
      end({ player }, id) {
        return player.flags.ghostEquipLastTurn ? skillEffect(player, id, {}, { step: 'remove' }) : null
      },
    },
    resolve(context) {
      const { api, state, player, data } = context
      if (data.step === 'continue') {
        if (player.hp > 0 || player.flags.ghost) return
        player.hp = 0
        player.flags.ghost = true
        player.markers.ghost = 1
        api.log(state, 'death', `${player.name}阵亡后以大傻继续游戏。`, player.id, { targetId: player.id, role: player.role })
      } else if (data.step === 'prepare') player.flags.ghostEquipLastTurn = true
      else {
        delete player.flags.ghostEquipLastTurn
        player.flags.ghostEquipmentSpent = true
        for (const card of [...player.equipment]) api.discard(state, take(context, player, card.id))
      }
    },
  })

  register(57, '连营', {
    kind: 'reactive',
    note: '原角色表只列出技能名。数字版采用「失去最后一张手牌后，可摸一张牌」。',
    events: {
      handEmpty({ player }, id) {
        return offer(player, id, [{ value: 'draw' }], '连营：可因失去最后一张手牌而摸一张牌。')
      },
    },
    resolve({ api, state, player }) {
      api.draw(state, player, 1)
    },
  })
}
