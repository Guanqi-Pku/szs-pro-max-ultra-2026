const { arrangeDeckOffer, placeDeckCards } = require('./deck-arrangement')
const { isEntanglement } = require('./side-piles')
const { grantSkills } = require('./skills')
const { forcedAttacks } = require('./actions')
const { RANKS, SUITS, cardDefinitions, isAttack, isRed, rankValue } = require('./cards')

module.exports = ({ register, offer, skillEffect }) => {
  const others = (c) => c.api.inOrder(c.state, c.player.id)
  const targets = (c, predicate = () => true) => others(c).filter(predicate).map((target) => ({ targetIds: [target.id] }))
  const ready = (c, id) => c.player.usedSkills[id] !== c.state.turn.number
  const use = (c, id) => { c.player.usedSkills[id] = c.state.turn.number }
  const get = (c, a) => c.api.player(c.state, a.targetIds?.[0] || c.data?.targetId)
  const take = (c, id) => c.api.removeZoneCard(c.state, c.player, 'hand', id)
  const trash = (c, card) => c.api.discard(c.state, card)
  const transfer = (c, target, ...cards) => c.api.gainHandCards(c.state, target, ...cards)
  const automatic = (id, handler, name, kind = 'passive') => ({
    kind, events: { [name]: (c) => skillEffect(c.player, id) }, resolve: handler,
  })
  const pair = (cards, predicate = () => true) => cards.flatMap((first, index) =>
    cards.slice(index + 1).filter((second) => predicate(first, second)).map((second) => ({ cardIds: [first.id, second.id] })))

  register(1, '玩乐', { kind: 'active', transforms: (c, card) => card.suit === 'diamond' ? ['skipPlay'] : [] })
  register(1, '月亮', {
    kind: 'reactive',
    globalEvents: {
      judgmentRevealed(c, id) {
        const judgment = moonJudgment(c.state, c.judgmentId)
        if (!judgment || judgment.moonOwners?.includes(c.player.id)) return null
        const options = []
        if (moonCard(c.card)) options.push({ value: 'redraw', label: '月亮：获得此牌并重新判定' })
        if (c.card.suit !== 'heart') {
          for (const card of [...c.player.hand, ...c.player.equipment].filter(moonCard)) options.push({ cardIds: [card.id] })
        }
        return offer(c.player, id, options, '可获得判定牌并重新判定，或用牌交换当前判定牌。', { judgmentId: c.judgmentId, cards: [c.card] })
      },
      judged: (c, id) => blackQueen(c.card) ?
        skillEffect(c.player, id, {}, { targetId: c.subject.id }) : null,
    },
    resolve(c, a) {
      if (c.data.judgmentId == null) {
        const target = get(c, {})
        if (target?.alive) c.api.loseHp(c.state, target, 2)
        return
      }
      const judgment = moonJudgment(c.state, c.data.judgmentId)
      const previous = judgment?.verdict
      if (!previous || judgment.moonOwners?.includes(c.player.id)) return
      if (a.value === 'redraw' ? !moonCard(previous) : previous.suit === 'heart') return
      const cardId = a.cardIds?.[0]
      const zone = c.api.findZoneCard(c.player, cardId)
      const payment = ['hand', 'equipment'].includes(zone) ? c.player[zone].find((card) => card.id === cardId) : null
      if (a.value !== 'redraw' && (!payment || !moonCard(payment))) return
      judgment.verdict = a.value === 'redraw' ? c.api.takeTop(c.state) : c.api.removeZoneCard(c.state, c.player, zone, cardId)
      judgment.moonOwners = [...(judgment.moonOwners || []), c.player.id]
      c.api.log(c.state, 'reveal', `${c.player.name}发动月亮改变了判定牌。`, c.player.id, { card: judgment.verdict })
      if (a.value === 'redraw') {
        // Re-open the reveal window with the new card and invalidate offers made for the original reveal.
        c.state.effects = c.state.effects.filter((effect) => effect.type !== 'skillOffer' || effect.data.judgmentId !== judgment.judgmentId)
        if (judgment.verdict) c.api.queue(c.state, { type: 'skillEvent', name: 'judgmentRevealed', playerId: judgment.playerId, card: judgment.verdict, judgmentId: judgment.judgmentId })
      }
      transfer(c, c.player, previous)
    },
  })
  const blackQueen = (card) => card.suit === 'spade' && card.rank === 'Q'
  const moonCard = (card) => card.suit === 'heart' || blackQueen(card)
  const moonJudgment = (state, id) => state.effects.find((effect) => effect.type === 'finishJudgment' && effect.judgmentId === id)

  register(2, '化解', {
    kind: 'reactive',
    transforms: (c) => ['dodge', 'counter'].includes(c.pending?.kind) ? [c.pending.kind] : [],
    onConversion(c, a, card) {
      if (card.suit === 'heart') return
      c.api.beginJudgment(c.state, c.player, '化解', skillEffect(c.player, a.skillId))
    },
    resolve(c) { if (c.data.verdict?.suit === 'heart' && c.player.maxHp > 2) c.api.changeMaxHp(c.state, c.player, -1) },
  })
  register(2, '牌上限', { kind: 'passive', hooks: { handLimit: (c) => c.player.maxHp * 2 } })
  register(3, '贴贴', {
    kind: 'reactive',
    events: { prepare: (c, id) => offer(c.player, id, targets(c, (p) => p.id !== c.player.flags.bond), '选择一名角色建立贴贴关系。') },
    hooks: { distanceFrom: (c, n) => c.player.flags.bond === c.target.id ? n - c.state.players.length : n },
    resolve(c, a) { c.player.flags.bond = get(c, a)?.id },
  })
  register(4, '纠缠', {
    kind: 'reactive',
    events: {
      afterDealtDamage: (c, id) => c.target.id !== c.player.id && c.target.alive &&
        c.player.hand.length >= 2 && !c.effect.entangled ?
        offer(c.player, id, [{ targetIds: [c.target.id] }], '放下全部手牌进行纠缠。') : null,
    },
    resolve(c, a) {
      const target = get(c, a)
      const amount = c.player.hand.length
      if (!target?.alive || amount < 2) return
      c.player.sideCards.push(...c.player.hand.splice(0).map(card => ({ ...card, entangledPile: true })))
      c.api.damage(c.state, target, 1, c.player.id, { entangled: true })
      for (let i = 0; i < amount; i++) {
        if (i % 2 === 0) c.api.draw(c.state, c.player, 1)
        else {
          const card = c.api.takeTop(c.state)
          if (card) c.player.sideCards.push({ ...card, entangledPile: true })
        }
      }
    },
  })
  register(4, '原谅', {
    kind: 'reactive',
    globalEvents: {
      handLost(c, id) {
        if (c.subject.hand.length || !c.player.sideCards.some(isEntanglement)) return null
        return c.subject === c.player ? skillEffect(c.player, id, {}, { targetId: c.subject.id }) :
          offer(c.subject, id, [{ targetIds: [c.subject.id] }], '抽取一张纠缠牌。', { ownerId: c.player.id })
      },
    },
    resolve(c, a) {
      const owner = c.api.player(c.state, c.data.ownerId) || c.player
      const entangled = owner.sideCards.filter(isEntanglement)
      if (!entangled.length || c.player.hand.length && owner === c.player) return
      const picked = owner === c.player ? entangled : [entangled[c.api.random(c.state, entangled.length)]]
      for (const entry of picked) {
        const card = c.api.removeZoneCard(c.state, owner, 'sideCards', entry.id)
        delete card.entangledPile
        transfer(c, c.player, card)
      }
    },
  })
  register(5, '鸡汤', {
    kind: 'active', actions: (c, id) => ready(c, id) ? [{}] : [],
    resolve(c, a) {
      if (a.value === 'judge') {
        const target = get(c, a)
        if (target?.alive) c.api.beginJudgment(c.state, target, '鸡汤', skillEffect(c.player, a.skillId, { value: 'verdict' }, c.data))
        return
      }
      if (a.value === 'verdict') {
        const target = get(c, a)
        if (!target?.alive || !c.data.verdict) return
        if (isRed(c.data.verdict)) c.api.heal(c.state, target, 1)
        else c.api.damage(c.state, target, 1)
        return
      }
      use(c, a.skillId)
      c.api.queue(c.state, ...others(c).map((target) => skillEffect(c.player, a.skillId, { value: 'judge' }, { targetId: target.id })))
    },
  })
  register(5, '秃头', { kind: 'passive', hooks: { handLimit: () => 1 } })
  register(5, '收大小本', {
    kind: 'active',
    actions(c, id) {
      if (!ready(c, id)) return []
      const single = targets(c, (p) => c.api.ownedCount(p) > 0)
      return single.concat(single.flatMap((one, i) => single.slice(i + 1).map((two) => ({ targetIds: [...one.targetIds, ...two.targetIds] }))))
    },
    resolve(c, a) {
      use(c, a.skillId)
      for (const id of a.targetIds) transfer(c, c.player, c.api.takeOwnedCard(c.state, c.api.player(c.state, id)))
    },
  })
  register(6, '留作业', {
    kind: 'reactive',
    events: { prepare: (c, id) => offer(c.player, id, targets(c, (p) => p.id !== c.player.flags.lastHomework), '选择一名角色，本轮封禁其技能。') },
    resolve(c, a) {
      const target = get(c, a)
      if (!target?.alive) return
      c.player.flags.lastHomework = target.id
      target.flags.silencedUntil = c.state.turn.number + c.api.living(c.state).length - 1
      target.markers.silenced = 1
    },
  })
  register(6, '巧克力', {
    kind: 'reactive',
    events: {
      afterDamage: (c, id) => Array.from({ length: c.amount }, () =>
        offer(c.player, id, [{}], '摸两张牌，再决定是否交给其他角色。')),
    },
    resolve(c, a) {
      const remaining = c.data.remaining || Number(Boolean(c.data.distribution))
      if (remaining) {
        const recipient = get(c, a)
        if (!recipient?.alive) return
        const card = take(c, a.cardIds[0])
        if (!card) return
        c.api.queue(c.state, chocolateGift(c, a.skillId, remaining - 1))
        transfer(c, recipient, card)
      } else {
        c.api.draw(c.state, c.player, 2)
        c.api.queue(c.state, chocolateGift(c, a.skillId, 2))
      }
    },
  })

  function chocolateGift(c, id, remaining) {
    if (!remaining) return null
    const options = targets(c).flatMap((target) => c.player.hand.map((card) => ({ ...target, cardIds: [card.id] })))
    return offer(c.player, id, options, `可将一张牌交给其他角色，还可交出 ${remaining} 张。`, { remaining })
  }

  register(7, '八卦', {
    kind: 'reactive',
    responses: (c, id) => !c.api.equipCards(c.player, 'armor').length &&
      (c.pending.kind === 'dodge' || (c.pending.kind === 'attack' && c.state.turn.playerId !== c.player.id)) &&
      c.pending.failedSkills?.[id] !== true ? [{}] : [],
    resolve(c, a) {
      if (a.value !== 'verdict') {
        c.api.beginJudgment(c.state, c.player, '八卦', skillEffect(c.player, a.skillId, { value: 'verdict' }, { pending: c.pending }))
        return 'handled'
      }
      const { verdict, pending } = c.data
      if (verdict && isRed(verdict)) c.api.queue(c.state, { type: 'assistedResponse', pending, kind: pending.kind })
      else c.api.queue(c.state, { type: 'resumePending', pending: { ...pending, failedSkills: { ...pending.failedSkills, [a.skillId]: true } } })
    },
  })
  register(7, '估分', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? targets(c, (p) => p.hand.length > 0).flatMap((p) => SUITS.map((value) => ({ ...p, value }))) : [],
    resolve(c, a) {
      use(c, a.skillId)
      const target = get(c, a)
      const card = c.api.takeOwnedCard(c.state, target, ['hand'])
      if (card.suit === a.value) {
        transfer(c, target, card)
        c.api.damage(c.state, target, 1, c.player.id)
      } else transfer(c, c.player, card)
    },
  })
  register(8, '绝顶', {
    kind: 'reactive',
    events: {
      prepare(c, id) {
        return arrangeDeckOffer(c.state, c.player, id, c.api.living(c.state).length >= 4 ? 5 : 3)
      },
    },
    resolve: placeDeckCards,
  })
  register(8, '背书', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? targets(c, (p) => p.hand.length > 0).flatMap(({ targetIds: [first] }) =>
      others(c).filter((p) => p.id !== first).map((p) => ({ targetIds: [first, p.id] }))) : [],
    resolve(c, a) {
      const id = a.skillId
      if (!c.data) {
        use(c, id)
        const [first, second] = a.targetIds.map(id => c.api.player(c.state, id))
        const choices = first.hand.map(card => ({ cardIds: [card.id], value: 'show' }))
        const data = { ownerId: c.player.id, firstId: first.id, secondId: second.id }
        c.api.queue(c.state, offer(first, id, choices, '背书：选择一张手牌展示。', {
          ...data, targetId: second.id, onPass: skillEffect(first, id, choices[0], data),
        }))
        return
      }
      const { ownerId, firstId, secondId, shownId } = c.data
      if (a.value === 'fail') {
        c.api.loseHp(c.state, c.player, 1, ownerId)
        return
      }
      if (a.value === 'match') {
        const first = c.api.player(c.state, firstId)
        const card = c.player.hand.find(card => card.id === a.cardIds[0] && card.suit === c.data.suit)
        if (!card) {
          c.api.loseHp(c.state, c.player, 1, ownerId)
          return
        }
        c.api.log(c.state, 'reveal', `${c.player.name}展示同花色牌 ${card.name}。`, c.player.id, { card })
        if (first?.alive) trash(c, c.api.removeZoneCard(c.state, first, 'hand', shownId))
        return
      }
      const second = c.api.player(c.state, secondId)
      const card = c.player.hand.find(card => card.id === a.cardIds?.[0]) || c.player.hand[0]
      if (!card || !second?.alive) return
      c.api.log(c.state, 'reveal', `${c.player.name}为背书展示了${card.name}。`, c.player.id, { card })
      const data = { ownerId, firstId, shownId: card.id, suit: card.suit }
      const fail = skillEffect(second, id, { value: 'fail' }, data)
      const options = second.hand.filter(item => item.suit === card.suit).map(item => ({ cardIds: [item.id], value: 'match' }))
      c.api.queue(c.state, offer(second, id, options, '背书：展示一张同花色手牌，或失去一点体力。', {
        ...data, targetId: c.player.id, cards: [card], onPass: fail,
      }) || fail)
    },
    note: '数字版按每回合一次，两名其他角色依次选择展示。第二名放弃展示时失去一点体力。',
  })
  register(9, '共舞', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? c.player.hand.map((card) => ({ cardIds: [card.id] })) : [],
    resolve(c, a) {
      use(c, a.skillId)
      const card = c.player.hand.find((item) => item.id === a.cardIds[0])
      c.api.log(c.state, 'reveal', `${c.player.name}展示了共舞的${card.name}。`, c.player.id, { card })
      let joined = 0
      for (const target of others(c)) {
        if (target.hand.some((item) => item.suit === card.suit)) {
          joined++
          c.api.draw(c.state, target, 1)
        }
      }
      c.api.draw(c.state, c.player, Math.max(1, joined))
    },
    note: '匹配花色的队员自动参加，无须逐一确认。',
  })
  register(9, '摸鱼', {
    kind: 'reactive',
    events: { prepare: (c, id) => offer(c.player, id, [{ value: 'skip' }], '跳过自己的回合，获得一次免伤。') },
    hooks: {
      damageReceived(c, amount) {
        if (amount <= 0 || !c.player.markers.免伤) return amount
        if (--c.player.markers.免伤 === 0) delete c.player.markers.免伤
        return 0
      },
    },
    resolve(c) {
      c.state.turn.skipWholeTurn = true
      c.player.markers.免伤 = (c.player.markers.免伤 || 0) + 1
    },
  })
  register(10, '唤雷', { kind: 'active', transforms: (c, card) => card.suit === 'spade' ? ['lightning'] : [] })
  register(10, '御雷', { kind: 'passive', hooks: { anyJudgmentTarget: () => true } })
  register(10, '降雷', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? RANKS.map((value) => ({ value })) : [],
    hooks: {
      lightningHit(c, initial) {
        if (!c.player.flags.lightningGuess) return initial
        const hit = c.verdict.rank === c.player.flags.lightningGuess
        if (hit) {
          c.api.changeMaxHp(c.state, c.player, 1)
          c.api.heal(c.state, c.player, 1)
          c.player.markers.lightning = (c.player.markers.lightning || 0) + 1
        }
        return hit
      },
      drawCount: (c, n) => n + (c.player.markers.lightning || 0),
    },
    note: '选定雷电点数可在出牌阶段更新，并持续用于后续判定。',
    resolve(c, a) { use(c, a.skillId); c.player.flags.lightningGuess = a.value },
  })
  register(11, '战争践踏', {
    kind: 'active',
    actions: c => pair([...c.player.hand, ...c.player.equipment], (a, b) => a.suit && a.suit === b.suit),
    resolve(c, a) {
      const cards = a.cardIds.map(id => c.api.removeZoneCard(c.state, c.player, c.api.findZoneCard(c.player, id), id))
      const virtual = { kind: 'raid', suit: cards[0].suit, rank: null }
      c.state.turn.plays++
      c.api.virtualCard(c.state, c.player, 'raid', [], { card: virtual, skillId: a.skillId })
      for (const card of cards) trash(c, card)
    },
  })
  register(12, '晦气', {
    kind: 'reactive',
    globalEvents: {
      prepare: (c, id) => c.subject.id !== c.player.id ? offer(c.player, id, [{ targetIds: [c.subject.id] }], `让${c.subject.name}少摸一张，并增加其与你的距离。`) : null,
    },
    globalHooks: { drawCount: (c, n) => c.player.flags.unlucky === c.subject.id ? Math.max(0, n - 1) : n },
    hooks: { distanceTo: (c, n) => c.target.id === c.player.flags.unlucky ? n + 1 : n },
    resolve(c, a) { c.player.flags.unlucky = a.targetIds[0] },
  })
  register(12, '贵妃', {
    kind: 'active',
    actions: c => pair([...c.player.hand, ...c.player.equipment]).flatMap(value => targets(c).map(target => ({ ...value, ...target }))),
    resolve(c, a) {
      const target = get(c, a)
      const cards = a.cardIds.map(id => c.api.removeZoneCard(c.state, c.player, c.api.findZoneCard(c.player, id), id))
      c.api.loseHp(c.state, target, 1, c.player.id)
      c.api.loseHp(c.state, c.player, 1, c.player.id)
      transfer(c, target, ...cards)
    },
  })
  register(13, '孝道', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? targets(c).flatMap((target) => ['hand', 'damage'].map((value) => ({ ...target, value }))) : [],
    hooks: { damageReceived: (c, n) => c.source?.id === c.player.flags.father && (isAttack(c.kind) || c.kind === 'duel') ? n + 1 : n },
    resolve(c, a) {
      use(c, a.skillId)
      const target = get(c, a)
      c.player.flags.father = target.id
      if (a.value === 'damage') c.api.damage(c.state, target, 1, c.player.id)
      else transfer(c, c.player, c.api.takeOwnedCard(c.state, target, ['hand']))
    },
  })
  register(13, '卓越', { kind: 'passive', hooks: { dodgesRequired: () => 2, duelRequired: () => 2 } })
  register(14, '抄词', {
    kind: 'reactive',
    globalEvents: {
      afterDealtDamage: (c, id) => ready(c, id) && c.subject.alive ?
        offer(c.player, id, [{ value: 'one' }, { value: 'two' }], '摸牌并给造成伤害的角色等量牌。', { targetId: c.subject.id }) : null,
      end: (c, id) => c.player.flags.copyDamage?.turn === c.state.turn.number ? skillEffect(c.player, id, {}, { end: true }) : null,
    },
    note: '赠出的牌由系统按手牌顺序选择。',
    resolve(c, a) {
      if (c.data.end) {
        const mark = c.player.flags.copyDamage
        const target = c.api.player(c.state, mark.targetId)
        if (target?.alive && c.state.log.some((entry) => entry.id > mark.logId && entry.type === 'damage' && entry.actorId === target.id)) {
          c.api.draw(c.state, c.player, 1)
        } else if (target?.alive) {
          c.api.loseHp(c.state, target, 1, c.player.id)
          trash(c, c.api.takeOwnedCard(c.state, target, ['hand']))
        }
        return
      }
      use(c, a.skillId)
      const target = get(c, a)
      const amount = a.value === 'two' ? 2 : 1
      c.api.draw(c.state, c.player, amount)
      for (const card of c.player.hand.slice(0, amount)) transfer(c, target, take(c, card.id))
      c.player.flags.copyDamage = { targetId: target.id, turn: c.state.turn.number, logId: c.state.lastLogId }
    },
  })
  register(15, '体能', {
    kind: 'passive',
    events: {
      playStart(c) { c.player.flags.previousCard = null },
      cardUsed: stamina,
      cardResponded: stamina,
    },
    resolve: (c) => c.api.draw(c.state, c.player, 1),
  })

  function stamina(c, id) {
    if (c.state.turn.playerId !== c.player.id || c.state.turn.phase !== 'play' || !c.card) return null
    const previous = c.player.flags.previousCard
    c.player.flags.previousCard = { suit: c.card.suit, rank: c.card.rank, kind: c.kind }
    const matches = (c.card.rank && c.card.rank === previous?.rank) || (c.card.suit && c.card.suit === previous?.suit)
    return matches ? skillEffect(c.player, id) : null
  }

  register(15, '警觉', {
    kind: 'reactive',
    events: {
      setup: (c, id) => skillEffect(c.player, id),
      end: (c, id) => offer(c.player, id, c.player.hand.map((card) => ({ cardIds: [card.id] })), '可替换角色牌旁的警。'),
      beforeTarget(c, id) {
        const guard = c.player.sideCards.find((card) => card.guard)
        const type = cardDefinitions[c.kind]?.type
        if (!c.source || c.source === c.player || !['basic', 'trick'].includes(type) || !guard || !c.card?.suit || isRed(guard) !== isRed(c.card)) return null
        return offer(c.player, id, SUITS.map((value) => ({ value })), '声明花色，判定相符时避开此牌。', {
          useId: c.effect?.useId, cardId: c.card.id,
        })
      },
    },
    hooks: {
      cancelTarget(c, value) {
        const guard = c.player.flags.guardCancel
        if (!guard || guard.useId !== c.effect?.useId || guard.cardId !== c.card?.id) return value
        delete c.player.flags.guardCancel
        return true
      },
    },
    resolve(c, a) {
      if (a.value === 'verdict') {
        if (c.data.verdict?.suit === c.data.suit) c.player.flags.guardCancel = { useId: c.data.useId, cardId: c.data.cardId }
        return
      }
      if (SUITS.includes(a.value)) {
        c.api.beginJudgment(c.state, c.player, '警觉', skillEffect(c.player, a.skillId, { value: 'verdict' }, { ...c.data, suit: a.value }))
        return
      }
      const card = a.cardIds?.[0] ? take(c, a.cardIds[0]) : c.api.takeTop(c.state)
      if (!card) return
      const guard = c.player.sideCards.find((item) => item.guard)
      if (guard) transfer(c, c.player, c.api.removeZoneCard(c.state, c.player, 'sideCards', guard.id))
      card.guard = true
      c.player.sideCards.push(card)
    },
  })
  register(16, '奇算', {
    kind: 'passive',
    hooks: {
      attackLimit: (c, n) => c.card?.rank && c.player.flags.number && rankValue(c.card) % c.player.flags.number === 0 ? 100 : n,
      countAttack: (c, value) => c.card?.rank && c.player.flags.number && rankValue(c.card) % c.player.flags.number === 0 ? false : value,
    },
    events: {
      cardUsed: (c, id) => skillEffect(c.player, id, {}, { rank: rankValue(c.card) }),
    },
    resolve(c) {
      if (c.player.flags.number && c.data.rank && c.player.flags.number % c.data.rank === 0) c.api.draw(c.state, c.player, 1)
      c.player.flags.number = c.data.rank
    },
  })
  register(16, '逻辑', {
    kind: 'reactive',
    events: {
      afterDamage(c, id) {
        const options = c.player.hand.map((card) => ({ cardIds: [card.id] }))
        if (c.player.hand.length > 1) options.push({ cardIds: c.player.hand.map((card) => card.id) })
        return offer(c.player, id, options, '弃置一张或全部手牌，并摸回等量的牌。')
      },
    },
    note: '当前可选一张或全部，自动以最后弃置牌的点数更新记录。',
    resolve(c, a) {
      const all = a.cardIds.length === c.player.hand.length
      const cards = a.cardIds.map((id) => take(c, id))
      for (const card of cards) trash(c, card)
      c.api.draw(c.state, c.player, a.cardIds.length + Number(all))
      if (cards.at(-1)) c.player.flags.number = rankValue(cards.at(-1))
    },
  })
  register(17, '兽力', { kind: 'passive', hooks: { damageReceived: (c, n) => Math.min(1, n) } })
  register(17, '反咬', {
    kind: 'reactive',
    events: { afterDamage: (c, id) => offer(c.player, id, [{}], '判定并结算反咬。', { targetId: c.source?.id }) },
    resolve(c, a) {
      if (a.value !== 'verdict') {
        c.api.beginJudgment(c.state, c.player, '反咬', skillEffect(c.player, a.skillId, { value: 'verdict' }, c.data))
        return
      }
      const target = get(c, a)
      const card = c.data.verdict
      if (!card) return
      if (card.suit === 'heart') c.api.heal(c.state, c.player, 1)
      if (card.suit === 'diamond') transfer(c, c.player, c.api.removeCard(c.state.discard, card.id))
      if (card.suit === 'spade' && target?.alive && target.id !== c.player.id) {
        c.api.damage(c.state, target, 1, c.player.id, { retaliated: true })
      }
      if (card.suit === 'club' && target?.alive) trash(c, c.api.takeOwnedCard(c.state, target))
    },
  })
  register(18, '统筹', {
    kind: 'active',
    actions(c, id) {
      return others(c).flatMap(source => c.api.inOrder(c.state, source.id)
        .filter(p => c.api.distance(c.state, source, p) <= c.api.attackRange(c.state, source) &&
          (source.hand.length || !c.state.turn.commandRefusals?.some(pair => pair[0] === source.id && pair[1] === p.id) &&
            forcedAttacks(c.state, source, p, c.player).length))
        .map(target => ({ targetIds: [source.id, target.id] })))
    },
    note: '由被指定的角色选择交出突袭，否则失去随机手牌。',
    resolve(c, a) {
      if (a.value === 'take') {
        const source = get(c, a)
        if (!source?.alive) return
        const card = c.api.takeOwnedCard(c.state, source, ['hand'])
        if (card) transfer(c, c.player, card)
        else if (c.data.attackTargetId) (c.state.turn.commandRefusals ||= []).push([source.id, c.data.attackTargetId])
        return
      }
      if (c.data?.sourceId) {
        const source = c.player
        const target = c.api.player(c.state, c.data.targetId)
        c.api.useForcedCard(c.state, source, target, c.api.player(c.state, c.data.commanderId), a, a.skillId)
        return
      }
      const [source, target] = a.targetIds.map(id => c.api.player(c.state, id))
      const options = forcedAttacks(c.state, source, target, c.player)
      const fallback = skillEffect(c.player, a.skillId, { value: 'take' }, { targetId: source.id, attackTargetId: target.id })
      c.api.queue(c.state, offer(source, a.skillId, options,
        '统筹：对' + target.name + '使用杀，或交出一张随机手牌。', { sourceId: source.id, targetId: target.id,
          commanderId: c.player.id, onPass: fallback }) || fallback)
    },
  })
  register(18, '秃头', { kind: 'passive', hooks: { handLimit: (c) => c.player.flags.roleModel ? 2 : 1 } })
  register(18, '放弃（限定技）', {
    kind: 'active',
    actions: (c) => c.player.flags.gaveUp ? [] : [{}],
    responses: (c) => c.pending.kind === 'rescue' && c.pending.targetId === c.player.id && !c.player.flags.gaveUp ? [{}] : [],
    resolve(c) {
      c.player.flags.gaveUp = true
      for (const zone of ['hand', 'equipment', 'judgment']) {
        for (const item of [...c.player[zone]]) trash(c, c.api.removeZoneCard(c.state, c.player, zone, item.id))
      }
      c.api.changeMaxHp(c.state, c.player, -1)
      c.player.hp = c.player.maxHp
      c.api.draw(c.state, c.player, 1)
      return Boolean(c.pending)
    },
  })
  register(18, '榜样的力量', {
    kind: 'reactive',
    events: { afterJudgment: (c, id) => c.player.flags.gaveUp
      ? offer(c.player, id, [{}], '召唤一名榜样，再选择其一项技能。') : null },
    note: '榜样有独立的 1 点体力，与本体共用座位。杀可明确指定榜样，闪电在本体判定区结算。',
    resolve(c, a) {
      const { characters } = require('./catalog')
      if (a.value?.startsWith('learn:')) {
        const model = c.player.flags.roleModelFigure
        const skillId = a.value.slice(6)
        if (!model || !characters[model.characterId].skills.some(skill => skill.id === skillId)) return
        c.player.flags.roleModel = skillId
        model.skillId = skillId
        grantSkills(c, 'roleModel', [skillId])
        c.api.log(c.state, 'skill', c.player.name + '从榜样获得「' + skillId.split(':').at(-1) + '」。', c.player.id, { skillId })
        return
      }
      grantSkills(c, 'roleModel', [])
      const present = new Set(c.state.players.flatMap(p => [p.characterId, p.flags.roleModelFigure?.characterId]))
      const candidates = Object.values(characters).filter(hero => !present.has(hero.id) && hero.skills.some(skill => skill.kind !== 'manual'))
      const hero = candidates[c.api.random(c.state, candidates.length)]
      if (!hero) return
      const options = hero.skills.filter(skill => skill.kind !== 'manual').map(skill => ({ value: 'learn:' + skill.id, label: '学习「' + skill.name + '」' }))
      c.player.flags.roleModelFigure = { characterId: hero.id, hp: 1 }
      c.player.flags.roleModel = hero.id
      c.api.log(c.state, 'skill', c.player.name + '召唤了榜样' + hero.name + '。', c.player.id)
      c.api.queue(c.state, offer(c.player, a.skillId, options, '榜样的力量：选择要借用的技能。', {
        onPass: skillEffect(c.player, a.skillId, options[0]),
      }))
    },
  })
}
