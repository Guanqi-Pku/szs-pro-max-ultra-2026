const { forcedAttacks } = require('./actions')
const { arrangeDeckOffer, placeDeckCards } = require('./deck-arrangement')
const { RANKS, SUITS, cardDefinitions, isAttack, isRed, rankValue, rulesCardName } = require('./cards')

module.exports = ({ register, offer, skillEffect }) => {
  const others = (c) => c.api.inOrder(c.state, c.player.id)
  const alive = (c) => c.api.living(c.state)
  const people = (c, test = () => true) => others(c).filter(test).map((p) => ({ targetIds: [p.id] }))
  const target = (c, a) => c.api.player(c.state, a.targetIds?.[0] || c.data?.targetId)
  const ready = (c, id) => c.player.usedSkills[id] !== c.state.turn.number
  const use = (c, id) => { c.player.usedSkills[id] = c.state.turn.number }
  const take = (c, id) => c.api.removeZoneCard(c.state, c.player, c.api.findZoneCard(c.player, id), id)
  const discard = (c, card) => c.api.discard(c.state, card)
  const trash = (c, id) => discard(c, take(c, id))
  const handOptions = (c, test = () => true) => c.player.hand.filter(test).map((p) => ({ cardIds: [p.id] }))
  const give = (c, target, ...cards) => c.api.gainHandCards(c.state, target, ...cards)
  const disabled = (c, id) => c.player.disabledSkills.includes(id)
  const suits = (c, tag) => c.player.sideCards.filter((card) => card[tag])

  function disciplineStore(c, id, remaining) {
    if (remaining <= 0) return
    c.api.queue(c.state, offer(c.player, id, [{ value: 'store' }], '自律：可移动一张场上的牌，然后收取一张「冲」。', { remaining }))
  }

  register(19, '自律', {
    kind: 'reactive',
    events: {
      beforeDiscard(c, id) {
        if (c.state.turn.plays || c.state.turn.skipPlay) return null
        const singles = handOptions(c)
        const pairs = c.player.hand.flatMap((card, index) => c.player.hand.slice(index + 1)
          .map(second => ({ cardIds: [card.id, second.id] })))
        return offer(c.player, id, [...singles, ...pairs], '自律：将一至两张手牌置为乐不思蜀，跳过弃牌。')
      },
      delayedResolved: (c, id) => c.kind === 'skipPlay' && c.effective && c.card.discipline
        ? skillEffect(c.player, id, { value: 'count' }) : null,
      afterJudgment: (c, id) => c.state.turn.disciplineHits
        ? skillEffect(c.player, id, { value: 'beginStore' }, { remaining: c.state.turn.disciplineHits }) : null,
    },
    resolve(c, a) {
      if (a.value === 'count') {
        c.state.turn.disciplineHits = (c.state.turn.disciplineHits || 0) + 1
        return
      }
      if (a.value === 'beginStore') {
        delete c.state.turn.disciplineHits
        disciplineStore(c, a.skillId, c.data.remaining)
        return
      }
      if (a.value === 'store' && c.data?.remaining) {
        const { options, cards } = fieldMoves(c)
        const data = { remaining: c.data.remaining }
        const finish = skillEffect(c.player, a.skillId, { value: 'takeUrge' }, data)
        c.api.queue(c.state, offer(c.player, a.skillId, options, '自律：可移动一张装备区或判定区的牌。', {
          ...data, cards, onPass: finish,
        }) || finish)
        return
      }
      if (a.value === 'move' || a.value === 'takeUrge' || a.value === 'store') {
        if (a.value === 'move') moveFieldCard(c, a)
        const card = c.api.takeTop(c.state)
        if (card) c.player.sideCards.push({ ...card, urge: true })
        disciplineStore(c, a.skillId, (c.data?.remaining || 1) - 1)
        return
      }
      for (const id of a.cardIds) {
        const card = c.api.removeZoneCard(c.state, c.player, 'hand', id)
        if (card) {
          c.state.turn.skipDiscard = true
          c.player.judgment.push({ ...card, effectiveKind: 'skipPlay', originId: c.player.id, discipline: true })
        }
      }
    },
  })

  function distributeUrges(c, id, assigned = []) {
    const remaining = suits(c, 'urge').filter(card => !assigned.some(item => item.cardId === card.id))
    if (!remaining.length) {
      c.api.queue(c.state, skillEffect(c.player, id, { value: 'settle' }, { assigned }))
      return
    }
    const options = remaining.flatMap(card => others(c).map(p => ({ value: 'assign', cardIds: [card.id], targetIds: [p.id] })))
    if (options.length) c.api.queue(c.state, offer(c.player, id, options, '纵欲：选择一张「冲」及承受伤害的角色。', {
      assigned, onPass: skillEffect(c.player, id, options[0], { assigned }),
    }))
  }

  function urgeTrigger(c, id) {
    return !c.effect.urge && suits(c, 'urge').length ? skillEffect(c.player, id, { value: 'begin' }) : null
  }

  register(19, '纵欲', {
    kind: 'passive',
    note: '红桃「冲」先收入手牌；其余逐张分配，汇总每名目标的火焰伤害。超过两张的部分累加，并另加两点处罚。',
    events: { afterDamage: urgeTrigger, afterDealtDamage: urgeTrigger },
    resolve(c, a) {
      if (a.value === 'begin') {
        for (const entry of suits(c, 'urge').filter(card => card.suit === 'heart')) {
          const card = take(c, entry.id)
          delete card.urge
          give(c, c.player, card)
        }
        if (suits(c, 'urge').length) distributeUrges(c, a.skillId)
        return
      }
      if (a.value === 'assign' || !a.value && a.targetIds?.length) {
        const recipient = target(c, a)
        const assigned = c.data?.assigned || []
        const card = suits(c, 'urge').find(card => card.id === a.cardIds?.[0])
        if (!recipient?.alive || !card || assigned.some(item => item.cardId === card.id)) {
          distributeUrges(c, a.skillId, assigned)
          return
        }
        distributeUrges(c, a.skillId, [...assigned, { targetId: recipient.id, cardId: card.id }])
        return
      }
      if (a.value === 'settle') {
        const counts = new Map()
        for (const { targetId, cardId } of c.data.assigned) {
          const card = suits(c, 'urge').find(card => card.id === cardId)
          if (!card) continue
          const moved = take(c, card.id)
          delete moved.urge
          discard(c, moved)
          if (c.api.player(c.state, targetId)?.alive) counts.set(targetId, (counts.get(targetId) || 0) + 1)
        }
        const excess = [...counts.values()].reduce((sum, count) => sum + Math.max(0, count - 2), 0)
        if (excess) c.api.queue(c.state, skillEffect(c.player, a.skillId, { value: 'penalty' }, { amount: 2 + excess }))
        for (const peer of c.api.inOrder(c.state, c.player.id).reverse()) {
          if (counts.has(peer.id)) c.api.damage(c.state, peer, counts.get(peer.id), c.player.id, { element: 'fire', urge: true })
        }
        return
      }
      if (a.value === 'penalty') {
        const choices = [{ value: 'health', label: '纵欲：失去体力' }, { value: 'maxHealth', label: '纵欲：失去体力上限' }]
        c.api.queue(c.state, offer(c.player, a.skillId, choices, `纵欲：失去 ${c.data.amount} 点体力或体力上限。`, {
          ...c.data, onPass: skillEffect(c.player, a.skillId, choices[0], c.data),
        }))
        return
      }
      if (a.value === 'maxHealth') c.api.changeMaxHp(c.state, c.player, -c.data.amount)
      else if (a.value === 'health') c.api.loseHp(c.state, c.player, c.data.amount)
    },
  })
  register(20, '秋成', {
    kind: 'reactive',
    events: {
      beforeDraw(c, id) {
        const all = others(c)
        const sizes = all.map((p) => p.hand.length)
        const minimum = Math.min(...sizes)
        const maximum = Math.max(...sizes)
        return offer(c.player, id, people(c, (p) => [minimum, maximum].includes(p.hand.length)), '多摸两张牌，若多于五张，将一半交给指定角色。')
      },
      afterDraw: (c, id) => c.player.flags.autumn?.turn === c.state.turn.number && c.player.hand.length > 5 ?
        skillEffect(c.player, id, { value: 'share' }, { targetId: c.player.flags.autumn.targetId }) : null,
    },
    hooks: { drawCount: (c, n) => c.player.flags.autumn?.turn === c.state.turn.number ? n + 2 : n },
    note: '赠牌时逐张从全部手牌中选择。',
    resolve(c, a) {
      const recipient = target(c, a)
      if (!recipient?.alive) return
      if (a.value === 'share' || a.value === 'shareCard') {
        const count = a.value === 'share' ? Math.floor(c.player.hand.length / 2) : c.data.count
        const selected = c.data.selected || []
        if (a.cardIds?.length) selected.push(a.cardIds[0])
        const options = handOptions(c, card => !selected.includes(card.id)).map(option => ({ ...option, value: 'shareCard' }))
        if (selected.length < count && options.length) {
          const data = { targetId: recipient.id, count, selected }
          c.api.queue(c.state, offer(c.player, a.skillId, options, '秋成：请选择还需交出的 ' + (count - selected.length) + ' 张牌。', {
            ...data, onPass: skillEffect(c.player, a.skillId, options[0], data),
          }))
        } else give(c, recipient, ...selected.map(id => c.api.removeZoneCard(c.state, c.player, 'hand', id)))
      } else c.player.flags.autumn = { targetId: recipient.id, turn: c.state.turn.number }
    },
  })
  register(20, '复读', {
    kind: 'reactive',
    globalEvents: {
      afterDiscard: (c, id) => c.subject.id !== c.player.id && c.cards.length ?
        offer(c.player, id, c.cards.map((p) => ({ cardIds: [p.id] })), '选一张还给弃牌者，获得其余牌。', { cards: c.cards, targetId: c.subject.id }) : null,
    },
    resolve(c, a) {
      const recipient = target(c, a)
      for (const item of c.data.cards) {
        give(c, item.id === a.cardIds[0] ? recipient : c.player, c.api.removeCard(c.state.discard, item.id))
      }
    },
  })
  register(21, '热血', {
    kind: 'passive',
    hooks: {
      immuneTarget: (c, result) => c.kind === 'skipPlay' || result,
      replaceKind: (c, kind) => kind === 'focus' && !c.player.flags.grown ? 'attack' : kind,
    },
  })
  register(21, '渐秃', {
    kind: 'active',
    events: { setup: (c, id) => skillEffect(c.player, id, { value: 'start' }) },
    actions: (c) => ['weapon', 'armor', 'offense', 'defense'].filter((slot) => !c.player.disabledSlots.includes(slot))
      .flatMap((slot) => [{ value: slot }, ...(c.player.equipment.some((card) => card.slot === slot) && c.player.maxHp > 1 ? [{ value: `study-${slot}` }] : [])]),
    resolve(c, a) {
      if (a.value === 'start') { c.player.disabledSlots.push('accessory'); return }
      const slot = a.value.replace('study-', '')
      const equipment = c.player.equipment.find((card) => card.slot === slot)
      if (a.value.startsWith('study-') && equipment) {
        c.player.sideCards.push({ ...take(c, equipment.id), study: true, public: true })
        c.api.changeMaxHp(c.state, c.player, -1)
      } else {
        if (equipment) trash(c, equipment.id)
        if (slot === 'weapon') c.player.flags.extraAttacks = (c.player.flags.extraAttacks || 0) + 3
        else if (slot === 'armor') c.api.draw(c.state, c.player, 3)
        else c.player.flags.noDistanceTurn = c.state.turn.number
      }
      c.player.disabledSlots.push(slot)
    },
    hooks: { ignoreDistance: (c, n) => c.player.flags.noDistanceTurn === c.state.turn.number || n },
  })
  register(21, '勤学', {
    kind: 'passive',
    hooks: {
      handLimit: (c, n) => n + suits(c, 'study').length,
      drawCount: (c, n) => n + Number(suits(c, 'study').length >= 2),
    },
    note: '「学」提供对应的装备效果，并留在角色旁。',
  })
  register(21, '成长', {
    kind: 'passive',
    events: { prepare: (c, id) => c.player.disabledSlots.length >= 5 && !c.player.flags.grown ? skillEffect(c.player, id) : null },
    hooks: { handLimit: (c, n) => c.player.flags.grown ? 1 : n },
    resolve(c) {
      c.player.flags.grown = true
      if (suits(c, 'study').length <= c.player.maxHp / 2) c.player.disabledSkills.push('hero_021:热血')
    },
  })
  register(21, '自学', {
    kind: 'active',
    transforms: (c, card) => c.player.flags.grown && !disabled(c, 'hero_021:热血') && card.type === 'equipment' ? ['drawTwo', 'heal'] : [],
  })
  register(21, '领导', {
    kind: 'active',
    actions: (c) => c.player.flags.grown && disabled(c, 'hero_021:热血') ? handOptions(c, (card) => card.type === 'equipment')
      .flatMap(({ cardIds }) => people(c, (p) => !p.disabledSlots.includes(c.player.hand.find((card) => card.id === cardIds[0]).slot))
        .map((option) => ({ ...option, cardIds }))) : [],
    resolve(c, a) {
      const recipient = target(c, a)
      c.api.putEquipment(c.state, recipient, take(c, a.cardIds[0]))
      give(c, c.player, c.api.takeOwnedCard(c.state, recipient))
    },
  })
  function fieldMoves(c) {
    const options = []
    const cards = []
    for (const from of alive(c)) for (const zone of ['equipment', 'judgment']) for (const card of from[zone]) {
      const recipients = alive(c).filter(to => to !== from && (zone === 'equipment'
        ? !to.disabledSlots.includes(card.slot) && !to.equipment.some(item => item.slot === card.slot)
        : !to.judgment.some(item => (item.effectiveKind || item.kind) === (card.effectiveKind || card.kind))))
      if (recipients.length) cards.push(card)
      for (const to of recipients) options.push({ value: 'move', targetIds: [to.id], cardIds: [card.id] })
    }
    return { cards, options }
  }

  function moveFieldCard(c, a) {
    const to = target(c, a)
    if (!fieldMoves(c).options.some(option => option.cardIds[0] === a.cardIds[0] && option.targetIds[0] === to?.id)) return
    const from = alive(c).find(p => ['equipment', 'judgment'].includes(c.api.findZoneCard(p, a.cardIds[0])))
    const zone = c.api.findZoneCard(from, a.cardIds[0])
    const card = c.api.removeZoneCard(c.state, from, zone, a.cardIds[0])
    if (zone === 'equipment') c.api.putEquipment(c.state, to, card)
    else to.judgment.push(card)
  }

  function originalSteal(c, id, selected = []) {
    const options = others(c).filter(p => !selected.includes(p.id) && c.api.ownedCount(p))
      .map(p => ({ value: 'take', targetIds: [p.id] }))
    return offer(c.player, id, options, '原神：可选择一名角色并获得其一张牌，最多选择两名。', { selected })
  }

  function storeOriginal(c, id, count) {
    const options = c.player.hand.map(card => ({ value: 'store', cardIds: [card.id] }))
    const data = { count }
    if (count > 0 && options.length) c.api.queue(c.state,
      offer(c.player, id, options, '原神：选择一张手牌置于武将旁作为「原」。', {
        ...data, onPass: skillEffect(c.player, id, options[0], data),
      }))
  }

  register(22, '原神', {
    kind: 'reactive',
    note: '各阶段即将开始时可弃一张手牌或装备跳过。没有目标可选时直接跳过；弃牌阶段的「原」从全部手牌中选择。',
    events: Object.fromEntries([
      ['beforeJudge', 'judge', '判定'], ['beforeDraw', 'draw', '摸牌'],
      ['playStart', 'play', '出牌'], ['beforeDiscard', 'discard', '弃牌'],
    ].map(([event, value, phase]) => [event, (c, id) => offer(c.player, id,
      [...c.player.hand, ...c.player.equipment].map(card => ({ cardIds: [card.id], value })),
      `原神：弃一张牌，跳过${phase}阶段。`)])),
    resolve(c, a) {
      const id = a.skillId
      if (a.value === 'move') return moveFieldCard(c, a)
      if (a.value === 'take') {
        const from = target(c, a)
        if (!from?.alive) return
        const available = [...from.equipment, ...from.judgment]
        const options = available.map(card => ({ cardIds: [card.id], value: 'collect' }))
        if (from.hand.length) options.push({ value: 'collectHand', label: '原神：随机获得一张手牌' })
        c.api.queue(c.state, offer(c.player, id, options, '原神：选择要获得的牌。', {
          targetId: from.id, cards: available, selected: c.data.selected,
          onPass: options.length ? skillEffect(c.player, id, options[0], { targetId: from.id, selected: c.data.selected }) : null,
        }))
        return
      }
      if (a.value === 'collect' || a.value === 'collectHand') {
        const from = target(c, a)
        const zone = from && c.api.findZoneCard(from, a.cardIds?.[0])
        const card = a.value === 'collectHand' ? from?.alive && c.api.takeOwnedCard(c.state, from, ['hand']) :
          ['equipment', 'judgment'].includes(zone) ? c.api.removeZoneCard(c.state, from, zone, a.cardIds[0]) : null
        if (!card) return
        delete card.effectiveKind
        delete card.originId
        give(c, c.player, card)
        if (!c.data.selected.length) c.api.queue(c.state, originalSteal(c, id, [from.id]))
        return
      }
      if (a.value === 'revealHand') {
        const from = target(c, a)
        if (!from?.alive || !from.hand.length) return
        const cards = [...from.hand]
        c.api.log(c.state, 'reveal', `${from.name}为原神展示手牌。`, from.id, { cards })
        const options = cards.flatMap(card => alive(c).filter(p => p !== from)
          .map(p => ({ value: 'give', cardIds: [card.id], targetIds: [p.id] })))
        c.api.queue(c.state, offer(c.player, id, options, '原神：选择一张展示牌及其接收者。', { cards, fromId: from.id }))
        return
      }
      if (a.value === 'give') {
        const from = c.api.player(c.state, c.data.fromId)
        const to = target(c, a)
        if (!to?.alive || !from?.alive) return
        const card = c.api.removeZoneCard(c.state, from, 'hand', a.cardIds[0])
        if (!card) return
        if (card.type === 'equipment') c.api.virtualCard(c.state, to, card.kind, [], { card, physicalCard: true, skillId: id })
        else give(c, to, card)
        return
      }
      if (a.value === 'drawAndStore') {
        c.api.draw(c.state, c.player, c.data.count)
        storeOriginal(c, id, c.data.count)
        return
      }
      if (a.value === 'store') {
        const card = c.api.removeZoneCard(c.state, c.player, 'hand', a.cardIds[0])
        if (!card) return
        c.player.sideCards.push({ ...card, original: true })
        storeOriginal(c, id, c.data.count - 1)
        return
      }
      if (!['hand', 'equipment'].includes(c.api.findZoneCard(c.player, a.cardIds[0]))) return
      const progress = c.state.turn.originalSkips = (c.state.turn.originalSkips || 0) + 1
      if (a.value === 'judge') {
        c.state.turn.skipJudge = true
        const { options, cards } = fieldMoves(c)
        c.api.queue(c.state, offer(c.player, id, options, '原神：选择场上一张牌及其接收者。', { cards }))
      }
      if (a.value === 'draw') {
        c.state.turn.skipDraw = true
        c.api.queue(c.state, originalSteal(c, id))
      }
      if (a.value === 'play') {
        c.state.turn.skipPlay = true
        c.api.queue(c.state, { type: 'beginDiscard' })
        const options = alive(c).filter(p => p.hand.length).map(p => ({ targetIds: [p.id], value: 'revealHand' }))
        c.api.queue(c.state, offer(c.player, id, options, '原神：选择一名角色展示全部手牌。', {
          onPass: options.length ? skillEffect(c.player, id, options[0], {}) : null,
        }))
      }
      if (a.value === 'discard') {
        c.state.turn.skipDiscard = true
        c.api.queue(c.state, skillEffect(c.player, id, { value: 'drawAndStore' }, { count: progress }))
      }
      trash(c, a.cardIds[0])
    },
  })
  register(22, '启动', {
    kind: 'reactive',
    events: {
      beforeTarget: (c, id) => c.source?.alive && c.source !== c.player && (isAttack(c.kind) || cardDefinitions[c.kind]?.type === 'trick')
        ? offer(c.player, id, suits(c, 'original').map(card => ({ cardIds: [card.id] })),
          '启动：失去一点体力并弃置一张「原」，令此牌对自己无效。', {
            targetId: c.source.id, useId: c.effect.useId, incomingId: c.card.id,
          }) : null,
    },
    hooks: {
      cancelTarget(c, value) {
        const launched = c.player.flags.launch
        if (!launched || (launched !== true && (launched.sourceId !== c.source?.id ||
            (launched.useId != null ? launched.useId !== c.effect?.useId : launched.incomingId !== c.card?.id)))) return value
        delete c.player.flags.launch
        return true
      },
    },
    resolve(c, a) {
      const recipient = target(c, a)
      if (a.value === 'punish') {
        if (!recipient?.alive) return
        const card = c.api.takeOwnedCard(c.state, recipient)
        if (card) {
          discard(c, card)
          if (isRed(card) === isRed(c.data.spent)) c.api.draw(c.state, c.player, 1)
          if (card.suit === c.data.spent.suit) c.api.heal(c.state, c.player, 1)
        }
        return
      }
      const original = suits(c, 'original').find(card => card.id === a.cardIds[0])
      if (!original) return
      const spent = take(c, original.id)
      delete spent.original
      c.player.flags.launch = { sourceId: recipient?.id, useId: c.data.useId, incomingId: c.data.incomingId }
      c.api.queue(c.state, skillEffect(c.player, a.skillId, { value: 'punish' }, { targetId: recipient?.id, spent }))
      discard(c, spent)
      c.api.loseHp(c.state, c.player, 1)
    },
    note: '先支付体力并处理濒死，再结算弃置来源区域内一张牌及奖励。来源有多张牌时随机弃置。',
  })
  function studentExchange(c, id, used = []) {
    const available = card => !used.includes(card.id)
    const options = suits(c, 'student').filter(available).flatMap(student =>
      c.player.hand.filter(available).map(card => ({ cardIds: [card.id, student.id], value: 'exchange' })))
    return offer(c.player, id, options, '选拔：选择一张手牌和一名竞赛学生交换，可继续交换不同的牌。', { used })
  }

  register(23, '选拔', {
    kind: 'passive',
    events: {
      setup: (c, id) => skillEffect(c.player, id, { value: 'fill' }),
      afterDraw: (c, id) => c.state.turn.skipDraw ? null : studentExchange(c, id),
      afterDiscard: (c, id) => studentExchange(c, id),
    },
    resolve(c, a) {
      if (a.value === 'fill') {
        for (let i = 0; i <= c.state.players.length; i++) {
          const card = c.api.takeTop(c.state)
          if (card) c.player.sideCards.push({ ...card, student: true })
        }
        c.api.queue(c.state, studentExchange(c, a.skillId))
        return
      }
      const [replacementId, studentId] = a.cardIds
      const card = suits(c, 'student').find(item => studentId ? item.id === studentId : true)
      const replacement = c.player.hand.find(item => item.id === replacementId)
      if (!card || !replacement) return
      const subject = take(c, card.id)
      delete subject.student
      c.player.sideCards.push({ ...take(c, replacement.id), student: true })
      give(c, c.player, subject)
      c.api.queue(c.state, studentExchange(c, a.skillId, [...(c.data?.used || []), subject.id, replacement.id]))
    },
  })

  function cancelClassOffer(c, id) {
    const selected = c.player.flags.classCancelledIds || []
    const options = suits(c, 'student').flatMap(card => alive(c).filter(p => !selected.includes(p.id))
      .map(p => ({ cardIds: [card.id], targetIds: [p.id] })))
    return offer(c.player, id, options, '停课：移去一名竞赛学生并保护一名角色，直至你的下回合开始。')
  }

  register(23, '停课', {
    kind: 'reactive',
    events: { end: cancelClassOffer },
    globalHooks: {
      damage(c, n) {
        const legacy = c.player.flags.classCancelled
        const protectedTarget = c.player.flags.classCancelledIds?.includes(c.target.id) ||
          (legacy?.id === c.target.id && legacy.turn >= c.state.turn.number)
        return protectedTarget && c.element !== 'thunder' ? 0 : n
      },
    },
    resolve(c, a) {
      const recipient = target(c, a)
      const card = suits(c, 'student').find(item => a.cardIds?.length ? item.id === a.cardIds[0] : true)
      if (!recipient?.alive || !card) return
      const selected = c.player.flags.classCancelledIds ||= []
      if (selected.includes(recipient.id)) return
      selected.push(recipient.id)
      trash(c, card.id)
      c.api.queue(c.state, cancelClassOffer(c, a.skillId))
    },
  })

  register(23, '独占', {
    kind: 'active',
    actions(c) {
      const students = suits(c, 'student')
      return alive(c).filter(p => p.hand.length <= 1).flatMap(p => students.flatMap((card, index) =>
        p.hand.length === 0 ? [{ targetIds: [p.id], cardIds: [card.id] }] :
          students.slice(index + 1).map(second => ({ targetIds: [p.id], cardIds: [card.id, second.id] }))))
    },
    resolve(c, a) {
      const p = target(c, a)
      for (const id of a.cardIds) trash(c, id)
      c.api.flip(c.state, p)
    },
  })
  register(24, '偏科', {
    kind: 'reactive',
    events: {
      cardUsed: (c, id) => offer(c.player, id, handOptions(c), '弃一张牌再摸一张。花色相同可判定。', { suit: c.card.suit }),
      cardResponded: (c, id) => offer(c.player, id, handOptions(c), '弃一张牌再摸一张。花色相同可判定。', { suit: c.card.suit }),
    },
    resolve(c, a) {
      if (a.value === 'verdict') {
        const { verdict, red } = c.data
        if (verdict && isRed(verdict) === red) give(c, c.player, c.api.removeCard(c.state.discard, verdict.id))
        return
      }
      const card = take(c, a.cardIds[0])
      if (!card) return
      discard(c, card)
      c.api.draw(c.state, c.player, 1)
      if (card.suit === c.data.suit) {
        c.api.beginJudgment(c.state, c.player, '偏科', skillEffect(c.player, a.skillId, { value: 'verdict' }, { red: isRed(card) }))
      }
    },
  })
  register(25, '护发', {
    kind: 'reactive',
    globalEvents: {
      beforeDamage(c, id) {
        const count = c.player.flags.hairTurn === c.state.turn.number ? (c.player.flags.hairUsed || 0) + 1 : 1
        if (c.subject.id === c.player.id || c.subject.hand.length > 1) return null
        return hairPayment(c, id, { cost: count, selected: [], targetId: c.subject.id, damageId: c.effect.damageId })
      },
    },
    globalHooks: {
      damage(c, n) {
        const protectedDamage = c.player.flags.hairProtected
        if (protectedDamage !== c.target.id && (protectedDamage?.targetId !== c.target.id || protectedDamage.damageId !== c.effect.damageId)) return n
        delete c.player.flags.hairProtected
        return 0
      },
    },
    resolve(c, a) {
      if (a.value === 'reset') return
      if (a.value === 'draw') {
        c.player.flags.hairUsed = c.player.flags.hairTurn === c.state.turn.number ? (c.player.flags.hairUsed || 0) + 1 : 1
        c.player.flags.hairTurn = c.state.turn.number
        c.api.draw(c.state, c.player, 1)
        return
      }
      const { cost = a.cardIds.length, selected = [], targetId, damageId } = c.data
      const payment = [...selected, ...a.cardIds]
      if (payment.length < cost) {
        c.api.queue(c.state, hairPayment(c, a.skillId, { ...c.data, selected: payment }))
        return
      }
      if (!payment.every((id) => ['hand', 'equipment'].includes(c.api.findZoneCard(c.player, id)))) return
      c.player.flags.hairProtected = damageId == null ? targetId : { targetId, damageId }
      for (const id of payment) trash(c, id)
      c.api.queue(c.state, offer(c.player, a.skillId, [
        { value: 'draw', label: '护发：摸一张牌' },
        { value: 'reset', label: '护发：本次发动不计入次数' },
      ], '选择护发奖励。', { onPass: skillEffect(c.player, a.skillId, { value: 'draw' }) }))
    },
  })
  function hairPayment(c, id, data) {
    const remaining = data.cost - data.selected.length
    const available = [...c.player.hand, ...c.player.equipment].filter((card) => !data.selected.includes(card.id))
    if (available.length < remaining) return null
    return offer(c.player, id, available.map((card) => ({ cardIds: [card.id] })), `选择还需弃置的 ${remaining} 张牌，防止此次伤害。`, data)
  }

  register(25, '生发', {
    kind: 'reactive',
    globalEvents: {
      end: (c, id) => c.subject.hand.length < c.subject.maxHp && alive(c).every((p) => p.hand.length >= c.subject.hand.length) ?
        offer(c.player, id, [{ value: 'grow' }], '可令其摸至体力上限，并选择失去一点体力的人。', { targetId: c.subject.id }) : null,
    },
    resolve(c, a) {
      const p = target(c, a)
      if (a.value === 'grow') {
        c.api.draw(c.state, p, Math.max(0, p.maxHp - p.hand.length))
        c.api.queue(c.state, offer(p, a.skillId, [{ targetIds: [c.player.id] }, { targetIds: [p.id] }], '选择一名角色失去一点体力。',
          { onPass: { type: 'skillEffect', playerId: p.id, skillId: a.skillId, data: {}, action: { targetIds: [p.id] } } }))
      } else if (p) c.api.loseHp(c.state, p, 1)
    },
  })
  const financeId = 'hero_026:理财'

  function fundsOffer(c, drawer) {
    const count = c.state.turn.remainingDraw || 0
    const options = Array.from({ length: count }, (_, index) => [
      { value: `fundTop:${index + 1}`, label: `少摸 ${index + 1} 张，存到理财堆顶` },
      { value: `fundBottom:${index + 1}`, label: `少摸 ${index + 1} 张，存到理财堆底` },
    ]).flat()
    return offer(drawer, financeId, options, '理财：可将此摸牌阶段的部分牌存入理财堆。', { fundOwnerId: c.player.id })
  }

  function updateFunds(c) {
    const pile = suits(c, 'funds')
    for (const card of pile) {
      card.public = card === pile.at(-1)
      card.hidden = !card.public
    }
    return pile
  }

  function financePayout(c) {
    const pile = updateFunds(c)
    if (c.player.flags.payingFunds || !pile.length || pile.length < rankValue(pile.at(-1))) return
    c.player.flags.payingFunds = true
    c.api.queue(c.state, skillEffect(c.player, financeId, { value: 'payout' }, { selected: [], targetId: c.player.id }))
  }

  function addFunds(c, cards, top) {
    for (const card of (top ? [...cards].reverse() : cards)) {
      delete card.effectiveKind
      delete card.originId
      card.funds = true
      if (top) c.player.sideCards.push(card)
      else c.player.sideCards.unshift(card)
    }
    financePayout(c)
  }

  register(26, '理财', {
    kind: 'reactive',
    globalEvents: {
      replaceDraw: (c) => fundsOffer(c, c.subject),
      cardDiscarded: (c, id) => skillEffect(c.player, id, { value: 'depositDiscard' }, { ids: [c.card.id] }),
    },
    resolve(c, a) {
      if (a.value === 'payout') {
        const p = target(c, a)
        const card = suits(c, 'funds').at(-1)
        if (p?.alive && card) {
          const received = take(c, card.id)
          delete received.funds
          delete received.hidden
          delete received.public
          give(c, p, received)
        }
        if (!updateFunds(c).length) {
          delete c.player.flags.payingFunds
          return
        }
        let selected = [...c.data.selected, p?.id]
        const order = c.api.inOrder(c.state, c.player.id, true)
        let recipients = order.filter(p => !selected.includes(p.id))
        if (!recipients.length) {
          selected = []
          recipients = order.slice(0, 1)
        }
        const options = recipients.map(p => ({ value: 'payout', targetIds: [p.id] }))
        c.api.queue(c.state, offer(c.player, financeId, options, '理财：指定下一名领取堆顶牌的角色。', {
          selected, onPass: skillEffect(c.player, financeId, options[0], { selected }),
        }))
        return
      }
      if (a.value === 'depositDiscard' || (!a.value && c.data.ids)) {
        const cards = c.data.ids.map(id => c.api.removeCard(c.state.discard, id)).filter(Boolean)
        if (cards.length) addFunds(c, cards, false)
        return
      }
      const owner = c.api.player(c.state, c.data.fundOwnerId)
      if (!owner?.alive || c.state.turn.playerId !== c.player.id) return
      const [direction, count] = a.value.split(':')
      const cards = []
      for (let i = 0; i < Math.min(Number(count), c.state.turn.remainingDraw || 0); i++) {
        const card = c.api.takeTop(c.state)
        if (!card) break
        cards.push(card)
      }
      c.state.turn.remainingDraw -= cards.length
      if (cards.length) addFunds({ ...c, player: owner }, cards, direction === 'fundTop')
    },
  })
  register(26, '书记', {
    kind: 'reactive',
    globalEvents: { dying: (c, id) => c.player.flags.secretary ? null : offer(c.player, id, [{}], '限一次，将场上所有手牌、装备和判定牌归入理财池。') },
    resolve(c) {
      if (c.player.flags.secretary) return
      c.player.flags.secretary = true
      const cards = []
      for (const p of c.api.inOrder(c.state, c.player.id, true)) for (const zone of ['hand', 'equipment', 'judgment']) {
        for (const card of [...p[zone]]) cards.push(c.api.removeZoneCard(c.state, p, zone, card.id))
      }
      addFunds(c, cards, true)
    },
  })
  register(27, '双面', {
    kind: 'passive',
    events: { setup: (c, id) => offer(c.player, id, [{ value: 'increase' }, { value: 'reduce' }], '选定第一面。此后每次结算伤害转换。') },
    hooks: {
      damageDealt: changeFace,
      damageReceived: (c, n) => c.source === c.player ? n : changeFace(c, n),
    },
    resolve(c, a) { c.player.flags.face = a.value },
  })
  function changeFace(c, n) {
    const current = c.player.flags.face || 'increase'
    c.player.flags.face = current === 'increase' ? 'reduce' : 'increase'
    if (!disabled(c, 'hero_027:二阴')) c.api.draw(c.state, c.player, 1)
    return Math.max(0, n + (current === 'increase' ? 1 : -1))
  }
  register(27, '二阴', { kind: 'passive' })
  register(28, '头发护理系列', {
    kind: 'reactive',
    note: '改动在此牌生效前进行，每改一项花费一点发量，实体牌离开此结算后恢复原牌面。魂类角色按半人计。',
    events: { afterJudgment: (c, id) => offer(c.player, id, [{ value: 'grow' }], '重设发量并翻面。') },
    globalEvents: {
      beforeCardEffect(c, id) {
        if (!c.player.markers.hair || !c.card || c.effect.canceled) return null
        return hairEdit(c, id, c.effect, [])
      },
    },
    hooks: { handLimit: (c, n) => c.player.markers.hair === 0 ? 1 : n },
    resolve(c, a) {
      if (!a.value || a.value === 'grow') {
        const population = alive(c).reduce((count, p) => count + (p.flags.ghost ? 0.5 : 1), 0)
        c.player.markers.hair = Math.round((c.player.maxHp + population) / 2)
        c.api.flip(c.state, c.player)
        return
      }
      const effect = c.state.effects.find(effect => effect.type === 'cardPlay' && effect.useId === c.data.useId)
      if (!effect || !c.player.markers.hair) return
      const [field, value] = a.value.split(':')
      const { suit, rank } = effect.card
      effect.card = { ...effect.card, originalFace: effect.card.originalFace || { suit, rank }, [field]: value }
      c.player.markers.hair--
      c.api.log(c.state, 'skill', c.player.name + (field === 'suit' ? '发动染发。' : '发动烫发。'), c.player.id,
        { card: { ...effect.card, kind: effect.kind, name: cardDefinitions[effect.kind].name } })
      if (c.player.markers.hair) c.api.queue(c.state, hairEdit(c, a.skillId, effect, [...c.data.edited, field]))
    },
  })
  function hairEdit(c, id, effect, edited) {
    const options = ['suit', 'rank'].filter(field => !edited.includes(field)).flatMap(field =>
      (field === 'suit' ? SUITS : RANKS).filter(value => value !== effect.card[field])
        .map(value => ({ value: field + ':' + value })))
    return offer(c.player, id, options, '可耗一点发量，改变此牌的花色或点数。', {
      cards: [{ ...effect.card, kind: effect.kind }], useId: effect.useId, edited,
    })
  }
  register(29, '智顶', {
    kind: 'reactive',
    events: {
      hpLost(c, id) {
        return arrangeDeckOffer(c.state, c.player, id, alive(c).length < c.state.players.length / 2 ? 3 : 2)
      },
    },
    resolve: placeDeckCards,
  })
  register(29, '后起', {
    kind: 'passive',
    events: { flipped: (c, id) => skillEffect(c.player, id) },
    resolve: (c) => c.api.draw(c.state, c.player, 2, true),
  })
  register(30, '虫飞', {
    kind: 'reactive',
    note: '字数按同功能的三国杀牌名计算；三中杀原创牌按原名。',
    events: {
      beforeDraw: (c, id) => offer(c.player, id, [{ value: 'start' }], '跳过普通摸牌，开始虫飞。'),
    },
    resolve(c, a) {
      if (a.value === 'start') {
        c.state.turn.skipDraw = true
        c.player.flags.insectCards = 0
        const card = c.api.takeTop(c.state)
        if (card) {
          c.api.log(c.state, 'reveal', `${c.player.name}亮出虫飞的第一张牌。`, c.player.id, { card })
          const options = ['larger', 'equal', 'smaller'].map((value) => ({ value }))
          c.api.queue(c.state, offer(c.player, a.skillId, options, `虫飞：${rulesCardName(card)}（${rulesCardName(card).length} 字）。猜下一张更多、相同或更少。`, {
            previous: card, cards: [card],
            onPass: skillEffect(c.player, a.skillId, { value: 'stop' }, { previous: card }),
          }))
        }
        return
      }
      const { previous, previousWon } = c.data
      if (a.value === 'stop') {
        if (previous && !previousWon) {
          give(c, c.player, previous)
          c.player.flags.insectCards = (c.player.flags.insectCards || 0) + 1
        }
        return
      }
      if (a.value === 'take') {
        // Older saved games can have an unclaimed card in the pass action.
        if (c.data.card) {
          give(c, c.player, c.data.card)
          c.player.flags.insectCards = (c.player.flags.insectCards || 0) + 1
        }
        return
      }
      const card = c.api.takeTop(c.state)
      if (!card) {
        if (previous && !previousWon) {
          give(c, c.player, previous)
          c.player.flags.insectCards = (c.player.flags.insectCards || 0) + 1
        }
        return
      }
      c.api.log(c.state, 'reveal', `${c.player.name}亮出下一张虫飞牌。`, c.player.id, { card })
      const delta = rulesCardName(card).length - rulesCardName(previous).length
      const correct = delta < 0 ? 'smaller' : delta > 0 ? 'larger' : 'equal'
      give(c, c.player, ...(previousWon ? [card] : [previous, card]))
      c.player.flags.insectCards = (c.player.flags.insectCards || 0) + (previousWon ? 1 : 2)
      if (a.value === correct) {
        c.api.queue(c.state, offer(c.player, a.skillId, ['larger', 'equal', 'smaller'].map((value) => ({ value })),
          `虫飞：${rulesCardName(card)}（${rulesCardName(card).length} 字）。可继续猜牌或结束。`, { previous: card, previousWon: true, cards: [card] }))
      }
    },
  })
  register(30, '鸡舞', {
    kind: 'active',
    transforms(c, card) {
      const dances = c.player.flags.chickenDance
      const used = dances?.turn === c.state.turn.number ? dances.count : 0
      return used + 2 < c.player.flags.insectCards ? Object.values(cardDefinitions)
        .filter((definition) => definition.type !== 'equipment' && rulesCardName(definition).length === rulesCardName(card).length && definition.kind !== card.kind)
        .map((definition) => definition.kind) : []
    },
    onConversion(c) {
      const dances = c.player.flags.chickenDance
      const turn = c.state.turn.number
      c.player.flags.chickenDance = { turn, count: dances?.turn === turn ? dances.count + 1 : 1 }
    },
  })
  register(31, '贴心', {
    kind: 'reactive',
    globalEvents: {
      turnStart(c, id) {
        if (c.subject === c.player || c.subject.flipped) return null
        const data = { targetId: c.subject.id }
        return offer(c.player, id, ['friend', 'self'].map(value => ({ value })), '选择双方手牌数调整顺序。', {
          ...data, onPass: skillEffect(c.player, id, { value: 'friend' }, data),
        })
      },
      beforeJudge: (c, id) => careStep(c, id, 'judge'),
      end: (c, id) => careStep(c, id, 'end'),
    },
    resolve(c, a) {
      const other = target(c, a)
      if (!other?.alive) return
      if (a.value === 'friend' || a.value === 'self') {
        c.player.flags.care = { turn: c.state.turn.number, first: a.value }
        return
      }
      if (a.value === 'discard') {
        const card = c.api.removeZoneCard(c.state, c.player, 'hand', a.cardIds[0])
        if (card) discard(c, card)
        c.api.queue(c.state, careDiscard(c, a.skillId, c.data.remaining - 1, c.data.targetId))
        return
      }
      if (a.value === 'judge' && c.state.turn.skipJudge) return
      const adjustOther = (c.player.flags.care.first === 'friend') !== (a.value === 'end')
      const [recipient, baseline] = adjustOther ? [other, c.player] : [c.player, other]
      const delta = baseline.hand.length - recipient.hand.length
      if (delta > 0) c.api.draw(c.state, recipient, delta)
      else if (delta < 0) c.api.queue(c.state, careDiscard({ ...c, player: recipient }, a.skillId, -delta, baseline.id))
    },
  })
  function careStep(c, id, value) {
    return c.player.flags.care?.turn === c.state.turn.number
      ? skillEffect(c.player, id, { value }, { targetId: c.subject.id }) : null
  }
  function careDiscard(c, id, remaining, targetId) {
    if (remaining <= 0 || !c.player.hand.length) return null
    const options = handOptions(c).map(option => ({ ...option, value: 'discard' }))
    const data = { remaining, targetId }
    return offer(c.player, id, options, '贴心：还需弃置 ' + remaining + ' 张手牌。', {
      ...data, onPass: skillEffect(c.player, id, options[0], data),
    })
  }
  register(31, '求谅', {
    kind: 'passive',
    events: {
      handGained(c, id) {
        return c.state.turn.playerId === c.player.id ? apologyDiscard(c, id, c.amount) : null
      },
    },
    hooks: { handLimit: (c, n) => n + (c.player.hp === 1 ? 1 : c.player.hp === c.player.maxHp ? -1 : 0) },
    resolve(c, a) {
      trash(c, a.cardIds?.[0] || c.player.hand[0]?.id)
      c.api.queue(c.state, apologyDiscard(c, a.skillId, c.data.remaining - 1))
    },
  })

  function apologyDiscard(c, id, remaining) {
    if (remaining <= 0 || !c.player.hand.length) return null
    return offer(c.player, id, handOptions(c), `求谅：还需弃置 ${remaining} 张手牌。`, {
      remaining, onPass: skillEffect(c.player, id, {}, { remaining }),
    })
  }

  function chargeUp(player, count) {
    player.markers.charge = Math.min(4, (player.markers.charge || 0) + count)
  }

  function selectPoint(c, id, actor, data, value) {
    const options = actor.hand.map(card => ({ value, cardIds: [card.id] }))
    return options.length ? offer(actor, id, options, '对骂：选择一张手牌拼点，双方选完后公开。', {
      ...data, onPass: skillEffect(actor, id, options[0], data),
    }) : null
  }

  function targetsForQuarrel(players, limit, chosen = [], start = 0) {
    const result = []
    for (let i = start; i < players.length && chosen.length < limit; i++) {
      const next = [...chosen, players[i].id]
      result.push({ targetIds: next })
      result.push(...targetsForQuarrel(players, limit, next, i + 1))
    }
    return result
  }

  register(32, '对骂', {
    kind: 'active',
    note: '一次选一至四名角色，按座次逐次拼点；平点无胜者。决斗使一方失去体力后，由实际胜者获得败者一张牌。',
    events: {
      setup: (c, id) => skillEffect(c.player, id, { value: 'start' }),
      cardDiscarded: (c, id) => c.state.turn.phase === 'discard' && c.state.turn.playerId === c.player.id || c.byId && c.byId !== c.player.id
        ? skillEffect(c.player, id, { value: 'charge' }, { count: 1 }) : null,
    },
    globalEvents: {
      hpLost(c, id) {
        if (c.effect?.converted !== id || !c.source?.alive || !c.subject.alive || !c.api.ownedCount(c.subject)) return null
        if (c.effect.quarrelOwnerId && c.effect.quarrelOwnerId !== c.player.id) return null
        return skillEffect(c.source, id, { value: 'prize' }, { targetId: c.subject.id })
      },
    },
    actions(c) {
      return c.player.hand.length ? targetsForQuarrel(others(c).filter(p => p.hand.length), c.player.markers.charge || 0) : []
    },
    resolve(c, a) {
      const { api, state, player, data } = c
      const id = a.skillId
      if (a.value === 'start') { player.markers.charge = 2; return }
      if (a.value === 'charge') { chargeUp(player, data.count); return }
      if (a.value === 'prize') {
        const peer = target(c, a)
        if (!peer?.alive) return
        const cards = [...peer.equipment, ...peer.judgment]
        const options = cards.map(card => ({ value: 'take', cardIds: [card.id] }))
        if (peer.hand.length) options.push({ value: 'hand' })
        api.queue(state, offer(player, id, options, '对骂：可从决斗败者处获得一张牌。', { targetId: peer.id, cards }))
        return
      }
      if (a.value === 'take' || a.value === 'hand') {
        const peer = target(c, a)
        if (!peer?.alive) return
        const zone = a.value === 'hand' ? 'hand' : api.findZoneCard(peer, a.cardIds[0])
        give(c, player, zone === 'hand' ? api.takeOwnedCard(state, peer, ['hand']) :
          ['equipment', 'judgment'].includes(zone) ? api.removeZoneCard(state, peer, zone, a.cardIds[0]) : null)
        return
      }
      if (!a.value) {
        player.markers.charge -= a.targetIds.length
        api.queue(state, skillEffect(player, id, { value: 'next' }, { ownerId: player.id, remaining: a.targetIds }))
        return
      }
      if (a.value === 'next') {
        if (!player.hand.length) return
        const remaining = data.remaining.filter(id => api.player(state, id)?.alive && api.player(state, id).hand.length)
        if (!remaining.length) return
        const [peerId, ...rest] = remaining
        api.queue(state, selectPoint(c, id, player, { ownerId: player.id, peerId, remaining: rest }, 'chooseOwn'))
        return
      }
      if (a.value === 'chooseOwn') {
        const peer = api.player(state, data.peerId)
        if (peer?.alive) api.queue(state, selectPoint(c, id, peer, { ...data, firstId: a.cardIds[0] }, 'chooseOther'))
        return
      }
      const owner = api.player(state, data.ownerId)
      if (!owner?.alive) return
      const first = owner.hand.find(card => card.id === data.firstId)
      const second = player.hand.find(card => card.id === a.cardIds[0])
      api.queue(state, skillEffect(owner, id, { value: 'next' }, data))
      if (!first || !second) return
      const delta = rankValue(first) - rankValue(second)
      api.log(state, 'reveal', owner.name + '与' + player.name + '完成对骂拼点。', owner.id, { cards: [first, second] })
      if (delta) {
        const [won, lost] = delta > 0 ? [owner, player] : [player, owner]
        if (won === owner) chargeUp(owner, 1)
        api.virtualCard(state, won, 'duel', [lost.id], { skillId: id, quarrelOwnerId: owner.id })
      }
      discard(c, api.removeZoneCard(state, owner, 'hand', first.id))
      discard(c, api.removeZoneCard(state, player, 'hand', second.id))
    },
  })
  register(32, '被吵', { kind: 'passive', hooks: { canPlay: (c, value) => Boolean(c.player.markers.charge) && value, canRespond: (c, value) => Boolean(c.player.markers.charge) && value } })
  register(32, '删除', { kind: 'passive', hooks: { healthLoss: () => true } })
  register(34, '住院', {
    kind: 'reactive',
    events: {
      dying: (c, id) => offer(c.player, id, [{}], '判定，花色未记录则恢复至 1 点体力。'),
      healed: (c, id) => c.player.flags.hospital?.length ? skillEffect(c.player, id, { value: 'recover' }) : null,
    },
    note: '正常回复体力时，移除最早记录的一种花色。',
    resolve(c, a) {
      const records = c.player.flags.hospital || (c.player.flags.hospital = [])
      if (a.value === 'recover') records.shift()
      else if (a.value === 'verdict') {
        const { verdict } = c.data
        if (verdict && c.player.hp <= 0 && !records.includes(verdict.suit)) {
          records.push(verdict.suit)
          c.player.hp = 1
        }
      } else {
        c.api.beginJudgment(c.state, c.player, '住院', skillEffect(c.player, a.skillId, { value: 'verdict' }))
        return
      }
      c.player.markers.hospital = records.length
    },
  })
  register(34, '极限', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? [{}] : [],
    hooks: {
      damageDealt: (c, n) => c.player.flags.limitBreak?.turn === c.state.turn.number ? n + 1 : n,
      attackLimit: (c, n) => c.player.flags.limitBreak?.turn === c.state.turn.number ? c.player.flags.limitBreak.count : n,
    },
    resolve(c, a) {
      use(c, a.skillId)
      c.api.flip(c.state, c.player)
      const count = c.player.maxHp - c.player.hp + (c.player.flags.hospital?.length || 0)
      c.player.flags.limitBreak = { count, turn: c.state.turn.number }
      c.api.draw(c.state, c.player, count)
    },
  })
  register(35, '起舞', {
    kind: 'reactive',
    events: {
      playStart(c, id) { delete c.player.usedSkills[id] },
      afterCard: (c, id) => c.state.turn.playerId === c.player.id && c.state.turn.phase === 'play' &&
        cardDefinitions[c.kind] && c.card?.suit && ready(c, id) ?
        offer(c.player, id, [{ value: 'judge' }, ...[...c.player.hand, ...c.player.equipment].map((card) => ({ cardIds: [card.id] }))],
          '弃牌或判定，花色相同则再用一次。', { card: c.card, kind: c.kind, targets: c.targets }) : null,
    },
    note: '复制装备或延时锦囊时印制独立实体，沿用原牌花色、点数和目标。',
    resolve(c, a) {
      if (a.value !== 'verdict') use(c, a.skillId)
      if (a.value === 'judge') {
        c.api.beginJudgment(c.state, c.player, '起舞', skillEffect(c.player, a.skillId, { value: 'verdict' }, c.data))
        return
      }
      const payment = a.value === 'verdict' ? c.data.verdict : take(c, a.cardIds[0])
      if (payment && payment.suit === c.data.card.suit) {
        const kind = c.data.kind
        const definition = cardDefinitions[kind]
        if (definition.type === 'equipment' && c.player.disabledSlots.includes(definition.slot)) return
        const targets = c.data.targets || []
        const target = c.api.player(c.state, targets[0] || c.player.id)
        if (definition.type === 'delayed' && (!target?.alive ||
            target.judgment.some(card => (card.effectiveKind || card.kind) === kind))) return
        c.api.virtualCard(c.state, c.player, kind, targets, { card: c.data.card, materialize: true })

      }
      if (a.value !== 'verdict') discard(c, payment)
    },
  })
  register(35, '决斗', {
    kind: 'active',
    transforms: (c, card) => !c.pending && ready(c, 'hero_035:决斗') && card.kind !== 'duel' ? ['duel'] : [],
    onConversion(c, a) { use(c, a.skillId) },
    events: {
      playStart(c, id) { delete c.player.usedSkills[id] },
      afterDealtDamage: (c, id) => c.effect.converted === id ? skillEffect(c.player, id, {}, { won: true }) : null,
      afterDamage: (c, id) => c.effect.converted === id && c.effect.card?.lastOwnerId === c.player.id ? skillEffect(c.player, id) : null,
    },
    resolve(c) {
      c.api.draw(c.state, c.player, 1)
      if (c.data.won) c.api.heal(c.state, c.player, 1)
    },
  })
  register(35, '不倦', {
    kind: 'reactive',
    events: {
      cardUsed(c, id) {
        if (c.kind !== 'duel' || !c.targets?.length) return null
        const opponent = c.api.player(c.state, c.targets[0])
        if (!opponent?.alive || opponent === c.player) return null
        const costs = handOptions(c, (card) => card.type === 'basic')
        const canTake = c.api.ownedCount(opponent) > 0
        const options = [...costs]
        if (canTake) options.unshift({ value: 'take', label: '不倦：获得对方一张牌' })
        if (canTake && c.player.maxHp > 1) options.push(...costs.map((cost) => ({ ...cost, value: 'both', label: '不倦：失去一点体力上限，取牌并增加辩论伤害' })))
        return offer(c.player, id, options, '获得对方一张牌、弃一张基本牌使此辩论伤害加一，或失去一点体力上限同时执行两项。', {
          targetId: opponent.id, useId: c.effect?.useId,
        })
      },
      afterCard(c) {
        if (c.player.flags.duelBonus === c.effect?.useId) delete c.player.flags.duelBonus
      },
      kill: (c, id) => skillEffect(c.player, id, { value: 'kill' }),
    },
    globalHooks: {
      damage(c, n) {
        const useId = c.effect.useId
        return c.kind === 'duel' && c.effect.duel && useId != null && c.player.flags.duelBonus === useId ? n + 1 : n
      },
    },
    resolve(c, a) {
      if (a.value === 'kill') { c.api.changeMaxHp(c.state, c.player, 1); c.player.usedSkills = {}; return }
      if (a.value === 'both') c.api.changeMaxHp(c.state, c.player, -1)
      if (a.value === 'take' || a.value === 'both') give(c, c.player, c.api.takeOwnedCard(c.state, target(c, a)))
      if (a.cardIds?.length) {
        trash(c, a.cardIds[0])
        c.player.flags.duelBonus = c.data.useId
      }
    },
  })
  register(36, '严肃', { kind: 'passive', hooks: { distanceTo: (c, n) => n + 2 } })
  register(36, '金牌', {
    kind: 'reactive',
    events: {
      prepare: (c, id) => offer(c.player, id, [{ value: 'black' }], '判定，黑色时获得此牌并可继续。'),
      end: (c, id) => (c.player.flags.medal?.turn !== c.state.turn.number || c.player.flags.medal.count <= 2) ?
        offer(c.player, id, [{ value: 'red' }], '判定并获得此牌，红色时可继续。') : null,
    },
    hooks: { handLimit: (c, n) => n + (c.player.flags.medal?.turn === c.state.turn.number ? c.player.flags.medal.count : 0) },
    resolve(c, a) {
      if (a.value !== 'verdict') {
        c.api.beginJudgment(c.state, c.player, '金牌', skillEffect(c.player, a.skillId, { value: 'verdict' }, { color: a.value }))
        return
      }
      const { verdict, color } = c.data
      if (!verdict) return
      const valid = color === 'black' ? !isRed(verdict) : isRed(verdict)
      if (valid) c.api.queue(c.state, offer(c.player, a.skillId, [{ value: color }], '可再判定一张。'))
      if (!valid && color === 'black') return
      const card = c.api.removeCard(c.state.discard, verdict.id)
      if (!card) return
      give(c, c.player, card)
      if (color === 'black') {
        const count = c.player.flags.medal?.turn === c.state.turn.number ? c.player.flags.medal.count + 1 : 1
        c.player.flags.medal = { count, turn: c.state.turn.number }
      }
    },
  })
  register(37, '欻', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? ['basic', 'trick', 'equipment', 'delayed'].map((value) => ({ value })) : [],
    resolve(c, a) {
      use(c, a.skillId)
      const card = c.api.takeTop(c.state)
      if (card?.type === a.value) {
        give(c, c.player, card)
        c.api.queue(c.state, offer(c.player, a.skillId, ['basic', 'trick', 'equipment', 'delayed'].map((value) => ({ value })), '猜下一张牌的类型。'))
      } else discard(c, card)
    },
  })
  register(37, '熬夜', {
    kind: 'reactive',
    events: { end: (c, id) => ready(c, id) ? offer(c.player, id, handOptions(c), '弃置一张牌，补一个出牌阶段。') : null },
    resolve(c, a) { use(c, a.skillId); trash(c, a.cardIds[0]); c.state.turn.extraPlay = true },
  })
  register(38, '白嫖', {
    kind: 'reactive',
    globalEvents: {
      prepare: (c, id) => offer(c.player, id, handOptions(c, (card) => !suits(c, 'piao').some((stored) => stored.suit === card.suit)),
        '可放下一张不同花色的 piao，然后摸一张。'),
    },
    actions: (c) => c.player.hp < c.player.maxHp ? piaoPairs(c).map((choice) => ({ ...choice, value: 'heal', label: '白嫖：使用急救' })) : [],
    responses: (c) => c.pending.kind === 'rescue' ? piaoPairs(c) : [],
    resolve(c, a) {
      if (c.pending?.kind === 'rescue' || a.value === 'heal') {
        for (const id of a.cardIds) {
          const spent = take(c, id)
          if (spent) delete spent.piao
          discard(c, spent)
        }
        c.api.beginJudgment(c.state, c.player, '白嫖', skillEffect(c.player, a.skillId, { value: 'verdict' }))
        if (a.value === 'heal') c.api.virtualCard(c.state, c.player, 'heal')
        return true
      }
      if (a.value === 'verdict') {
        const card = c.data.verdict
        if (!card || suits(c, 'piao').some((stored) => stored.suit === card.suit)) return
        const moved = c.api.removeCard(c.state.discard, card.id)
        if (moved) c.player.sideCards.push({ ...moved, piao: true })
        return
      }
      if (a.value === 'claim') {
        const cards = suits(c, 'piao').map((item) => take(c, item.id)).filter(Boolean)
        for (const card of cards) delete card.piao
        give(c, c.player, ...cards)
        return
      }
      const card = take(c, a.cardIds[0])
      if (!card) return
      c.player.sideCards.push({ ...card, piao: true })
      c.api.draw(c.state, c.player, 1)
      if (suits(c, 'piao').length === 4) {
        c.api.queue(c.state, offer(c.player, a.skillId, [{ value: 'claim', label: '获得全部 piao' }], '可获得全部四张 piao。'))
      }
    },
  })
  function piaoPairs(c) {
    const stored = suits(c, 'piao')
    return stored.flatMap((first, index) => stored.slice(index + 1).map((second) => ({ cardIds: [first.id, second.id] })))
  }

  register(39, '白眼', {
    kind: 'reactive',
    globalEvents: {
      prepare(c, id) {
        if (c.subject === c.player) return offer(c.player, id, people(c), '选择下一回合必须攻击你的角色。')
        if (c.player.flags.glare === c.subject.id) {
          const options = forcedAttacks(c.state, c.subject, c.player, c.player, true)
          const onPass = skillEffect(c.player, id, { value: 'penalty' }, { targetId: c.subject.id })
          return options.length ? offer(c.subject, id, options, '使用突袭或辩论回应白眼，否则失去一点体力。', { targetId: c.player.id, onPass }) : onPass
        }
        return null
      },
    },
    resolve(c, a) {
      const p = target(c, a)
      if (a.value === 'penalty') { delete c.player.flags.glare; c.api.loseHp(c.state, p, 1, c.player.id); return }
      if (a.cardIds?.length || a.virtualProvider) {
        delete p.flags.glare
        c.api.useForcedCard(c.state, c.player, p, p, a, a.skillId)
      } else if (p?.alive) c.player.flags.glare = p.id
    },
  })
  register(39, '狂暴', {
    kind: 'reactive',
    note: '濒死未得救时可发动狂暴，因狂暴阵亡的角色先结算死亡。',
    events: {
      damageApplied: (c, id) => c.source && c.source !== c.player && (isAttack(c.kind) || c.kind === 'duel') ?
        skillEffect(c.player, id, { value: 'mark' }, { targetId: c.source.id }) : null,
      beforeDeath(c, id) {
        const marked = others(c).filter((p) => p.markers.rage)
        const max = Math.max(0, ...marked.map((p) => p.markers.rage))
        return offer(c.player, id, people(c, (p) => max && p.markers.rage === max), '狂暴反击：判定以降低标记最多者的体力。')
      },
    },
    resolve(c, a) {
      const p = target(c, a)
      if (!p?.alive) return
      if (a.value === 'mark') { p.markers.rage = (p.markers.rage || 0) + 1; return }
      if (a.value === 'verdict') {
        const hpAfter = Number(['heal', 'groupHeal'].includes(c.data.verdict?.kind))
        if (c.data.verdict && p.hp > hpAfter) c.api.loseHp(c.state, p, p.hp - hpAfter, c.player.id, { deathBeforeId: c.player.id })
      } else {
        c.api.beginJudgment(c.state, p, '狂暴', skillEffect(c.player, a.skillId, { value: 'verdict' }, { targetId: p.id }))
      }
    },
  })
  register(40, '扒垃圾', { kind: 'active', transforms: (c, card) => card.suit === 'club' && card.kind !== 'strip' ? ['strip'] : [] })
  function garbageOffer(c, id, discarded) {
    const cards = discarded.filter(card => c.state.discard.some(item => item.id === card.id))
    return offer(c.player, id, cards.map(card => ({ cardIds: [card.id] })), '捡垃圾：从这次弃牌中选择一张判定。', { cards })
  }

  register(40, '捡垃圾', {
    kind: 'reactive',
    globalEvents: {
      cardDiscarded: (c, id) => c.discardBatch ? null : garbageOffer(c, id, [c.card]),
      batchDiscarded: (c, id) => garbageOffer(c, id, c.cards),
    },
    resolve(c, a) {
      if (a.value === 'take') {
        give(c, c.player, c.api.removeCard(c.state.discard, a.cardIds[0]))
      } else if (a.value === 'verdict') {
        const { verdict, chosen } = c.data
        if (!verdict || isRed(verdict) !== isRed(chosen)) return
        const candidates = chosen.id === verdict.id ? [verdict] : [chosen, verdict]
        const cards = candidates.filter((card) => c.state.discard.some(({ id }) => id === card.id))
        if (cards.length === 1) give(c, c.player, c.api.removeCard(c.state.discard, cards[0].id))
        if (cards.length < 2) return
        c.api.queue(c.state, offer(c.player, a.skillId, cards.map((card) => ({ value: 'take', cardIds: [card.id] })), '选择一张获得。', {
          cards, onPass: skillEffect(c.player, a.skillId, { value: 'take', cardIds: [chosen.id] }),
        }))
      } else {
        const chosen = c.data.cards.find((card) => card.id === a.cardIds[0])
        if (!chosen || !c.state.discard.some(({ id }) => id === chosen.id)) return
        c.api.beginJudgment(c.state, c.player, '捡垃圾', skillEffect(c.player, a.skillId, { value: 'verdict' }, { chosen }))
      }
    },
  })
  register(41, '大个', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? people(c).flatMap((p) => handOptions(c).map((card) => ({ ...p, ...card }))) : [],
    resolve(c, a) { use(c, a.skillId); give(c, target(c, a), take(c, a.cardIds[0])); c.api.draw(c.state, c.player, 1) },
  })
  register(42, '摔跤', {
    kind: 'passive',
    hooks: {
      replaceKind: (c, kind) => c.card.type === 'basic' ? 'attack' : c.card.type === 'trick' || c.card.type === 'delayed' ? 'duel' : kind,
    },
    transforms: (c, card) => card.type === 'equipment' ? ['attack', 'duel'] : [],
  })
  register(42, '胜利', {
    kind: 'reactive',
    events: { afterDealtDamage: (c, id) => c.kind === 'duel' ? offer(c.player, id, [{}], '辩论获胜，可回复一点体力。') : null },
    resolve: (c) => c.api.heal(c.state, c.player, 1),
  })
  register(42, '愤怒', {
    kind: 'reactive',
    events: {
      afterDamage(c, id) {
        if (!c.source?.alive || c.source === c.player) return null
        const retaliation = c.effect.retaliation || []
        const pair = c.player.id + ':' + c.source.id
        if (retaliation.includes(pair)) return null
        return offer(c.player, id, [{ targetIds: [c.source.id] }], '对伤害来源发起决斗。', { retaliation: [...retaliation, pair] })
      },
    },
    note: '同一连锁内同一反击方向仅处理一次；当回合其他独立伤害仍可发动。',
    resolve(c, a) { c.api.virtualCard(c.state, c.player, 'duel', a.targetIds, { retaliation: c.data.retaliation }) },
  })
  register(43, '葡萄', {
    kind: 'active',
    transforms(c, card) {
      const previous = c.player.flags.grapeKind
      return previous && previous !== card.kind && (c.player.flags.grapeUsed?.[previous] || 0) < 2 ? [previous] : []
    },
    events: {
      cardUsed: (c, id) => skillEffect(c.player, id, { value: c.kind }),
      cardResponded: (c, id) => skillEffect(c.player, id, { value: c.kind }),
    },
    onConversion(c, a) {
      const counts = c.player.flags.grapeUsed || (c.player.flags.grapeUsed = {})
      counts[a.as] = (counts[a.as] || 0) + 1
    },
    resolve(c, a) { c.player.flags.grapeKind = a.value },
  })
  register(43, '吃厌', {
    kind: 'passive',
    events: {
      afterDealtDamage: (c, id) => skillEffect(c.player, id, { value: 'mark' }),
      end: (c, id) => skillEffect(c.player, id, { value: 'end' }),
    },
    resolve(c, a) {
      if (a.value === 'mark') c.player.flags.ateDamageTurn = c.state.turn.number
      else if (c.player.flags.ateDamageTurn === c.state.turn.number) discard(c, c.api.takeOwnedCard(c.state, c.player, ['hand']))
      else c.api.draw(c.state, c.player, 1)
    },
  })
  register(44, '规矩', {
    kind: 'reactive',
    note: '选择改判后，可在本回合用手牌替换公开翻开的判定牌。',
    events: { turnStart: (c, id) => offer(c.player, id, [
      { value: 'draw', label: '规矩：多摸两张牌' },
      { value: 'keep', label: '规矩：跳过弃牌阶段' },
      { value: 'rejudge', label: '规矩：本回合可以改判' },
    ], '选择一项本回合获得的能力。', { onPass: skillEffect(c.player, id, { value: 'draw' }) }) },
    globalEvents: {
      judgmentRevealed(c, id) {
        if (c.state.turn.rejudgePlayerId !== c.player.id) return null
        return offer(c.player, id, handOptions(c), '可用一张手牌替换判定牌。', { cards: [c.card], judgmentId: c.judgmentId })
      },
    },
    hooks: { drawCount: (c, n) => c.state.turn.extraDraw ? n + 2 : n },
    resolve(c, a) {
      if (a.value === 'draw') c.state.turn.extraDraw = true
      else if (a.value === 'keep') c.state.turn.skipDiscard = true
      else if (a.value === 'rejudge') c.state.turn.rejudgePlayerId = c.player.id
      else {
        const judgment = c.state.effects.find((effect) => effect.type === 'finishJudgment' && effect.judgmentId === c.data.judgmentId)
        if (!judgment?.verdict) return
        const replacement = take(c, a.cardIds?.[0])
        if (!replacement) return
        c.api.discard(c.state, judgment.verdict, { discarded: false })
        judgment.verdict = replacement
        c.api.log(c.state, 'reveal', `${c.player.name}发动规矩替换了判定牌。`, c.player.id, { card: replacement })
      }
    },
  })
  register(44, '文明', {
    kind: 'passive',
    hooks: {
      damageReceived(c, n) {
        if (!c.source || n <= 0) return n
        const hit = c.player.flags.civilized || (c.player.flags.civilized = {})
        if (hit[c.source.id] === c.state.turn.number) return 0
        hit[c.source.id] = c.state.turn.number
        return n
      },
    },
  })
}
