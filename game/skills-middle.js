const { RANKS, SUITS, cardDefinitions, isAttack, isRed, rankValue } = require('./cards')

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

  register(19, '自律', {
    kind: 'reactive',
    note: '以留堂牌标记跳过弃牌，判定生效后得到「冲」。移动场上一张牌可由房主处理。',
    events: {
      beforeDiscard: (c, id) => c.state.turn.plays === 0 && !c.state.turn.skipPlay ?
        offer(c.player, id, handOptions(c), '置一张牌为留堂，跳过弃牌。') : null,
      delayedResolved: (c, id) => c.kind === 'skipPlay' && c.effective && c.card.discipline ?
        offer(c.player, id, [{ value: 'store' }], '将牌堆顶一张牌置为「冲」。') : null,
    },
    resolve(c, a) {
      if (a.value === 'store') {
        const card = c.api.takeTop(c.state)
        if (card) c.player.sideCards.push({ ...card, urge: true })
      } else {
        const card = take(c, a.cardIds[0])
        if (card) {
          c.state.turn.skipDiscard = true
          c.player.judgment.push({ ...card, effectiveKind: 'skipPlay', originId: c.player.id, discipline: true })
        }
      }
    },
  })
  register(19, '纵欲', {
    kind: 'passive',
    note: '红桃冲自动收入手牌，其他「冲」集中指定给一名角色，由系统结算伤害和过量处罚。',
    events: {
      afterDamage: (c, id) => suits(c, 'urge').length ? offer(c.player, id, people(c), '指定承受「冲」伤害的角色。') : null,
      afterDealtDamage: (c, id) => !c.effect.urge && suits(c, 'urge').length ? offer(c.player, id, people(c), '指定承受「冲」伤害的角色。') : null,
    },
    resolve(c, a) {
      const recipient = target(c, a)
      let count = 0
      for (const entry of suits(c, 'urge')) {
        const card = take(c, entry.id)
        delete card.urge
        if (card.suit === 'heart') give(c, c.player, card)
        else { discard(c, card); count++ }
      }
      if (recipient?.alive && count) c.api.damage(c.state, recipient, count, c.player.id, { element: 'fire', urge: true })
      if (count > 2) c.api.loseHp(c.state, c.player, count)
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
    note: '赠出的牌从手牌前半部按顺序取出。',
    resolve(c, a) {
      const recipient = target(c, a)
      if (a.value !== 'share') c.player.flags.autumn = { targetId: recipient.id, turn: c.state.turn.number }
      else if (recipient?.alive) {
        for (const card of c.player.hand.slice(0, Math.floor(c.player.hand.length / 2))) give(c, recipient, take(c, card.id))
      }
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
      attackRange: (c, n) => Math.max(n, ...suits(c, 'study').filter((card) => card.slot === 'weapon').map((card) => card.range)),
    },
    note: '学习牌的距离、手牌上限及英姿自动实现，其他学习装备效果由房主裁定。',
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
  register(22, '原神', {
    kind: 'reactive',
    note: '可跳过摸牌、出牌和弃牌。跳过判定和指定牌的完整流转可由房主裁定。',
    events: {
      beforeDraw: (c, id) => offer(c.player, id, handOptions(c).map((p) => ({ ...p, value: 'draw' })), '可弃一张牌跳过摸牌，随机获得至多两名其他角色各一张牌。'),
      playStart: (c, id) => offer(c.player, id, handOptions(c).map((p) => ({ ...p, value: 'play' })), '可弃一张牌跳过出牌，并移动一张手牌。'),
      beforeDiscard: (c, id) => offer(c.player, id, handOptions(c).map((p) => ({ ...p, value: 'discard' })), '可弃一张牌跳过弃牌，积攒「原」。'),
    },
    resolve(c, a) {
      trash(c, a.cardIds[0])
      const progress = c.state.turn.originalSkips = (c.state.turn.originalSkips || 0) + 1
      if (a.value === 'draw') {
        c.state.turn.skipDraw = true
        for (const p of others(c).filter((p) => c.api.ownedCount(p)).slice(0, 2)) give(c, c.player, c.api.takeOwnedCard(c.state, p))
      }
      if (a.value === 'play') {
        const [from, to] = others(c)
        if (from?.hand.length) give(c, to || c.player, c.api.takeOwnedCard(c.state, from, ['hand']))
        c.api.queue(c.state, { type: 'beginDiscard' })
      }
      if (a.value === 'discard') {
        c.state.turn.skipDiscard = true
        c.api.draw(c.state, c.player, progress)
        for (const card of c.player.hand.slice(-progress)) c.player.sideCards.push({ ...take(c, card.id), original: true })
      }
    },
  })
  register(22, '启动', {
    kind: 'reactive',
    events: {
      beforeTarget: (c, id) => c.source?.id !== c.player.id && c.player.hp > 1 ?
        offer(c.player, id, suits(c, 'original').map((card) => ({ cardIds: [card.id] })), '失去一点体力并移去一张「原」，抵消这张牌。', { targetId: c.source?.id }) : null,
    },
    hooks: {
      cancelTarget(c, value) {
        if (!c.player.flags.launch) return value
        delete c.player.flags.launch
        return true
      },
    },
    resolve(c, a) {
      const spent = take(c, a.cardIds[0])
      if (!spent) return
      c.player.flags.launch = true
      c.api.loseHp(c.state, c.player, 1)
      discard(c, spent)
      const recipient = target(c, a)
      const card = recipient ? c.api.takeOwnedCard(c.state, recipient) : null
      if (card) {
        if (isRed(card) === isRed(spent)) c.api.draw(c.state, c.player, 1)
        if (card.suit === spent.suit) c.api.heal(c.state, c.player, 1)
        discard(c, card)
      }
    },
  })
  register(23, '选拔', {
    kind: 'passive',
    events: {
      setup: (c, id) => skillEffect(c.player, id, { value: 'fill' }),
      afterDraw: (c, id) => offer(c.player, id, handOptions(c), '可用一张手牌交换竞赛学生。'),
      afterDiscard: (c, id) => offer(c.player, id, handOptions(c), '可用一张手牌交换竞赛学生。'),
    },
    note: '每次交换一张竞赛学生，按底至顶顺序。',
    resolve(c, a) {
      if (a.value === 'fill') {
        for (let i = 0; i <= c.state.players.length; i++) {
          const card = c.api.takeTop(c.state)
          if (card) c.player.sideCards.push({ ...card, student: true })
        }
        return
      }
      const card = c.player.sideCards.find((item) => item.student)
      const replacement = take(c, a.cardIds[0])
      if (card && replacement) {
        const subject = take(c, card.id)
        delete subject.student
        give(c, c.player, subject)
        c.player.sideCards.push({ ...replacement, student: true })
      } else if (replacement) give(c, c.player, replacement)
    },
  })
  register(23, '停课', {
    kind: 'reactive',
    note: '每次保护一名角色。',
    events: {
      end: (c, id) => suits(c, 'student').length ? offer(c.player, id, people(c), '移去一名竞赛学生，使一名角色暂免非雷伤害。') : null,
    },
    globalHooks: {
      damage: (c, n) => c.player.flags.classCancelled?.id === c.target.id &&
        c.player.flags.classCancelled.turn >= c.state.turn.number && c.element !== 'thunder' ? 0 : n,
    },
    resolve(c, a) {
      trash(c, suits(c, 'student')[0]?.id)
      c.player.flags.classCancelled = { id: a.targetIds[0], turn: c.state.turn.number + alive(c).length - 1 }
    },
  })
  register(23, '独占', {
    kind: 'active',
    actions(c) {
      const count = suits(c, 'student').length
      return alive(c).filter((p) => p.hand.length <= 1 && count >= p.hand.length + 1).map((p) => ({ targetIds: [p.id] }))
    },
    resolve(c, a) {
      const p = target(c, a)
      for (const item of suits(c, 'student').slice(0, p.hand.length + 1)) trash(c, item.id)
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
  register(26, '理财', {
    kind: 'reactive',
    note: '弃牌阶段的牌卷入理财池。当前不改变他人的摸牌数，达到点数后按座次分发。',
    globalEvents: {
      afterDiscard: (c, id) => c.cards.length ? skillEffect(c.player, id, {}, { ids: c.cards.map((card) => card.id) }) : null,
    },
    resolve(c) {
      for (const id of c.data.ids) {
        const entry = c.api.removeCard(c.state.discard, id)
        if (entry) c.player.sideCards.unshift({ ...entry, funds: true })
      }
      const pile = suits(c, 'funds')
      if (pile.length) pile.at(-1).public = true
      if (!pile.length || pile.length < rankValue(pile.at(-1))) return
      const order = c.api.inOrder(c.state, c.player.id, true)
      for (const [i, card] of pile.entries()) {
        const drawn = take(c, card.id)
        delete drawn.public
        delete drawn.funds
        give(c, order[i % order.length], drawn)
      }
    },
  })
  register(26, '书记', {
    kind: 'reactive',
    globalEvents: { dying: (c, id) => c.player.flags.secretary ? null : offer(c.player, id, [{}], '限一次，将场上所有手牌、装备和判定牌归入理财池。') },
    resolve(c) {
      c.player.flags.secretary = true
      for (const p of alive(c)) for (const zone of ['hand', 'equipment', 'judgment']) {
        for (const card of [...p[zone]]) c.player.sideCards.push({ ...c.api.removeZoneCard(c.state, p, zone, card.id), funds: true })
      }
      const pile = suits(c, 'funds')
      if (pile.length) pile.at(-1).public = true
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
    note: '发量、翻面和秃头自动结算。即时改花色、点数暂由房主裁定。',
    events: { afterJudgment: (c, id) => offer(c.player, id, [{}], '重设发量并翻面。') },
    hooks: { handLimit: (c, n) => c.player.markers.hair === 0 ? 1 : n },
    resolve(c) {
      c.player.markers.hair = Math.round((c.player.maxHp + alive(c).length) / 2)
      c.api.flip(c.state, c.player)
    },
  })
  register(29, '智顶', {
    kind: 'reactive',
    note: '可选一张置顶，其他剩余牌保持先前顺序。',
    events: {
      hpLost(c, id) {
        const cards = c.state.deck.slice(-(alive(c).length < c.state.players.length / 2 ? 3 : 2)).reverse()
        return offer(c.player, id, cards.map((card) => ({ cardIds: [card.id] })), '查看牌堆顶并决定下一张牌。', { cards })
      },
    },
    resolve(c, a) {
      const chosen = c.api.removeCard(c.state.deck, a.cardIds[0])
      if (chosen) c.state.deck.push(chosen)
    },
  })
  register(29, '后起', {
    kind: 'passive',
    events: { flipped: (c, id) => skillEffect(c.player, id) },
    resolve: (c) => c.api.draw(c.state, c.player, 2, true),
  })
  register(30, '虫飞', {
    kind: 'reactive',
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
          c.api.queue(c.state, offer(c.player, a.skillId, options, '猜下一张牌名字数更多、相同或更少。', {
            previous: card, cards: [card],
            onPass: skillEffect(c.player, a.skillId, { value: 'stop' }, { previous: card }),
          }))
        }
        return
      }
      const { previous, previousWon } = c.data
      if (a.value === 'stop') { if (!previousWon) discard(c, previous); return }
      if (a.value === 'take') {
        // Older saved games can have an unclaimed card in the pass action.
        if (c.data.card) {
          give(c, c.player, c.data.card)
          c.player.flags.insectCards++
        }
        return
      }
      const card = c.api.takeTop(c.state)
      if (!card) { if (!previousWon) discard(c, previous); return }
      c.api.log(c.state, 'reveal', `${c.player.name}亮出下一张虫飞牌。`, c.player.id, { card })
      const delta = card.name.length - previous.name.length
      const correct = delta < 0 ? 'smaller' : delta > 0 ? 'larger' : 'equal'
      if (a.value === correct) {
        give(c, c.player, ...(previousWon ? [card] : [previous, card]))
        c.player.flags.insectCards += previousWon ? 1 : 2
        c.api.queue(c.state, offer(c.player, a.skillId, ['larger', 'equal', 'smaller'].map((value) => ({ value })),
          '猜接下来一张，或结束虫飞。', { previous: card, previousWon: true, cards: [card] }))
      } else {
        if (!previousWon) discard(c, previous)
        discard(c, card)
      }
    },
  })
  register(30, '鸡舞', {
    kind: 'active',
    transforms(c, card) {
      const dances = c.player.flags.chickenDance
      const used = dances?.turn === c.state.turn.number ? dances.count : 0
      return used + 2 < c.player.flags.insectCards ? Object.values(cardDefinitions)
        .filter((definition) => definition.type !== 'equipment' && definition.name.length === card.name.length && definition.kind !== card.kind)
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
      prepare: (c, id) => c.subject !== c.player ? offer(c.player, id, ['friend', 'self'].map((value) => ({ value })), '选择双方手牌数调整顺序。', { targetId: c.subject.id }) : null,
      end: (c, id) => c.player.flags.care?.turn === c.state.turn.number ?
        skillEffect(c.player, id, { value: 'end' }, { targetId: c.subject.id }) : null,
    },
    resolve(c, a) {
      const other = target(c, a)
      if (!other?.alive) return
      if (a.value !== 'end') c.player.flags.care = { turn: c.state.turn.number, first: a.value }
      const adjustOther = (c.player.flags.care.first === 'friend') !== (a.value === 'end')
      const [recipient, baseline] = adjustOther ? [other, c.player] : [c.player, other]
      const delta = baseline.hand.length - recipient.hand.length
      if (delta > 0) c.api.draw(c.state, recipient, delta)
      else for (const card of recipient.hand.slice(0, -delta)) discard(c, c.api.removeZoneCard(c.state, recipient, 'hand', card.id))
    },
  })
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

  register(32, '对骂', {
    kind: 'active',
    note: '每次消耗一点蓄力，双方用点数最高的手牌拼点，胜者向败者发起辩论。',
    events: {
      setup: (c, id) => skillEffect(c.player, id, { value: 'start' }),
      afterDiscard: (c, id) => skillEffect(c.player, id, { value: 'charge' }, { count: c.cards.length }),
    },
    actions: (c) => c.player.markers.charge && c.player.hand.length ? people(c, (p) => p.hand.length > 0) : [],
    resolve(c, a) {
      if (a.value === 'start') { c.player.markers.charge = 2; return }
      if (a.value === 'charge') { c.player.markers.charge = Math.min(4, (c.player.markers.charge || 0) + c.data.count); return }
      c.player.markers.charge--
      const peer = target(c, a)
      const top = (p) => p.hand.reduce((best, card) => rankValue(best) >= rankValue(card) ? best : card)
      const first = top(c.player)
      const second = top(peer)
      discard(c, take(c, first.id))
      discard(c, c.api.removeZoneCard(c.state, peer, 'hand', second.id))
      if (rankValue(first) !== rankValue(second)) {
        const [winner, loser] = rankValue(first) > rankValue(second) ? [c.player, peer] : [peer, c.player]
        if (winner === c.player) c.player.markers.charge++
        c.api.virtualCard(c.state, winner, 'duel', [loser.id])
      }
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
        ['basic', 'trick'].includes(cardDefinitions[c.kind]?.type) && ready(c, id) ?
        offer(c.player, id, [{ value: 'judge' }, ...[...c.player.hand, ...c.player.equipment].map((card) => ({ cardIds: [card.id] }))],
          '弃牌或判定，花色相同则再用一次。', { card: c.card, kind: c.kind, targets: c.targets }) : null,
    },
    note: '起舞自动复用基本牌与普通计策。',
    resolve(c, a) {
      if (a.value !== 'verdict') use(c, a.skillId)
      if (a.value === 'judge') {
        c.api.beginJudgment(c.state, c.player, '起舞', skillEffect(c.player, a.skillId, { value: 'verdict' }, c.data))
        return
      }
      const payment = a.value === 'verdict' ? c.data.verdict : take(c, a.cardIds[0])
      if (payment && payment.suit === c.data.card.suit) {
        c.api.virtualCard(c.state, c.player, c.data.kind, c.data.targets, { card: c.data.card })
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
          const options = c.subject.hand.filter((card) => isAttack(card.kind) || card.kind === 'duel').map((card) => ({ cardIds: [card.id] }))
          const onPass = skillEffect(c.player, id, { value: 'penalty' }, { targetId: c.subject.id })
          return options.length ? offer(c.subject, id, options, '使用突袭或辩论回应白眼，否则失去一点体力。', { targetId: c.player.id, onPass }) : onPass
        }
        return null
      },
    },
    resolve(c, a) {
      const p = target(c, a)
      if (a.value === 'penalty') { delete c.player.flags.glare; c.api.loseHp(c.state, p, 1, c.player.id); return }
      if (a.cardIds?.length) {
        const card = take(c, a.cardIds[0])
        if (card) {
          delete p.flags.glare
          c.api.virtualCard(c.state, c.player, card.kind, [p.id], { card })
          discard(c, card)
        }
      } else c.player.flags.glare = p.id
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
  register(40, '捡垃圾', {
    kind: 'reactive',
    globalEvents: {
      cardDiscarded: (c, id) => c.state.discard.some((card) => card.id === c.card.id) ?
        offer(c.player, id, [{ cardIds: [c.card.id] }], '判定。若颜色相同，从弃牌和判定牌中获得一张。', { cards: [c.card] }) : null,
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
      afterDamage: (c, id) => ready(c, id) && c.source?.alive && c.source !== c.player ?
        offer(c.player, id, [{ targetIds: [c.source.id] }], '对伤害来源发起辩论。') : null,
    },
    note: '为避免两个互相反击的角色进入无尽结算，每回合最多触发一次。',
    resolve(c, a) { use(c, a.skillId); c.api.virtualCard(c.state, c.player, 'duel', a.targetIds) },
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
    events: { prepare: (c, id) => offer(c.player, id, [
      { value: 'draw', label: '规矩：多摸两张牌' },
      { value: 'keep', label: '规矩：跳过弃牌阶段' },
      { value: 'rejudge', label: '规矩：本回合可以改判' },
    ], '选择一项本回合获得的能力。') },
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
