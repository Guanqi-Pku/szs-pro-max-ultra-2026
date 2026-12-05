const { contextFor, responseActions } = require('./actions')
const { onConversion } = require('./skills')

const ELEMENTS = [
  { value: 'normal', element: null, label: '普通' },
  { value: 'fire', element: 'fire', label: '火焰' },
  { value: 'thunder', element: 'thunder', label: '雷电' },
]
const BASIC_FORMS = ['attack', 'dodge', 'heal', 'focus']
const TOKEN_SUITS = ['spade', 'club', 'heart', 'diamond']
const TOKEN_RANKS = 'A 2 3 4 5 6 7 8 9 10 J Q K'.split(' ')
const LITERACY_ID = 'hero_074:杨明轩小盆友'

function teachPayments(player) {
  return [...player.hand, ...player.equipment]
}

module.exports = ({ register, offer, skillEffect, ownedCards, takeCard, unusedInPlayPhase,
  markUsedInPlayPhase, logSkill, inRange, isStudent, targetOptions, singleCards, cardDefinitions, isAttack }) => {
  function promotion(context, amount) {
    const { api, state, player } = context
    const nextLevel = (player.markers.升迁 || 0) + amount
    player.markers.升迁 = nextLevel
    if (nextLevel >= 8 && !player.flags.promotedToPrincipal) {
      api.changeMaxHp(state, player, 2)
      player.flags.promotedToPrincipal = true
      logSkill(context, player.name + '升任校长，体力上限增加 2。')
    }
  }

  register(71, '升迁', {
    kind: 'passive',
    globalEvents: {
      cardUsed(context, id) {
        const { player, subject, kind } = context
        if (subject.id === player.id || !inRange(context, player, subject)) return null
        const matches = isStudent(subject) ? isAttack(kind) : kind === 'heal' || kind === 'dodge'
        return matches ? skillEffect(player, id, { value: 1 }) : null
      },
      cardResponded(context, id) {
        const { player, subject, kind } = context
        return subject.id !== player.id && !isStudent(subject) && ['heal', 'dodge'].includes(kind)
          && inRange(context, player, subject) ? skillEffect(player, id, { value: 1 }) : null
      },
    },
    events: {
      afterDealtDamage: ({ player, amount }, id) => skillEffect(player, id, { value: amount }),
    },
    resolve: (context, action) => promotion(context, action.value),
  })

  register(71, '执教', {
    kind: 'active',
    actions(context, id) {
      const { api, state, player } = context
      if (!unusedInPlayPhase(context, id)) return []
      return teachPayments(player).filter(api.isRed).flatMap(card => api.inOrder(state, player.id).filter(isStudent).flatMap(student => (
        api.inOrder(state, student.id).filter(target => inRange(context, student, target)).flatMap(target => {
          const details = { cardIds: [card.id], targetIds: [student.id], value: target.id }
          return player.markers.升迁 >= 4 ? [details, { ...details, value: 'bonus:' + target.id }] : [details]
        })
      )))
    },
    globalEvents: {
      beforeTarget(context, id) {
        const { player, target, effect } = context
        if (target.id !== player.id) return null
        return teachRedirect(context, id, effect, 'redirectTarget')
      },
      cardUsed(context, id) {
        const { player, targets, kind, effect } = context
        if (!targets.includes(player.id) || cardDefinitions[kind]?.type !== 'delayed' || !effect) return null
        return teachRedirect(context, id, effect, 'redirect')
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data?.step === 'reward') {
        if (!api.player(state, data.targetId)?.alive) {
          api.draw(state, player, 3)
          api.draw(state, api.player(state, data.studentId), 3)
        }
        return
      }
      if (data?.step === 'redirect' || data?.step === 'redirectTarget') {
        const isTargetEffect = data.step === 'redirectTarget'
        const effect = state.effects.find(effect => effect.sourceId === data.sourceId && effect.kind === data.kind
          && (data.useId === undefined || effect.useId === data.useId)
          && (isTargetEffect ? effect.targetChecked && effect.targetId === player.id
            : effect.type === 'cardPlay' && effect.targets.includes(player.id)))
        const teacher = api.player(state, action.targetIds[0])
        const card = teachPayments(player).find(card => card.id === action.cardIds[0] && !api.isRed(card))
        if (!effect || !teacher?.alive || !card) return
        api.gainHandCards(state, teacher, takeCard(context, player, card.id))
        effect.damageSourceId = player.id
        effect.damageSourceTargetId = teacher.id
        if (isTargetEffect) {
          effect.teachPreviousTargets = [...(effect.teachPreviousTargets || []), player.id]
          effect.targetId = teacher.id
          effect.targetChecked = false
          delete effect.campusImmune
          delete effect.campusAnswers
        } else {
          effect.targets = effect.targets.map(targetId => targetId === player.id ? teacher.id : targetId)
        }
        return
      }
      markUsedInPlayPhase(context, action.skillId)
      const student = api.player(state, action.targetIds[0])
      const bonus = action.value.startsWith('bonus:')
      const target = api.player(state, bonus ? action.value.slice(6) : action.value)
      api.discard(state, takeCard(context, player, action.cardIds[0]))
      api.draw(state, student, 1)
      if (bonus) player.markers.升迁--
      api.virtualAttack(state, student, target, { amount: bonus ? 2 : 1 })
      if (bonus) state.effects.splice(1, 0, skillEffect(player, action.skillId, {}, {
        step: 'reward', studentId: student.id, targetId: target.id,
      }))
    },
  })

  function teachRedirect(context, id, effect, step) {
    const { api, state, player } = context
    if (effect.sourceId === player.id) return null
    const alreadyTargeted = [...(effect.targets || []), ...(effect.teachPreviousTargets || [])]
    const targetType = cardDefinitions[effect.kind]?.target
    if (!effect.targets?.length && ['all', 'allOthers'].includes(targetType)) return null
    const teachers = api.inOrder(state, player.id).filter(target =>
      !isStudent(target) && target.id !== effect.sourceId && !alreadyTargeted.includes(target.id))
    const choices = teachPayments(player).filter(card => !api.isRed(card)).flatMap(card =>
      teachers.map(teacher => ({ targetIds: [teacher.id], cardIds: [card.id] })))
    return offer(player, id, choices, '执教：可交给一名老师一张黑色牌，将目标转给该老师。', {
      step, sourceId: effect.sourceId, kind: effect.kind, useId: effect.useId,
    })
  }

  register(71, '师道', {
    kind: 'reactive',
    globalHooks: {
      cancelTarget: ({ effect }, canceled) => canceled || Boolean(effect.campusImmune),
    },
    globalEvents: {
      beforeTarget({ player, target, kind, effect }, id) {
        if ((player.markers.升迁 || 0) < 2 || target.id === player.id || isStudent(target)
          || !(isAttack(kind) || cardDefinitions[kind]?.type === 'trick')) return null
        return offer(player, id, targetOptions([target]), '师道：可消耗 1 点升迁标记，援助这名老师。', {
          step: 'ask', sourceId: effect.sourceId, kind, useId: effect.useId,
        })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data.step === 'ask') {
        const teacher = api.player(state, action.targetIds[0])
        const promoted = player.markers.升迁 >= 6
        player.markers.升迁--
        const response = { ...data, step: 'answer', teacherId: teacher.id, principalId: player.id, promoted }
        api.queue(state, offer(teacher, action.skillId, [{ value: 'draw' }, { value: 'immune' }],
          '师道：选择摸两张牌或使此牌对你无效。', response),
        skillEffect(teacher, action.skillId, { value: 'draw' }, { ...response, step: 'fallback' }))
        return
      }
      const effect = state.effects.find(effect => effect.sourceId === data.sourceId && effect.kind === data.kind
        && (data.useId === undefined || effect.useId === data.useId)
        && (effect.targetChecked ? effect.targetId === data.teacherId : effect.type === 'cardPlay' && effect.targets.includes(data.teacherId)))
      if (!effect) return
      const answered = effect.campusAnswers ||= []
      if (answered.includes(player.id)) return
      answered.push(player.id)
      if (action.value === 'draw') api.draw(state, player, 2)
      else if (effect.targetChecked) effect.campusImmune = true
      else effect.targets = effect.targets.filter(targetId => targetId !== player.id)
      const principal = api.player(state, data.principalId)
      if (data.promoted && principal?.alive) {
        const card = api.takeOwnedCard(state, player)
        if (card) principal.hand.push(card)
      }
    },
  })

  register(71, '铁腕治校', {
    kind: 'active',
    actions: ({ player }) => player.markers.升迁 >= 8 ? [{ value: 'school' }] : [],
    globalEvents: {
      damageApplied({ state, player, effect }, id) {
        if (effect.useId === undefined) return null
        const reward = state.effects.find(next => next.type === 'skillEffect' && next.skillId === id
          && next.data?.step === 'reward' && next.data.principalId === player.id && next.data.useId === effect.useId)
        if (reward) reward.data.dealtDamage = true
        return null
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const id = action.skillId
      if (!data) {
        player.markers.升迁 -= 8
        api.queue(state, ...api.inOrder(state, player.id).map(student =>
          skillEffect(student, id, {}, { step: 'demand', principalId: player.id })))
        return
      }
      const principal = api.player(state, data.principalId)
      if (data.step === 'demand') {
        delete player.flags.schoolAttack
        const targets = api.inOrder(state, player.id).filter(target => inRange(context, player, target))
        const options = targets.flatMap(target => responseActions(state, player, schoolDemand(player, principal, target))
          .filter(action => action.type === 'respond' && action.cardId)
          .map(action => ({ targetIds: [target.id], cardIds: [action.cardId],
            as: action.as, value: action.skillId })))
        api.queue(state, offer(player, id, options, '铁腕治校：对攻击范围内的一人出杀，否则受到 1 点伤害。', {
          ...data, step: 'strike',
        }), skillEffect(player, id, {}, { ...data, step: 'fallback' }))
      } else if (data.step === 'fallback') {
        if (!player.flags.schoolAttack) api.damage(state, player, 1, principal.id)
        delete player.flags.schoolAttack
      } else if (data.step === 'reward') {
        if (data.dealtDamage || (data.useId === undefined && data.hp !== undefined && api.player(state, data.targetId)?.hp < data.hp)) {
          api.draw(state, player, 2)
        }
      } else {
        const target = api.player(state, action.targetIds[0])
        const cardId = action.cardIds[0]
        const zone = api.findZoneCard(player, cardId)
        const card = player[zone]?.find(entry => entry.id === cardId)
        if (!target?.alive || !card) return
        player.flags.schoolAttack = true
        const kind = action.as || card.kind
        const reward = skillEffect(player, id, {}, { ...data, step: 'reward' })
        api.queue(state, reward)
        reward.data.useId = api.virtualAttack(state, player, target, {
          element: cardDefinitions[kind].element, amount: 1 + Number(Boolean(card.aidFrom)), card, physicalCard: true,
        })
        takeCard(context, player, cardId)
        if (action.as) {
          const pending = schoolDemand(player, principal, target)
          onConversion(contextFor(state, player, { card, kind, pending }), { ...action, skillId: action.value }, card)
        }
      }
    },
  })

  function schoolDemand(player, principal, target) {
    return { kind: 'attack', playerId: player.id, sourceId: principal.id, targetId: target.id,
      effect: { sourceId: principal.id, targetId: target.id }, noRecruit: true }
  }

  function contraband(state, api) {
    return {
      id: 'contraband-' + ++state.createdCardCount,
      kind: 'contraband',
      name: '赃物',
      type: 'basic',
      suit: TOKEN_SUITS[api.random(state, TOKEN_SUITS.length)],
      rank: TOKEN_RANKS[api.random(state, TOKEN_RANKS.length)],
      description: '可以弃置。进入弃牌堆时，要么弃同色牌，要么接受代价。',
      packId: 'campus',
    }
  }

  register(72, '贪赃', {
    kind: 'reactive',
    events: {
      afterDamage(context, id) {
        const { api, state, player, amount } = context
        return offer(player, id, targetOptions(api.living(state)), '贪赃：可交给一名角色等量赃物。', { amount })
      },
    },
    globalEvents: {
      cardEnteredDiscard({ player, subject, card }, id) {
        if (card.kind !== 'contraband' || card.safeDiscard || !['hand', 'judgment', 'sideCards'].includes(card.fromZone)) return null
        return skillEffect(subject, id, {}, { step: 'demand', suit: card.suit, ownerId: player.id })
      },
      cardDiscarded({ player, subject, card, discardEntryEmitted }, id) {
        if (discardEntryEmitted || card.kind !== 'contraband' || card.safeDiscard ||
            !['hand', 'judgment', 'sideCards'].includes(card.fromZone)) return null
        return skillEffect(subject, id, {}, { step: 'demand', suit: card.suit, ownerId: player.id })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (!data.step) {
        const target = api.player(state, action.targetIds[0])
        for (let index = 0; index < data.amount; index++) {
          const card = contraband(state, api)
          target.hand.push(card)
          api.cardLifecycle(state, target, card, 'cardCreated')
        }
        return
      }
      const id = action.skillId
      if (data.step === 'reward') {
        api.draw(state, player, 1)
        if (action.value === 'replace') {
          const cards = [...player.hand]
          for (const card of cards) {
            if (card.kind === 'contraband') card.safeDiscard = true
            api.discard(state, takeCard(context, player, card.id))
          }
          api.draw(state, player, cards.length)
          api.changeMaxHp(state, player, -1)
        }
        return
      }
      if (data.step === 'demand') {
        const sameColor = ownedCards(player).filter(card => api.isRed(card) === api.isRed({ suit: data.suit }))
        const options = [...singleCards(sameColor, 'discard'), { value: 'damage' }, { value: 'replace' }]
        const resolution = { ...data, step: 'pay', ticket: ++state.createdCardCount }
        api.queue(state, offer(player, id, options, '赃物：弃置同色牌、接受伤害，或接受伤害后整理手牌与体力上限。', resolution),
          skillEffect(player, id, { value: 'damage' }, { ...resolution, step: 'fallback' }))
        return
      }
      if (data.step === 'fallback' && player.flags.lastContraband >= data.ticket) return
      player.flags.lastContraband = data.ticket
      if (action.value === 'discard') {
        api.discard(state, takeCard(context, player, action.cardIds[0]))
        return
      }
      api.queue(state, skillEffect(player, id, { value: action.value }, { ...data, step: 'reward' }))
      api.damage(state, player, 1, null)
    },
  })

  register(72, '落马', {
    kind: 'passive',
    globalEvents: {
      dying: ({ player, subject }, id) => skillEffect(player, id, { value: subject.hand.length }),
    },
    resolve({ api, state, player }, action) {
      for (let index = 0; index < action.value; index++) {
        const card = contraband(state, api)
        state.deck.push(card)
        api.cardLifecycle(state, player, card, 'cardCreated')
      }
    },
  })

  function removed(player) {
    return player.sideCards.filter(card => card.physicallyRemoved)
  }

  function physicsMarks(context, count) {
    const { player } = context
    player.markers.Phys = (player.markers.Phys || 0) + count
  }

  register(73, 'Phys', {
    kind: 'active',
    actions({ api, state, player }) {
      if ((player.markers.Phys || 0) < 2) return []
      return [
        ...api.living(state).map(target => ({ targetIds: [target.id], value: 'link' })),
        ...singleCards(ownedCards(player), 'extract'),
        ...api.living(state).flatMap(owner => removed(owner).map(card => ({
          targetIds: [owner.id], cardIds: [card.id], value: 'return',
        }))),
      ]
    },
    globalEvents: {
      cardCreated: ({ player }, id) => skillEffect(player, id, {}, { step: 'count' }),
      cardRemoved: ({ player }, id) => skillEffect(player, id, {}, { step: 'count' }),
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data?.step === 'count') {
        physicsMarks(context, 1)
        return
      }
      player.markers.Phys -= 2
      if (action.value === 'link') api.player(state, action.targetIds[0]).linked = true
      if (action.value === 'extract') {
        const card = takeCard(context, player, action.cardIds[0])
        if (card) {
          card.physicallyRemoved = true
          player.sideCards.push(card)
          api.cardLifecycle(state, player, card, 'cardRemoved')
        }
      }
      if (action.value === 'return') {
        const card = takeCard(context, api.player(state, action.targetIds[0]), action.cardIds[0])
        if (card) {
          delete card.physicallyRemoved
          state.deck.push(card)
          api.cardLifecycle(state, player, card, 'cardCreated')
        }
      }
      if (player.flags.lastPhysOption && player.flags.lastPhysOption !== action.value) api.draw(state, player, 1, true)
      player.flags.lastPhysOption = action.value
    },
  })

  register(73, 'Bio', {
    kind: 'reactive',
    globalEvents: {
      beforeDamage(context, id) {
        const { player, source, target, element, effect } = context
        const outgoing = source?.id === player.id
        const incoming = target.id === player.id && !outgoing
        if ((!outgoing && !incoming) || (outgoing && !player.hand.length) || (incoming && !removed(player).length)) return null
        const options = ELEMENTS.filter(option => option.element !== (element || null))
          .map(({ value }) => ({ value }))
        return offer(player, id, options, 'Bio：交换你的手牌与移除区，改变此次伤害的属性。', {
          outgoing, damageId: effect.damageId,
        })
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      const damage = api.pendingDamage(state, data.damageId)
      if (!damage) return
      damage.element = ELEMENTS.find(option => option.value === action.value).element
      if (data.outgoing) {
        for (const entry of [...player.hand]) {
          const card = takeCard(context, player, entry.id)
          card.physicallyRemoved = true
          player.sideCards.push(card)
          api.cardLifecycle(state, player, card, 'cardRemoved')
        }
      } else {
        const cards = removed(player)
        for (const card of cards) {
          takeCard(context, player, card.id)
          delete card.physicallyRemoved
          player.hand.push(card)
          api.cardLifecycle(state, player, card, 'cardCreated')
        }
      }
    },
  })

  function literacy(player, turn) {
    const usage = player.flags.literacy
    return usage?.round === turn.round ? usage : { round: turn.round, forms: [] }
  }

  function literacyUpgrades(player) {
    return player.flags.literacyUpgrades || []
  }

  register(74, '文数', {
    kind: 'active',
    transforms({ player, state }, card) {
      const originalForm = isAttack(card.kind) ? 'attack' : card.kind
      if (!BASIC_FORMS.includes(originalForm)) return []
      const usage = literacy(player, state.turn)
      if (usage.forms.length >= 2) return []
      return BASIC_FORMS.filter(kind => kind !== originalForm && !usage.forms.includes(kind))
    },
    onConversion(context, action) {
      const { state, player, api, pending } = context
      const usage = literacy(player, state.turn)
      usage.forms.push(action.as)
      player.flags.literacy = usage
      const upgrades = literacyUpgrades(player)
      if (action.as === 'heal' && upgrades.includes('heal')) api.draw(state, player, 1)
      if (action.as === 'dodge' && upgrades.includes('dodge')) {
        const source = api.player(state, pending?.sourceId)
        if (source?.alive && source.hand.length) {
          const card = api.takeOwnedCard(state, source, ['hand'])
          if (card) player.hand.push(card)
        }
      }
      if (action.as === 'focus' && upgrades.includes('focus')) {
        player.flags.extraAttacks = (player.flags.extraAttacks || 0) + 1
      }
      player.flags.literacyCount = (player.flags.literacyCount || 0) + 1
      if (player.flags.literacyCount === 4) {
        player.flags.literacyCount = 0
        const choices = BASIC_FORMS.filter(kind => !upgrades.includes(kind)).map(value => ({ value }))
        if (choices.length) api.queue(state,
          offer(player, LITERACY_ID, choices, '文数：选择一个基本牌效果激活。', { step: 'upgrade' }),
          skillEffect(player, LITERACY_ID, choices[0], { step: 'upgradeFallback', size: upgrades.length }))
      }
    },
  })

  register(74, '杨明轩小盆友', {
    kind: 'reactive',
    hooks: {
      handLimit: ({ player }, count) => count + literacyUpgrades(player).length + 1,
      attackTargetCount: ({ player, skillId }, count) => literacyUpgrades(player).includes('attack')
        && skillId === 'hero_074:文数' ? count + 1 : count,
      damageReceived({ player }, amount) {
        const upgrades = literacyUpgrades(player)
        if (amount <= 0 || !upgrades.length) return amount
        const selected = upgrades.indexOf(player.flags.literacyPrevention)
        upgrades.splice(Math.max(0, selected), 1)
        delete player.flags.literacyPrevention
        return amount - 1
      },
    },
    events: {
      beforeDamage({ player, amount }, id) {
        const choices = literacyUpgrades(player).map(value => ({ value }))
        return amount > 0 ? offer(player, id, choices, '选择移除的效果，防止 1 点伤害。', { step: 'prevent' }) : null
      },
    },
    resolve({ player, data }, action) {
      if (data.step === 'prevent') player.flags.literacyPrevention = action.value
      if (data.step === 'upgrade') (player.flags.literacyUpgrades ||= []).push(action.value)
      if (data.step === 'upgradeFallback' && literacyUpgrades(player).length === data.size) {
        (player.flags.literacyUpgrades ||= []).push(action.value)
      }
    },
  })

  register(75, '神观', {
    kind: 'reactive',
    globalEvents: {
      prepare(context, id) {
        const { player, subject } = context
        if (!player.hand.length || subject.id === player.id || inRange(context, player, subject) || !inRange(context, subject, player)) return null
        return offer(player, id, [{ value: 'look' }], '神观：可观看该角色的手牌，然后交给其一张手牌。', {
          step: 'look', targetId: subject.id,
        })
      },
      end(context, id) {
        const { api, player, subject } = context
        if (player.flags.divineLook !== subject.id || !api.ownedCount(subject)) return null
        return [offer(player, id, [{ value: 'take' }], '神观：可获得 ' + subject.name + ' 的一张区域牌。', {
          step: 'take', targetId: subject.id,
        }), skillEffect(player, id, {}, { step: 'clear' })]
      },
    },
    resolve(context, action) {
      const { api, state, player, data } = context
      if (data.step === 'clear') {
        delete player.flags.divineLook
        return
      }
      const target = api.player(state, data.targetId)
      if (!target?.alive) return
      if (data.step === 'look') {
        const choices = singleCards(player.hand)
        if (!choices.length) return
        const gift = { step: 'gift', targetId: target.id }
        api.queue(state, offer(player, action.skillId, choices, '神观：请选择要交给该角色的一张手牌。', {
          ...gift, privateCards: [...target.hand], onPass: skillEffect(player, action.skillId, choices[0], gift),
        }))
        return
      }
      if (data.step === 'gift') {
        const card = takeCard(context, player, action.cardIds[0])
        if (card) {
          api.gainHandCards(state, target, card)
          player.flags.divineLook = target.id
        }
      } else {
        const card = api.takeOwnedCard(state, target)
        if (card) player.hand.push(card)
        delete player.flags.divineLook
      }
    },
  })

  register(75, '神取', {
    kind: 'active',
    actions(context, id) {
      const { api, state, player } = context
      return targetOptions(api.inOrder(state, player.id)
        .filter(target => api.ownedCount(target) && unusedInPlayPhase(context, id + target.id)
          && inRange(context, player, target) && !inRange(context, target, player)))
    },
    resolve(context, action) {
      const { api, state, player } = context
      const target = api.player(state, action.targetIds[0])
      const card = api.takeOwnedCard(state, target)
      if (card) player.hand.push(card)
      markUsedInPlayPhase(context, action.skillId + target.id)
    },
  })

  function watchOffer({ player }, id) {
    return offer(player, id, singleCards(player.hand), '神望：可替换置于角色旁的一张牌。')
  }

  function watchSuit(player) {
    return player.sideCards.find(card => card.divineWatch)?.suit
  }

  register(75, '神望', {
    kind: 'reactive',
    hooks: {
      attackRange({ player }, distance) {
        const suit = watchSuit(player)
        if (suit === 'spade') return distance + player.hand.length
        if (suit === 'heart') return distance - player.hand.length
        return distance
      },
      distanceTo: ({ player }, distance) => watchSuit(player) === 'club' ? distance + player.hand.length
        : watchSuit(player) === 'diamond' ? distance - player.hand.length : distance,
    },
    events: { prepare: watchOffer, end: watchOffer },
    resolve(context, action) {
      const { api, state, player } = context
      const previous = player.sideCards.find(card => card.divineWatch)
      if (previous) {
        takeCard(context, player, previous.id)
        delete previous.divineWatch
        api.discard(state, previous)
      }
      const card = takeCard(context, player, action.cardIds[0])
      if (card) player.sideCards.push({ ...card, divineWatch: true })
    },
  })

  require('./skills-late-studio')({ register, offer, skillEffect, ownedCards, takeCard, unusedInPlayPhase,
    markUsedInPlayPhase, logSkill, inRange, isStudent, targetOptions, singleCards, cardDefinitions, isAttack })
}
