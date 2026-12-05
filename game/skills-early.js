const { RANKS, SUITS, cardDefinitions, isAttack, isRed, rankValue } = require('./cards')

module.exports = ({ register, offer, skillEffect }) => {
  const others = (c) => c.api.inOrder(c.state, c.player.id)
  const targets = (c, predicate = () => true) => others(c).filter(predicate).map((target) => ({ targetIds: [target.id] }))
  const ready = (c, id) => c.player.usedSkills[id] !== c.state.turn.number
  const use = (c, id) => { c.player.usedSkills[id] = c.state.turn.number }
  const get = (c, a) => c.api.player(c.state, a.targetIds?.[0] || c.data?.targetId)
  const take = (c, id) => c.api.removeZoneCard(c.state, c.player, 'hand', id)
  const trash = (c, card) => c.api.discard(c.state, card)
  const judge = (c, name, target = c.player) => c.api.judge(c.state, target, name)
  const transfer = (c, target, card) => { if (target?.alive && card) target.hand.push(card) }
  const automatic = (id, handler, name, kind = 'passive') => ({
    kind, events: { [name]: (c) => skillEffect(c.player, id) }, resolve: handler,
  })
  const pair = (cards, predicate = () => true) => cards.flatMap((first, index) =>
    cards.slice(index + 1).filter((second) => predicate(first, second)).map((second) => ({ cardIds: [first.id, second.id] })))

  register(1, '玩乐', { kind: 'active', transforms: (c, card) => card.suit === 'diamond' ? ['skipPlay'] : [] })
  register(1, '月亮', {
    kind: 'reactive',
    note: '当前自动结算黑桃 Q 的体力流失。交换判定牌和重新判定由房主裁定。',
    globalEvents: {
      judged: (c, id) => c.card.suit === 'spade' && c.card.rank === 'Q' ?
        skillEffect(c.player, id, {}, { targetId: c.subject.id }) : null,
    },
    resolve(c) {
      const target = get(c, {})
      if (target?.alive) c.api.loseHp(c.state, target, 2)
    },
  })
  register(2, '化解', {
    kind: 'reactive',
    transforms: (c) => ['dodge', 'counter'].includes(c.pending?.kind) ? [c.pending.kind] : [],
    onConversion(c, a, card) {
      if (card.suit === 'heart') return
      const verdict = judge(c, '化解')
      if (verdict?.suit === 'heart' && c.player.maxHp > 2) c.api.changeMaxHp(c.state, c.player, -1)
      trash(c, verdict)
    },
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
      afterDealtDamage: (c, id) => c.target.id !== c.player.id && c.target.hp > 0 &&
        c.player.hand.length >= 2 && !c.effect.entangled ?
        offer(c.player, id, [{ targetIds: [c.target.id] }], '放下全部手牌进行纠缠。') : null,
    },
    resolve(c, a) {
      const target = get(c, a)
      const amount = c.player.hand.length
      if (!target?.alive || amount < 2) return
      c.player.sideCards.push(...c.player.hand.splice(0))
      c.api.damage(c.state, target, 1, c.player.id, { entangled: true })
      for (let i = 0; i < amount; i++) {
        if (i % 2 === 0) c.api.draw(c.state, c.player, 1)
        else {
          const card = c.api.takeTop(c.state)
          if (card) c.player.sideCards.push(card)
        }
      }
    },
  })
  register(4, '原谅', {
    kind: 'reactive',
    globalEvents: {
      handLost(c, id) {
        if (c.subject.hand.length || !c.player.sideCards.length) return null
        return c.subject === c.player ? skillEffect(c.player, id, {}, { targetId: c.subject.id }) :
          offer(c.subject, id, [{ targetIds: [c.subject.id] }], '抽取一张纠缠牌。', { ownerId: c.player.id })
      },
    },
    resolve(c, a) {
      const owner = c.api.player(c.state, c.data.ownerId) || c.player
      if (!owner.sideCards.length || c.player.hand.length) return
      if (owner === c.player) c.player.hand.push(...owner.sideCards.splice(0))
      else c.player.hand.push(owner.sideCards.splice(c.api.random(c.state, owner.sideCards.length), 1)[0])
    },
  })
  register(5, '鸡汤', {
    kind: 'active', actions: (c, id) => ready(c, id) ? [{}] : [],
    resolve(c, a) {
      use(c, a.skillId)
      for (const target of others(c)) {
        const verdict = judge(c, '鸡汤', target)
        if (verdict && isRed(verdict)) c.api.heal(c.state, target, 1)
        if (verdict && !isRed(verdict)) c.api.damage(c.state, target, 1)
        trash(c, verdict)
      }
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
      afterDamage: (c, id) => offer(c.player, id, [{}], '摸两张牌，再决定是否交给其他角色。'),
    },
    resolve(c, a) {
      if (c.data?.distribution) {
        if (get(c, a)?.alive) for (const id of a.cardIds) transfer(c, get(c, a), take(c, id))
        return
      }
      c.api.draw(c.state, c.player, 2)
      const options = targets(c).flatMap((target) => c.player.hand.map((card) => ({ ...target, cardIds: [card.id] })))
      c.api.queue(c.state, offer(c.player, a.skillId, options, '可将一张牌交给其他角色。', { distribution: true }))
    },
    note: '当前每次可赠出一张牌，双目标分牌可由房主补充。',
  })
  register(7, '八卦', {
    kind: 'reactive',
    responses: (c, id) => !c.api.equipCards(c.player, 'armor').length &&
      (c.pending.kind === 'dodge' || (c.pending.kind === 'attack' && c.state.turn.playerId !== c.player.id)) &&
      c.pending.failedSkills?.[id] !== true ? [{}] : [],
    resolve(c, a) {
      const card = judge(c, '八卦')
      const success = card && isRed(card)
      trash(c, card)
      if (!success) c.pending.failedSkills = { ...c.pending.failedSkills, [a.skillId]: true }
      return Boolean(success)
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
        const cards = c.state.deck.slice(-(c.api.living(c.state).length >= 4 ? 5 : 3)).reverse()
        return offer(c.player, id, cards.map((card) => ({ cardIds: [card.id] })), '查看牌堆顶，并选一张置顶，其他牌置底。', { cards })
      },
    },
    note: '目前可决定下一张，剩余牌维持所见顺序移至牌堆底。',
    resolve(c, a) {
      const selected = c.api.removeCard(c.state.deck, a.cardIds[0])
      if (!selected) return
      const rest = c.data.cards.filter((card) => card.id !== selected.id).map((card) => c.api.removeCard(c.state.deck, card.id)).filter(Boolean)
      c.state.deck.unshift(...rest.reverse())
      c.state.deck.push(selected)
    },
  })
  register(8, '背书', {
    kind: 'active',
    actions: (c, id) => ready(c, id) ? targets(c, (p) => p.hand.length > 0).flatMap(({ targetIds: [first] }) =>
      others(c).filter((p) => p.id !== first).map((p) => ({ targetIds: [first, p.id] }))) : [],
    resolve(c, a) {
      use(c, a.skillId)
      const [first, second] = a.targetIds.map((id) => c.api.player(c.state, id))
      const card = first.hand[c.api.random(c.state, first.hand.length)]
      if (!card) return
      c.api.log(c.state, 'reveal', `${first.name}为背书展示了${card.name}。`, first.id, { card })
      if (second.hand.some((item) => item.suit === card.suit)) trash(c, c.api.removeZoneCard(c.state, first, 'hand', card.id))
      else c.api.loseHp(c.state, second, 1, c.player.id)
    },
    note: '此版本由判定器选第一张展示牌，自动检查第二名角色手中是否有同花色牌。',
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
    resolve(c) {
      c.state.turn.skipWholeTurn = true
      c.player.markers.shield = (c.player.markers.shield || 0) + 1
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
    actions: (c, id) => ready(c, id) ? pair(c.player.hand, (a, b) => a.suit === b.suit) : [],
    resolve(c, a) {
      use(c, a.skillId)
      const cards = a.cardIds.map((id) => take(c, id))
      for (const card of cards) trash(c, card)
      c.api.virtualCard(c.state, c.player, 'raid', [], { card: cards[0] })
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
    actions: (c, id) => ready(c, id) ? pair(c.player.hand).flatMap((value) => targets(c).map((target) => ({ ...value, ...target }))) : [],
    resolve(c, a) {
      use(c, a.skillId)
      const target = get(c, a)
      for (const id of a.cardIds) transfer(c, target, take(c, id))
      c.api.loseHp(c.state, c.player, 1, c.player.id)
      c.api.loseHp(c.state, target, 1, c.player.id)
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
      cardUsed: (c, id) => c.player.flags.previousCard && (c.card.rank === c.player.flags.previousCard.rank ||
        c.card.suit === c.player.flags.previousCard.suit) ? skillEffect(c.player, id) : null,
    },
    resolve: (c) => c.api.draw(c.state, c.player, 1),
  })
  register(15, '警觉', {
    kind: 'reactive',
    events: {
      setup: (c, id) => skillEffect(c.player, id),
      end: (c, id) => offer(c.player, id, c.player.hand.map((card) => ({ cardIds: [card.id] })), '可替换角色牌旁的警。'),
      beforeTarget(c, id) {
        const guard = c.player.sideCards.find((card) => card.guard)
        return c.source?.id !== c.player.id && c.card?.suit && guard && isRed(guard) === isRed(c.card) ?
          offer(c.player, id, SUITS.map((value) => ({ value })), '声明花色，判定相符时避开此牌。') : null
      },
    },
    hooks: {
      cancelTarget(c, value) {
        if (!c.player.flags.guardCancel) return value
        delete c.player.flags.guardCancel
        return true
      },
    },
    resolve(c, a) {
      if (a.value) {
        const card = judge(c, '警觉')
        c.player.flags.guardCancel = card?.suit === a.value
        trash(c, card)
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
      attackLimit: (c, n) => c.player.flags.number && rankValue(c.card) % c.player.flags.number === 0 ? 100 : n,
      countAttack: (c, value) => c.player.flags.number && rankValue(c.card) % c.player.flags.number === 0 ? false : value,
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
      const target = get(c, a)
      const card = judge(c, '反咬')
      if (!card) return
      if (card.suit === 'heart') c.api.heal(c.state, c.player, 1)
      if (card.suit === 'diamond') { transfer(c, c.player, card); return }
      if (card.suit === 'spade' && target?.alive && target.id !== c.player.id) {
        c.api.damage(c.state, target, 1, c.player.id, { retaliated: true })
      }
      if (card.suit === 'club' && target?.alive) trash(c, c.api.takeOwnedCard(c.state, target))
      trash(c, card)
    },
  })
  register(18, '统筹', {
    kind: 'active',
    actions(c, id) {
      return ready(c, id) ? others(c).flatMap((source) => c.api.inOrder(c.state, source.id)
        .filter((p) => c.api.distance(c.state, source, p) <= c.api.attackRange(c.state, source))
        .map((target) => ({ targetIds: [source.id, target.id] }))) : []
    },
    note: '由被指定的角色选择交出突袭，否则失去随机手牌。',
    resolve(c, a) {
      if (a.value === 'take') {
        transfer(c, c.player, c.api.takeOwnedCard(c.state, get(c, a), ['hand']))
        return
      }
      if (c.data?.sourceId) {
        const source = c.player
        const target = c.api.player(c.state, c.data.targetId)
        const card = take(c, a.cardIds[0])
        if (card && target?.alive) {
          trash(c, card)
          c.api.virtualAttack(c.state, source, target, { card, element: card.element })
        }
        return
      }
      use(c, a.skillId)
      const [source, target] = a.targetIds.map((id) => c.api.player(c.state, id))
      c.api.queue(c.state, offer(source, a.skillId, source.hand.filter((card) => isAttack(card.kind)).map((card) => ({ cardIds: [card.id] })),
        `统筹：对${target.name}使用突袭，或交出一张随机手牌。`, { sourceId: source.id, targetId: target.id,
          onPass: { type: 'skillEffect', playerId: c.player.id, skillId: a.skillId, action: { value: 'take' }, data: { targetId: source.id } } }))
      if (!source.hand.some((card) => isAttack(card.kind))) transfer(c, c.player, c.api.takeOwnedCard(c.state, source, ['hand']))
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
    events: { afterJudgment: (c, id) => c.player.flags.gaveUp ? offer(c.player, id, [{}], '召唤一名榜样，借用其一项已自动化的技能。') : null },
    note: '榜样以角色标记呈现，暂不独立占座和承伤。',
    resolve(c) {
      const { characters } = require('./catalog')
      const present = new Set(c.state.players.map((p) => p.characterId))
      const candidates = Object.values(characters).filter((hero) => !present.has(hero.id) && hero.skills.some((skill) => skill.kind === 'passive'))
      const hero = candidates[c.api.random(c.state, candidates.length)]
      if (!hero) return
      c.player.extraSkills = c.player.extraSkills.filter((id) => id !== c.player.flags.roleModel)
      const skill = hero.skills.find((candidate) => candidate.kind === 'passive')
      c.player.flags.roleModel = skill.id
      c.player.extraSkills.push(skill.id)
      c.api.log(c.state, 'skill', `${c.player.name}召唤了榜样${hero.name}，获得${skill.name}。`, c.player.id)
    },
  })
}
