const { packs, cardDefinitions, buildDeck, makeCard, isAttack, isRed, rankValue } = require('./cards')
const { characters, modes } = require('./catalog')
const { api, requireRule, initialSeed, shuffle } = require('./state')
const { getEvents, modify, modifyGlobal, onConversion, resolveSkill } = require('./skills')
const { getLegalActions, matchLegalAction, contextFor, responseActions, hasDelay } = require('./actions')

const {
  player, living, inOrder, log, queue, discard, takeTop, draw, heal, changeMaxHp,
  removeZoneCard, takeOwnedCard, putEquipment, judge, hasEquipment, handLimit, flip,
} = api

const identityRoles = {
  3: ['lord', 'rebel', 'renegade'],
  4: ['lord', 'rebel', 'rebel', 'renegade'],
  5: ['lord', 'guard', 'rebel', 'rebel', 'renegade'],
  6: ['lord', 'guard', 'rebel', 'rebel', 'rebel', 'renegade'],
  7: ['lord', 'guard', 'guard', 'rebel', 'rebel', 'rebel', 'renegade'],
  8: ['lord', 'guard', 'guard', 'rebel', 'rebel', 'rebel', 'rebel', 'renegade'],
  9: ['lord', 'guard', 'guard', 'rebel', 'rebel', 'rebel', 'rebel', 'renegade', 'renegade'],
  10: ['lord', 'guard', 'guard', 'guard', 'rebel', 'rebel', 'rebel', 'rebel', 'renegade', 'renegade'],
}

function assignRoles(state, mode, participants) {
  if (mode === 'teams') return participants.map((_, index) => index % 2 === 0 ? 'red' : 'blue')
  if (mode !== 'identity') return participants.map(() => 'fighter')
  if (!participants.some((entry) => entry.role)) return shuffle(state, [...identityRoles[participants.length]])
  const roles = participants.map((entry) => entry.role)
  requireRule(roles.every((role) => identityRoles[10].includes(role)) &&
    roles.filter((role) => role === 'lord').length === 1 &&
    roles.some((role) => ['rebel', 'renegade'].includes(role)), '身份分配需要一名主公和至少一名对手。')
  return roles
}

function createGame({ players: participants, mode = 'identity', packs: selectedPacks, seed } = {}) {
  const selectedMode = modes.find((candidate) => candidate.id === mode)
  requireRule(selectedMode, '未找到该对局模式。')
  requireRule(Array.isArray(participants) &&
    participants.length >= selectedMode.minPlayers && participants.length <= selectedMode.maxPlayers &&
    (!selectedMode.playerCounts || selectedMode.playerCounts.includes(participants.length)), '当前人数与对局模式不符。')
  requireRule(participants.every((entry) => entry && typeof entry.id === 'string' && entry.id.length > 0 &&
    typeof entry.name === 'string' && Object.hasOwn(characters, entry.characterId)) &&
    new Set(participants.map((entry) => entry.id)).size === participants.length, '角色或座位配置无效。')

  const requested = selectedPacks ?? packs.filter((pack) => pack.default).map((pack) => pack.id)
  requireRule(Array.isArray(requested) && requested.every((id) => packs.some((pack) => pack.id === id)), '存在未知牌包。')
  const packIds = packs.filter((pack) => pack.required || requested.includes(pack.id)).map((pack) => pack.id)
  const state = {
    version: 1, mode, packs: packIds, players: [], deck: [], discard: [], effects: [], pending: null,
    turn: { playerId: null, phase: 'setup', number: 0, round: 0, attacks: 0, discardCount: 0, plays: 0 },
    result: null, log: [], lastLogId: 0, createdCardCount: 0,
    seed: initialSeed(seed), startedAt: new Date().toISOString(), finishedAt: null,
  }
  const roles = assignRoles(state, mode, participants)
  state.deck = shuffle(state, buildDeck(packIds))
  state.players = participants.map((participant, index) => {
    const { id, name, characterId, isBot = false } = participant
    const difficulty = ['easy', 'normal', 'hard', 'expert'].includes(participant.difficulty) ? participant.difficulty : 'normal'
    const character = characters[characterId]
    const role = roles[index]
    const lordBonus = role === 'lord' && participants.length > 4 ? 1 : 0
    return {
      id, name, characterId, role, team: mode === 'teams' ? role : null, isBot, difficulty,
      hp: character.initialHp + lordBonus, maxHp: character.maxHp + lordBonus, alive: true,
      hand: [], equipment: [], judgment: [], sideCards: [], markers: {}, disabledSlots: [],
      flipped: false, linked: false, extraSkills: [], disabledSkills: [],
      flags: { silencedUntil: -1 }, usedSkills: {},
    }
  })
  const first = state.players.find((entry) => entry.role === 'lord') || state.players[0]
  state.firstPlayerId = first.id
  log(state, 'game', `${selectedMode.name}开始。`)
  for (const entry of state.players) draw(state, entry, 4)
  queue(state, ...state.players.map((entry) => ({ type: 'skillEvent', name: 'setup', playerId: entry.id })),
    { type: 'startTurn', playerId: first.id })
  settle(state)
  return state
}

function event(state, name, entry, details = {}) {
  queue(state, ...getEvents(name, contextFor(state, entry, details)))
}

function discardUnfinishedCards(state) {
  const inZones = new Set([...state.deck, ...state.discard, ...state.players.flatMap((entry) =>
    [...entry.hand, ...entry.equipment, ...entry.judgment, ...entry.sideCards])].map((card) => card.id))
  const putInDiscard = (card) => {
    if (!card?.id || inZones.has(card.id)) return
    inZones.add(card.id)
    discard(state, card, { discarded: false, notify: false })
  }
  const settleCards = (effect) => {
    if (!effect) return
    const byUse = ['cardPlay', 'finishCard', 'recast'].includes(effect.type) && !effect.virtual && !effect.retainCard
    if (byUse || effect.physicalCard && !effect.retainCard || effect.delayed) putInDiscard(effect.card)
    if (effect.type === 'judgeCard' || effect.type === 'finishJudgment') putInDiscard(effect.verdict)
    if (effect.type === 'draft') effect.cards.forEach(putInDiscard)
    settleCards(effect.draft)
    settleCards(effect.continuation)
    settleCards(effect.pending?.effect)
  }
  state.effects.forEach(settleCards)
  settleCards(state.pending?.effect)
}

function win(state, side, winners, reason) {
  if (state.resultAfterDeath) {
    state.resultAfterDeath.result ??= { side, winnerIds: winners.map((entry) => entry.id), reason }
    return
  }
  discardUnfinishedCards(state)
  state.result = { side, winnerIds: winners.map((entry) => entry.id), reason }
  state.finishedAt = new Date().toISOString()
  state.turn.phase = 'finished'
  state.pending = null
  state.effects = []
  log(state, 'victory', reason)
}

function checkResult(state) {
  const survivors = living(state).filter((entry) => !entry.flags.ghost)
  if (!survivors.length) {
    win(state, 'draw', [], '场上没有存活角色，本局平局。')
    return
  }
  if (state.mode === 'identity') {
    const lord = state.players.find((entry) => entry.role === 'lord')
    if (!lord.alive || lord.flags.ghost) {
      const alone = survivors.length === 1 && survivors[0].role === 'renegade'
      win(state, alone ? 'renegade' : 'rebel', alone ? survivors : state.players.filter((entry) => entry.role === 'rebel'),
        alone ? '内奸成为唯一存活者。' : '主公阵亡，反贼方获胜。')
    } else if (!survivors.some((entry) => entry.role === 'rebel' || entry.role === 'renegade')) {
      win(state, 'lord', state.players.filter((entry) => entry.role === 'lord' || entry.role === 'guard'), '主公与忠臣方获胜。')
    }
    return
  }
  if (state.mode === 'teams') {
    const side = survivors[0].team
    if (survivors.every((entry) => entry.team === side)) {
      win(state, side, state.players.filter((entry) => entry.team === side), `${side === 'red' ? '红' : '蓝'}队获胜。`)
    }
    return
  }
  if (survivors.length === 1) win(state, 'fighter', survivors, `${survivors[0].name}获胜。`)
}

function startTurn(state, entry) {
  const next = entry?.alive ? entry : inOrder(state, entry?.id)[0]
  if (!next) return
  const round = state.turn.number === 0 ? 1 : state.turn.round +
    Number(state.players.indexOf(next) <= state.players.indexOf(player(state, state.turn.playerId)))
  state.turn = {
    playerId: next.id, phase: 'start', number: state.turn.number + 1, round,
    attacks: 0, discardCount: 0, plays: 0, skipPlay: false, skipDraw: false,
  }
  next.flags.extraAttacks = 0
  next.flags.focus = 0
  next.flags.focusUsed = false
  next.flags.previousCard = null
  for (const entry of state.players) {
    if (entry.flags.silencedUntil < state.turn.number) delete entry.markers.silenced
  }
  log(state, 'turn', `轮到 ${next.name}。`, next.id)
  if (next.flipped) {
    queue(state, { type: 'nextTurn' })
    flip(state, next)
    log(state, 'turn', `${next.name}跳过了此回合。`, next.id)
    return
  }
  queue(state, { type: 'afterPrepare' })
  event(state, 'prepare', next)
}

function judgeTurn(state, entry) {
  if (state.turn.skipWholeTurn) {
    queue(state, { type: 'nextTurn' })
    return
  }
  state.turn.phase = 'judge'
  const last = entry.judgment.at(-1)
  const card = last && removeZoneCard(state, entry, 'judgment', last.id)
  if (card) {
    queue(state, {
      type: 'trick', kind: card.effectiveKind || card.kind, card, sourceId: card.originId,
      targetId: entry.id, delayed: true,
    }, { type: 'judgeTurn' })
  } else {
    queue(state, { type: 'drawTurn' })
    event(state, 'afterJudgment', entry)
  }
}

function drawTurn(state, entry) {
  state.turn.phase = 'draw'
  queue(state, { type: 'applyDraw' })
  if (!state.turn.skipDraw) event(state, 'beforeDraw', entry)
}

function applyDraw(state, entry) {
  const context = contextFor(state, entry)
  queue(state, { type: 'skillEvent', name: 'afterDraw', playerId: entry.id }, { type: 'beginPlay' })
  if (!state.turn.skipDraw) {
    const workload = entry.markers.homework || 0
    let amount = modify('drawCount', context, Math.max(0, 2 - workload))
    amount = modifyGlobal('drawCount', context, amount)
    if (workload) delete entry.markers.homework
    draw(state, entry, Math.max(0, amount))
  }
}

function beginPlay(state, entry) {
  if (state.turn.skipPlay) {
    queue(state, { type: 'beginDiscard' })
    return
  }
  const previousPlayPhase = state.turn.playPhaseNumber ?? (state.turn.phase === 'end' ? 1 : 0)
  state.turn.phase = 'play'
  state.turn.playPhaseNumber = previousPlayPhase + 1
  event(state, 'playStart', entry)
}

function beginDiscard(state, entry) {
  const usedPlayPhase = state.turn.phase === 'play'
  state.turn.phase = 'discard'
  queue(state, { type: 'applyDiscard' })
  event(state, 'beforeDiscard', entry)
  if (usedPlayPhase) event(state, 'playEnd', entry)
}

function applyDiscard(state, entry) {
  state.turn.discardCount = Math.max(0, entry.hand.length - handLimit(state, entry))
  if (state.turn.discardCount === 0 || state.turn.skipDiscard) queue(state, { type: 'endTurn' })
}

function endTurn(state, entry) {
  state.turn.phase = 'end'
  state.turn.discardCount = 0
  queue(state, { type: 'nextTurn' })
  event(state, 'end', entry)
}

function play(state, actor, action) {
  const zone = api.findZoneCard(actor, action.cardId)
  const targets = action.targetIds || []
  const useId = state.lastCardUseId = (state.lastCardUseId || 0) + 1
  const effect = { type: 'cardPlay', targets, sourceId: actor.id, converted: action.skillId || null, useId }
  // Moving the card out of hand can queue reactions that resolve before its effect.
  queue(state, effect)
  const card = removeZoneCard(state, actor, zone, action.cardId)
  const kind = action.as || card.kind
  if (kind === 'link' && !targets.length) {
    Object.assign(effect, { type: 'recast', card })
    log(state, 'recast', `${actor.name}重铸了${card.name}。`, actor.id, { card, kind })
    return
  }
  const definition = cardDefinitions[kind]
  const context = contextFor(state, actor, { card, kind })
  const damageBonus = isAttack(kind) ? actor.flags.focus : 0
  if (isAttack(kind)) {
    if (modify('countAttack', context, true)) state.turn.attacks++
    actor.flags.focus = 0
  }
  state.turn.plays++
  log(state, 'play', `${actor.name}使用了${definition.name}。`, actor.id,
    { card, kind, targetIds: targets, skillId: action.skillId })
  Object.assign(effect, { card, kind, damageBonus: damageBonus + Number(Boolean(card.aidFrom)) })
  if (action.as) onConversion(context, action, card)
  event(state, 'cardUsed', actor, { card, kind, targets, action, effect })
  actor.flags.previousCard = { suit: card.suit, rank: card.rank, kind }
}

function cardPlay(state, effect) {
  const { card, kind, targets, sourceId } = effect
  const ownsCard = !effect.virtual || effect.physicalCard
  const source = player(state, sourceId)
  if (!source?.alive) {
    if (ownsCard) discard(state, card, { discarded: false })
    return
  }
  if (isAttack(kind) && !effect.interruptChecked) {
    checkUseInterrupt(state, source, effect)
    return
  }
  if (effect.canceled) {
    if (ownsCard) discard(state, card, { discarded: false })
    return
  }
  // Older saves can have a reforge waiting in the ordinary card-use queue.
  if (kind === 'link' && !targets.length) {
    if (!effect.virtual) queue(state, { ...effect, type: 'recast' })
    else if (ownsCard) discard(state, card, { discarded: false })
    return
  }
  const definition = cardDefinitions[kind]
  if (definition.type === 'equipment') {
    if (ownsCard) {
      queue(state, { ...effect, type: 'finishCard', retainCard: true })
      putEquipment(state, source, card)
    }
    return
  }
  if (definition.type === 'delayed') {
    if (!ownsCard) return
    const target = player(state, targets[0] || sourceId)
    if (!target?.alive || hasDelay(target, kind)) {
      discard(state, card, { discarded: false })
    } else {
      target.judgment.push({ ...card, effectiveKind: kind, originId: sourceId })
      queue(state, { ...effect, type: 'finishCard', retainCard: true })
    }
    return
  }
  queue(state, { ...effect, type: 'finishCard', retainCard: !ownsCard })
  if (definition.type === 'basic') {
    if (kind === 'heal') {
      const gained = heal(state, source, 1, source.id)
      if (gained && hasEquipment(source, 'firstAidKit')) draw(state, source, 1)
    } else if (kind === 'focus') {
      source.flags.focusUsed = true
      source.flags.focus = 1
    } else {
      queue(state, ...targets.map((targetId) => ({ ...effect, targetId, type: 'attack' })))
    }
    return
  }
  let targetIds = targets.length ? targets : [sourceId]
  if (definition.target === 'all' || definition.target === 'allOthers') {
    targetIds = inOrder(state, sourceId, definition.target === 'all').map((entry) => entry.id)
    targetIds = modifyGlobal('massTargets', contextFor(state, source, { card, kind }), targetIds)
  }
  if (kind === 'supplyDraft') {
    const available = targetIds.map(() => takeTop(state)).filter(Boolean)
    log(state, 'reveal', `${source.name}翻开了 ${available.length} 张失物。`, sourceId, { cards: available })
    queue(state, { type: 'draft', cards: available, targets: targetIds, sourceId, card })
    return
  }
  queue(state, ...targetIds.map((targetId) => ({ ...effect, targetId, type: 'trick' })))
}

function mitigatesArmor(state, effect) {
  const source = player(state, effect.sourceId)
  const target = player(state, effect.targetId)
  return isAttack(effect.kind) && source &&
    (hasEquipment(source, 'longbow') || modify('ignoreArmor', contextFor(state, source, { target, card: effect.card, kind: effect.kind }), false))
}

function checkUseInterrupt(state, source, effect) {
  const next = { ...effect, interruptChecked: true, interruptId: state.lastInterruptId = (state.lastInterruptId || 0) + 1 }
  queue(state, next)
  event(state, 'interruptCard', source, next)
}

function attack(state, effect) {
  const target = player(state, effect.targetId)
  const source = player(state, effect.sourceId)
  if (!target?.alive) return
  if (!effect.interruptChecked && source?.alive) {
    checkUseInterrupt(state, source, effect)
    return
  }
  if (effect.canceled) return
  if (!effect.targetChecked) {
    queue(state, { ...effect, targetChecked: true })
    event(state, 'beforeTarget', target, { source, target, card: effect.card, kind: effect.kind, effect })
    return
  }
  const targetContext = contextFor(state, target, { source, target, card: effect.card, kind: effect.kind, effect })
  if (modifyGlobal('cancelTarget', targetContext, modify('cancelTarget', targetContext, false))) return
  const ignoreArmor = effect.ignoreArmor || mitigatesArmor(state, effect)
  if (!ignoreArmor && effect.kind === 'attack' && hasEquipment(target, 'vest')) {
    log(state, 'equipment', `${target.name}的隔热服挡住了突袭。`, target.id)
    return
  }
  const context = contextFor(state, source, { target, card: effect.card, kind: effect.kind, effect })
  const damage = {
    ...effect, type: 'damage', amount: 1 + effect.damageBonus, ignoreArmor,
    element: cardDefinitions[effect.kind].element || null,
  }
  if (modify('forceHit', context, false)) {
    queue(state, damage)
  } else {
    demand(state, 'dodge', target.id, damage, modify('dodgesRequired', context, 1))
  }
}

function demand(state, kind, actorId, effect, required = 1, extras = {}) {
  const target = player(state, effect.targetId)
  const prompts = {
    dodge: required > 1 ? `打出 ${required} 张闪身，或放弃。` : '打出闪身，或放弃。',
    attack: required > 1 ? `打出 ${required} 张突袭，或放弃。` : '打出突袭，或放弃。',
    counter: '打出反制，或放弃。',
    rescue: `救援濒死的 ${target?.name || '角色'}。`,
  }
  state.pending = {
    kind, playerId: actorId, sourceId: effect.sourceId, targetId: effect.targetId,
    required, prompt: prompts[kind], effect, ...extras,
  }
}

function tryCounter(state, effect, order, canceled = false) {
  const next = order.findIndex((id) => {
    const entry = player(state, id)
    if (!entry?.alive) return false
    const hypothetical = { kind: 'counter', playerId: id, targetId: effect.targetId, effect }
    return responseActions(state, entry, hypothetical).some((action) => action.type !== 'pass')
  })
  if (next >= 0) {
    demand(state, 'counter', order[next], effect, 1, { remaining: order.slice(next + 1), canceled })
  } else if (!canceled) {
    queue(state, { ...effect, type: 'resolveTrick' })
  } else {
    log(state, 'counter', `${cardDefinitions[effect.kind].name}对该角色的效果被反制。`, effect.sourceId)
    if (effect.delayed) settleDelayed(state, effect, false)
    if (effect.draft) queue(state, effect.draft)
  }
}

function trick(state, effect) {
  const target = player(state, effect.targetId)
  if (!target?.alive) {
    if (effect.delayed) discard(state, effect.card, { discarded: false })
    if (effect.draft) queue(state, effect.draft)
    return
  }
  const source = player(state, effect.sourceId)
  if (!effect.delayed && !effect.targetChecked) {
    queue(state, { ...effect, targetChecked: true })
    event(state, 'beforeTarget', target, { source, target, card: effect.card, kind: effect.kind, effect })
    return
  }
  const targetContext = contextFor(state, target, { source, target, card: effect.card, kind: effect.kind, effect })
  if (!effect.delayed && modifyGlobal('cancelTarget', targetContext, modify('cancelTarget', targetContext, false))) {
    if (effect.draft) queue(state, effect.draft)
    return
  }
  tryCounter(state, effect, inOrder(state, target.id, true).map((entry) => entry.id))
}

function choose(state, actorId, effect, options, prompt, optional) {
  state.pending = {
    playerId: actorId, sourceId: effect.sourceId, targetId: effect.targetId, kind: 'choice', required: 1,
    effect, options, prompt, optional,
  }
}

function draft(state, effect) {
  const [targetId, ...rest] = effect.targets
  if (!targetId || !effect.cards.length) {
    for (const card of effect.cards) discard(state, card)
    return
  }
  queue(state, {
    type: 'trick', kind: 'supplyDraft', targetId, sourceId: effect.sourceId, card: effect.card,
    draft: { ...effect, targets: rest },
  })
}

function resolveTrick(state, effect) {
  const { card, targetId, sourceId, kind } = effect
  const target = player(state, targetId)
  const source = player(state, sourceId)
  if (!target?.alive) {
    if (effect.delayed) discard(state, card, { discarded: false })
    if (effect.draft) queue(state, effect.draft)
    return
  }
  if (effect.delayed) {
    settleDelayed(state, effect, true)
    return
  }
  switch (kind) {
    case 'drawTwo': draw(state, target, 2); break
    case 'duel': {
      if (!source?.alive) return
      const context = contextFor(state, source, { target, card, kind })
      demand(state, 'attack', targetId, { ...effect, type: 'damage', amount: 1 + (effect.damageBonus || 0), duel: true },
        modify('duelRequired', context, 1))
      break
    }
    case 'strip':
    case 'steal': {
      const hand = target.hand.length > 0 ? [{ type: 'respond', value: 'hand' }] : []
      const visible = [...target.equipment, ...target.judgment].map((item) => ({ type: 'respond', cardId: item.id }))
      if (source?.alive && hand.length + visible.length > 0) {
        choose(state, sourceId, { ...effect, selection: 'takeCard' }, [...hand, ...visible], '选择手牌区或公开区域的一张牌。', false)
      }
      break
    }
    case 'raid':
    case 'volley':
      if (!hasEquipment(target, 'vest')) {
        demand(state, kind === 'raid' ? 'attack' : 'dodge', targetId, { ...effect, type: 'damage', amount: 1 + (effect.damageBonus || 0) })
      }
      break
    case 'groupHeal': heal(state, target, 1, sourceId); break
    case 'link':
      target.linked = !target.linked
      log(state, 'status', `${target.name}${target.linked ? '进入横置状态' : '解除横置状态'}。`, sourceId, { targetId })
      break
    case 'fireProbe': {
      if (source?.alive && target.hand.length > 0) {
        choose(state, targetId, { ...effect, selection: 'fireReveal' },
          target.hand.map((item) => ({ type: 'respond', cardId: item.id })), '选择一张要展示的手牌。', false)
      }
      break
    }
    case 'supplyDraft':
      choose(state, targetId, { ...effect, selection: 'draft' },
        effect.draft.cards.map((item) => ({ type: 'respond', cardId: item.id })), '挑一张公开的失物。', false)
      break
    case 'lab':
      draw(state, source, 1)
      draw(state, target, 1)
      target.markers.shield = (target.markers.shield || 0) + 1
      break
    case 'tutoring': target.markers.homework = (target.markers.homework || 0) + 1; break
    case 'challenge': {
      if (!source?.hand.length || !target.hand.length) break
      const highest = (entry) => entry.hand.reduce((best, item) => rankValue(best) >= rankValue(item) ? best : item)
      const first = highest(source)
      const second = highest(target)
      log(state, 'reveal', `${source.name} 与 ${target.name} 展示了各自点数最高的手牌。`, sourceId, { cards: [first, second] })
      if (rankValue(first) !== rankValue(second)) draw(state, rankValue(first) > rankValue(second) ? source : target, 2)
      break
    }
    case 'swap': {
      if (!source?.hand.length || !target.hand.length) break
      const first = takeOwnedCard(state, source, ['hand'])
      const second = takeOwnedCard(state, target, ['hand'])
      if (first && second) {
        api.gainHandCards(state, source, second)
        api.gainHandCards(state, target, first)
      }
      break
    }
    default: break
  }
}

function settleDelayed(state, effect, doJudge) {
  const target = player(state, effect.targetId)
  if (doJudge) {
    api.beginJudgment(state, target, cardDefinitions[effect.kind].name, { ...effect, type: 'finishDelayed' })
    return
  }
  completeDelayed(state, effect, null)
}

function completeDelayed(state, effect, verdict) {
  const target = player(state, effect.targetId)
  const { kind, card, sourceId } = effect
  if (!target?.alive) {
    discard(state, card, { discarded: false })
    return
  }
  if (kind === 'skipPlay' && verdict && verdict.suit !== 'heart') state.turn.skipPlay = true
  if (kind === 'skipDraw' && verdict && verdict.suit !== 'club') state.turn.skipDraw = true
  if (verdict) event(state, 'delayedResolved', target, { card, kind, verdict, effective: kind === 'skipPlay' ? verdict.suit !== 'heart' : kind === 'skipDraw' ? verdict.suit !== 'club' : true })
  if (kind === 'lightning') {
    const context = contextFor(state, player(state, sourceId), { target, verdict })
    const hit = verdict && modify('lightningHit', context, verdict.suit === 'spade' && rankValue(verdict) >= 2 && rankValue(verdict) <= 9)
    if (hit) {
      api.damage(state, target, 3, null, { card, element: 'thunder', kind: 'lightning' })
    } else {
      const next = inOrder(state, target.id).find((entry) => !hasDelay(entry, 'lightning'))
      if (next) {
        next.judgment.push(card)
        return
      }
    }
  }
  discard(state, card, { discarded: false })
}

function settleChoice(state, actor, pending, action) {
  const { effect } = pending
  const target = player(state, effect.targetId)
  const source = player(state, effect.sourceId)
  if (effect.selection === 'takeCard' && target?.alive) {
    const zone = action.value === 'hand' ? 'hand' : api.findZoneCard(target, action.cardId)
    const card = zone === 'hand' ? takeOwnedCard(state, target, ['hand']) :
      zone ? removeZoneCard(state, target, zone, action.cardId) : undefined
    if (card && effect.kind === 'steal') {
      delete card.effectiveKind
      delete card.originId
      api.gainHandCards(state, actor, card)
      log(state, 'move', `${actor.name}从${target.name}处获得一张牌。`, actor.id)
    } else if (card) {
      discard(state, card)
      log(state, 'discard', `${target.name}的${card.name}被弃置。`, actor.id, { card, targetId: target.id })
    }
  }
  if (effect.selection === 'fireReveal') {
    const card = actor.hand.find((item) => item.id === action.cardId)
    if (!card || !source?.alive) return
    log(state, 'reveal', `${actor.name}展示了${card.name}。`, actor.id, { card })
    const matching = source.hand.filter((item) => item.suit === card.suit)
    if (matching.length > 0) {
      choose(state, source.id, { ...effect, selection: 'fireDiscard' },
        matching.map((item) => ({ type: 'respond', cardId: item.id })), '弃置同花色手牌，或放弃造成火焰伤害。', true)
    }
  }
  if (effect.selection === 'fireDiscard' && action.type !== 'pass') {
    queue(state, { ...effect, type: 'damage', amount: 1 + (effect.damageBonus || 0), element: 'fire' })
    discard(state, removeZoneCard(state, actor, 'hand', action.cardId))
  }
  if (effect.selection === 'draft') {
    queue(state, effect.draft)
    const card = api.removeCard(effect.draft.cards, action.cardId)
    if (card) {
      api.gainHandCards(state, actor, card)
      log(state, 'pick', `${actor.name}挑选了${card.name}。`, actor.id, { card })
    }
  }
  if (effect.selection === 'axe' && action.type !== 'pass') {
    queue(state, { ...effect, type: 'damage' })
    for (const id of action.cardIds) discard(state, removeZoneCard(state, actor, api.findZoneCard(actor, id), id))
  }
}

function pendingRescue(state, pending, actor, kind) {
  const target = player(state, pending.targetId)
  if (kind) {
    const gained = heal(state, target, 1, actor.id, 'rescue')
    if (gained && hasEquipment(actor, 'firstAidKit') && kind === 'heal') draw(state, actor, 1)
  }
  if (target.hp > 0) {
    log(state, 'rescue', `${target.name}脱离了濒死。`, target.id)
    return
  }
  const next = kind && responseActions(state, actor, pending).some((action) => action.type !== 'pass') ? actor.id : pending.remaining[0]
  if (next) {
    demand(state, 'rescue', next, pending.effect, 1, {
      remaining: next === actor.id ? pending.remaining : pending.remaining.slice(1),
    })
  } else {
    queue(state, { ...pending.effect, type: 'wouldDie' })
  }
}

function dodgeWorked(state, effect) {
  const source = player(state, effect.sourceId)
  if (!source?.alive || !isAttack(effect.kind) || !hasEquipment(source, 'warAxe')) return
  const cards = [...source.hand, ...source.equipment.filter((card) => card.kind !== 'warAxe')]
  const options = cards.flatMap((first, index) => cards.slice(index + 1)
    .map((second) => ({ type: 'respond', cardIds: [first.id, second.id] })))
  if (options.length) {
    choose(state, source.id, { ...effect, selection: 'axe' }, options, '破障锤：弃两张牌令突袭命中，或放弃。', true)
  }
}

function respond(state, actor, action) {
  const pending = state.pending
  const { effect } = pending
  state.pending = null
  if (pending.kind === 'choice') {
    settleChoice(state, actor, pending, action)
    return
  }
  if (pending.kind === 'skill') {
    if (action.type === 'skill') resolveSkill(contextFor(state, actor, { pending, data: pending.data }), action)
    else queue(state, pending.data.onPass)
    return
  }
  let kind
  let card
  if (action.type === 'skill') {
    const continuation = { type: 'assistedResponse', pending }
    queue(state, continuation)
    const resolved = resolveSkill(contextFor(state, actor, { pending }), action)
    if (!resolved || resolved === 'handled') {
      const index = state.effects.indexOf(continuation)
      if (index >= 0) state.effects.splice(index, 1)
      if (!resolved) state.pending = pending
      return
    }
    kind = typeof resolved === 'string' ? resolved : pending.kind === 'rescue' ? 'heal' : pending.kind
    const agent = actor.sideCards.find((item) => item.campusAgent && action.cardIds?.includes(item.id))
    card = agent ? { ...agent } : { kind, suit: null, rank: null }
    Object.assign(continuation, { kind, card })
    event(state, 'cardResponded', actor, { pending, card, kind, action, virtual: true })
    return
  } else if (action.type !== 'pass') {
    if (action.equipment === 'shield') {
      api.beginJudgment(state, actor, '折射盾', { type: 'finishShield', pending: { ...pending, usedArmor: true } })
      return
    } else {
      const continuation = { type: 'assistedResponse', pending, physicalCard: true }
      queue(state, continuation)
      card = removeZoneCard(state, actor, api.findZoneCard(actor, action.cardId), action.cardId)
      kind = action.as || card.kind
      Object.assign(continuation, { kind, card })
      log(state, 'respond', `${actor.name}打出了${cardDefinitions[kind].name}。`, actor.id, { card, kind, skillId: action.skillId })
      const context = contextFor(state, actor, { pending, card, kind })
      if (action.as) onConversion(context, action, card)
      event(state, 'cardResponded', actor, { pending, card, kind, action })
      return
    }
  }
  checkResponseInterrupt(state, actor, pending, kind, card)
}

function checkResponseInterrupt(state, actor, pending, kind, card, physicalCard = false) {
  if (kind === 'dodge' || isAttack(kind)) {
    const next = {
      type: 'finishResponse', pending, kind, card, physicalCard,
      interruptId: state.lastInterruptId = (state.lastInterruptId || 0) + 1,
    }
    queue(state, next)
    event(state, 'interruptCard', actor, next)
    return
  }
  finishResponse(state, actor, pending, kind, physicalCard ? card : null)
}

function finishResponse(state, actor, pending, kind, physicalCard = null) {
  if (physicalCard) discard(state, physicalCard, { discarded: false })
  const { effect } = pending
  if (pending.kind === 'counter') {
    const order = kind ? inOrder(state, actor.id, true).map((entry) => entry.id) : pending.remaining
    tryCounter(state, effect, order, kind ? !pending.canceled : pending.canceled)
    return
  }
  if (pending.kind === 'rescue') {
    pendingRescue(state, pending, actor, kind)
    return
  }
  if (!kind) {
    queue(state, effect)
    return
  }
  if (pending.required > 1) {
    demand(state, pending.kind, actor.id, effect, pending.required - 1)
    return
  }
  if (pending.kind === 'dodge') {
    dodgeWorked(state, effect)
  } else if (effect.duel) {
    const other = player(state, effect.sourceId)
    if (!other?.alive) return
    const context = contextFor(state, actor, { target: other, card: effect.card, kind: effect.kind })
    demand(state, 'attack', other.id, { ...effect, sourceId: actor.id, targetId: other.id }, modify('duelRequired', context, 1))
  }
}

function damageDetails(state, effect, target) {
  return { source: player(state, effect.sourceId), target, amount: effect.amount, element: effect.element, kind: effect.kind, card: effect.card, effect }
}

function previewDamage(state, effect) {
  let target = player(state, effect.targetId)
  if (!target?.alive) return
  const next = { ...effect, type: 'damageReaction', damageId: state.lastDamageId = (state.lastDamageId || 0) + 1 }
  if (next.damageSourceId && next.damageSourceTargetId === next.targetId) next.sourceId = next.damageSourceId
  if (!next.healthLoss) {
    const targetId = modifyGlobal('redirectDamage', contextFor(state, target, damageDetails(state, next, target)), target.id)
    const redirect = player(state, targetId)
    if (redirect?.alive && redirect.id !== target.id) {
      log(state, 'skill', `${target.name}的伤害转移给${redirect.name}。`, redirect.id)
      next.targetId = redirect.id
      target = redirect
    }
  }
  if (target.flags.ghost) return
  const details = damageDetails(state, next, target)
  if (modify('healthLoss', contextFor(state, target, details), false) || modify('healthLoss', contextFor(state, details.source, details), false)) {
    next.healthLoss = true
  }
  queue(state, next)
  if (!next.healthLoss) event(state, 'beforeDamageAttribution', target, details)
}

function reactToDamage(state, effect) {
  const target = player(state, effect.targetId)
  if (!target?.alive || target.flags.ghost) return
  const next = { ...effect, type: 'dealDamage' }
  queue(state, next)
  if (!next.healthLoss) event(state, 'beforeDamage', target, damageDetails(state, next, target))
}

function dealDamage(state, effect) {
  const target = player(state, effect.targetId)
  if (!target?.alive) return
  const details = damageDetails(state, effect, target)
  const { source, element } = details
  let { amount } = effect
  if (!effect.healthLoss) {
    amount = modify('damageDealt', contextFor(state, source, { ...details, amount }), amount)
    amount = modifyGlobal('damage', contextFor(state, target, { ...details, amount }), amount)
    amount = modify('damageReceived', contextFor(state, target, { ...details, amount }), amount)
    if (amount > 0 && !effect.ignoreArmor && element === 'fire' && hasEquipment(target, 'vest')) amount++
    if (!effect.ignoreArmor && hasEquipment(target, 'barrier')) amount = Math.min(1, amount)
    if (target.markers.shield && amount > 0) {
      amount--
      target.markers.shield--
      if (target.markers.shield === 0) delete target.markers.shield
    }
  }
  if (amount <= 0) {
    log(state, 'damage', `${target.name}免除了此次伤害。`, effect.sourceId, { targetId: target.id, amount: 0 })
    return
  }
  target.hp -= amount
  log(state, effect.healthLoss ? 'healthLoss' : 'damage', `${target.name}${effect.healthLoss ? '失去' : '受到'} ${amount} 点${element === 'fire' ? '火焰' : element === 'thunder' ? '雷电' : ''}${effect.healthLoss ? '体力' : '伤害'}。`,
    effect.sourceId, { targetId: target.id, amount, element })
  if (!effect.healthLoss) {
    if (element && target.linked) {
      target.linked = false
      if (!effect.chain) {
        const chained = inOrder(state, target.id).filter((entry) => entry.linked)
        queue(state, ...chained.map((entry) => ({ ...effect, type: 'damage', targetId: entry.id, amount, chain: true, ignoreArmor: false })))
      }
    }
    if (!effect.bond) {
      const partner = player(state, target.flags.bond)
      if (partner?.alive && target.flags.silencedUntil < state.turn.number) {
        queue(state, { ...effect, type: 'damage', targetId: partner.id, amount, bond: true, chain: true })
      }
    }
    if (source) event(state, 'afterDealtDamage', source, { ...details, amount })
    event(state, 'afterDamage', target, { ...details, amount })
  }
  event(state, 'hpLost', target, { ...details, amount })
  if (target.hp <= 0) {
    queue(state, { ...effect, type: 'beginRescue' })
    log(state, 'dying', `${target.name}进入濒死。`, target.id, { targetId: target.id })
    event(state, 'dying', target, { ...details, amount })
  }
  if (!effect.healthLoss) event(state, 'damageApplied', target, { ...details, amount })
}

function beginRescue(state, effect) {
  const target = player(state, effect.targetId)
  if (!target?.alive || target.hp > 0) return
  const order = inOrder(state, state.turn.playerId || target.id, true).map((entry) => entry.id)
  demand(state, 'rescue', order[0], effect, 1, { remaining: order.slice(1) })
}

function markDead(state, effect) {
  const target = player(state, effect.targetId)
  const deferred = state.resultAfterDeath?.playerId === effect.targetId ? state.resultAfterDeath.result : null
  if (deferred) delete state.resultAfterDeath
  if (!target?.alive || target.hp > 0) {
    if (deferred) win(state, deferred.side, deferred.winnerIds.map((id) => player(state, id)), deferred.reason)
    return
  }
  if (!deferred && !state.resultAfterDeath && effect.deathBeforeId &&
      state.effects.some((queued) => queued.type === 'markDead' && queued.targetId === effect.deathBeforeId)) {
    state.resultAfterDeath = { playerId: effect.deathBeforeId }
  }
  if (target.flags.ghost) {
    event(state, 'death', target, damageDetails(state, effect, target))
    if (deferred) win(state, deferred.side, deferred.winnerIds.map((id) => player(state, id)), deferred.reason)
    else checkResult(state)
    if (!state.resultAfterDeath?.result) delete state.resultAfterDeath
    return
  }
  const source = player(state, effect.sourceId)
  target.alive = false
  target.flipped = false
  target.linked = false
  for (const zone of ['hand', 'equipment', 'judgment', 'sideCards']) {
    for (const card of target[zone]) discard(state, card)
    target[zone] = []
  }
  log(state, 'death', `${target.name}阵亡。`, effect.sourceId, { targetId: target.id, role: target.role })
  event(state, 'death', target, damageDetails(state, effect, target))
  if (deferred) {
    win(state, deferred.side, deferred.winnerIds.map((id) => player(state, id)), deferred.reason)
    return
  }
  checkResult(state)
  if (state.result || state.resultAfterDeath?.result) return
  delete state.resultAfterDeath
  if (state.mode === 'identity' && source?.alive && source.id !== target.id) {
    if (source.role === 'lord' && target.role === 'guard') {
      for (const zone of ['hand', 'equipment']) {
        for (const card of source[zone]) discard(state, card)
        source[zone] = []
      }
    } else if (target.role === 'rebel') {
      draw(state, source, 3)
    }
  }
  if (source) event(state, 'kill', source, damageDetails(state, effect, target))
}

function validChoice(state, pending, actor, option) {
  if (option.type !== 'respond') return true
  const selection = pending.effect.selection
  const target = player(state, pending.targetId)
  if (selection === 'fireReveal' || selection === 'fireDiscard') return actor.hand.some((card) => card.id === option.cardId)
  if (selection === 'takeCard') return option.value === 'hand'
    ? target?.hand.length > 0 : ['equipment', 'judgment'].includes(target && api.findZoneCard(target, option.cardId))
  if (selection === 'axe') return option.cardIds.every((id) => api.findZoneCard(actor, id))
  return true
}

function resolveEffect(state, effect) {
  const turnPlayer = player(state, state.turn.playerId)
  const phaseEffects = ['afterPrepare', 'judgeTurn', 'drawTurn', 'applyDraw', 'beginPlay', 'beginDiscard', 'applyDiscard', 'endTurn']
  if (phaseEffects.includes(effect.type) && !turnPlayer?.alive) {
    queue(state, { type: 'nextTurn' })
    return
  }
  switch (effect.type) {
    case 'startTurn': startTurn(state, player(state, effect.playerId)); break
    case 'afterPrepare':
      queue(state, { type: 'judgeTurn' })
      if (!state.turn.skipWholeTurn) event(state, 'afterPrepare', turnPlayer)
      break
    case 'judgeTurn': judgeTurn(state, turnPlayer); break
    case 'drawTurn': drawTurn(state, turnPlayer); break
    case 'applyDraw': applyDraw(state, turnPlayer); break
    case 'beginPlay': beginPlay(state, turnPlayer); break
    case 'beginDiscard': beginDiscard(state, turnPlayer); break
    case 'applyDiscard': applyDiscard(state, turnPlayer); break
    case 'endTurn': endTurn(state, turnPlayer); break
    case 'nextTurn': {
      if (state.turn.extraPlay && turnPlayer?.alive) {
        state.turn.extraPlay = false
        state.turn.attacks = 0
        state.turn.plays = 0
        queue(state, { type: 'beginPlay' })
      } else if (!effect.turnClosed) {
        queue(state, { ...effect, turnClosed: true })
        event(state, 'turnClosed', turnPlayer)
      } else if (!effect.cardsReturned && living(state).some((entry) =>
        entry.sideCards.some((card) => card.returnToHandAtTurnClose === state.turn.number))) {
        queue(state, { ...effect, cardsReturned: true })
        for (const entry of living(state)) {
          const returning = entry.sideCards.filter((card) => card.returnToHandAtTurnClose === state.turn.number)
            .map((card) => removeZoneCard(state, entry, 'sideCards', card.id))
          for (const card of returning) {
            delete card.hidden
            delete card.returnToHandAtTurnClose
          }
          api.gainHandCards(state, entry, ...returning)
        }
      } else if (state.turn.extraTurnId && player(state, state.turn.extraTurnId)?.alive) {
        state.nextNormalTurnId = inOrder(state, state.turn.playerId)[0]?.id
        queue(state, { type: 'startTurn', playerId: state.turn.extraTurnId })
      } else {
        const next = player(state, state.nextNormalTurnId)
        delete state.nextNormalTurnId
        queue(state, { type: 'startTurn', playerId: next?.alive ? next.id : inOrder(state, state.turn.playerId)[0]?.id })
      }
      break
    }
    case 'virtualCardUse': {
      const source = player(state, effect.sourceId)
      const definition = cardDefinitions[effect.kind]
      if (!source?.alive || !definition || !effect.physicalCard && ['equipment', 'delayed'].includes(definition.type)) {
        if (effect.physicalCard) discard(state, effect.card, { discarded: false })
        break
      }
      const playEffect = { ...effect, type: 'cardPlay' }
      queue(state, playEffect)
      log(state, 'play', `${source.name}视为使用了${definition.name}。`, source.id,
        { card: effect.card, kind: effect.kind, targetIds: effect.targets, skillId: effect.converted, virtual: true })
      event(state, 'cardUsed', source, { card: effect.card, kind: effect.kind, targets: effect.targets, effect: playEffect })
      source.flags.previousCard = { suit: effect.card.suit, rank: effect.card.rank, kind: effect.kind }
      break
    }
    case 'cardPlay': cardPlay(state, effect); break
    case 'recast':
      discard(state, effect.card, { discarded: false })
      draw(state, player(state, effect.sourceId), 1)
      break
    case 'finishCard': {
      if (!effect.retainCard) discard(state, effect.card, { discarded: false })
      const source = player(state, effect.sourceId)
      if (source?.alive) event(state, 'afterCard', source, { card: effect.card, kind: effect.kind, targets: effect.targets, effect })
      break
    }
    case 'attack': attack(state, effect); break
    case 'trick': trick(state, effect); break
    case 'resolveTrick': resolveTrick(state, effect); break
    case 'draft': draft(state, effect); break
    case 'judgeCard': {
      const subject = player(state, effect.playerId)
      const judgmentId = state.lastJudgmentId = (state.lastJudgmentId || 0) + 1
      queue(state, { ...effect, type: 'finishJudgment', judgmentId })
      if (effect.verdict && subject?.alive) event(state, 'judgmentRevealed', subject, { card: effect.verdict, judgmentId })
      break
    }
    case 'finishJudgment': {
      const subject = player(state, effect.playerId)
      const { verdict, reason } = effect
      queue(state, { ...effect.continuation, verdict })
      if (verdict) {
        if (subject?.alive) {
          log(state, 'judge', `${subject.name}的判定结果为 ${verdict.name} ${verdict.rank}。`, subject.id, { card: verdict, reason })
          event(state, 'judged', subject, { card: verdict })
        }
        discard(state, verdict, { discarded: false })
      }
      break
    }
    case 'finishDelayed': completeDelayed(state, effect, effect.verdict); break
    case 'finishShield': {
      const actor = player(state, effect.pending.playerId)
      if (actor?.alive && effect.verdict && isRed(effect.verdict)) {
        const card = { kind: 'dodge', suit: null, rank: null }
        queue(state, { type: 'assistedResponse', pending: effect.pending, kind: 'dodge', card })
        event(state, 'cardResponded', actor, { pending: effect.pending, card, kind: 'dodge', virtual: true })
      } else queue(state, { type: 'resumePending', pending: effect.pending })
      break
    }
    case 'assistedResponse': {
      const actor = player(state, effect.pending.playerId)
      if (actor) checkResponseInterrupt(state, actor, effect.pending, effect.kind, effect.card, effect.physicalCard)
      break
    }
    case 'finishResponse': {
      const actor = player(state, effect.pending.playerId)
      if (actor) finishResponse(state, actor, effect.pending, effect.canceled ? null : effect.kind, effect.physicalCard ? effect.card : null)
      break
    }
    case 'damage': previewDamage(state, effect); break
    case 'damageReaction': reactToDamage(state, effect); break
    case 'dealDamage': dealDamage(state, effect); break
    case 'beginRescue': beginRescue(state, effect); break
    case 'wouldDie': {
      const target = player(state, effect.targetId)
      if (target?.alive && target.hp <= 0) {
        queue(state, { ...effect, type: 'markDead' })
        event(state, 'beforeDeath', target, damageDetails(state, effect, target))
      }
      break
    }
    case 'markDead': markDead(state, effect); break
    case 'skillEvent': {
      const { type, name, playerId, ...details } = effect
      event(state, name, player(state, playerId), details)
      break
    }
    case 'skillEffect': {
      const subject = player(state, effect.playerId)
      const data = effect.verdict === undefined ? effect.data : { ...effect.data, verdict: effect.verdict }
      if (subject?.alive) resolveSkill(contextFor(state, subject, { data }), { type: 'skill', skillId: effect.skillId, ...effect.action })
      break
    }
    case 'skillOffer': {
      const subject = player(state, effect.playerId)
      if (subject?.alive) {
        state.pending = {
          kind: 'skill', playerId: subject.id, sourceId: subject.id, targetId: effect.data.targetId || null,
          required: 1, prompt: effect.prompt, options: effect.options, skillId: effect.skillId, data: effect.data,
        }
      }
      break
    }
    case 'resumePending': {
      const previous = effect.pending
      const subject = player(state, previous.playerId)
      const target = player(state, previous.targetId)
      if (previous.kind === 'rescue' && target?.hp > 0) break
      if (previous.kind === 'choice' && subject?.alive) {
        previous.options = previous.options.filter((option) => validChoice(state, previous, subject, option))
      }
      state.pending = previous
      if (!subject?.alive || (previous.kind === 'choice' && !previous.options.length)) {
        if (subject) respond(state, subject, { type: 'pass' })
        else state.pending = null
      }
      break
    }
    default: throw new Error(`未知结算：${effect.type}`)
  }
}

function settle(state) {
  let steps = 0
  while (!state.pending && !state.result && state.effects.length > 0) {
    if (++steps > 1000) throw new Error('一次操作触发了过多结算。')
    resolveEffect(state, state.effects.shift())
  }
  if (!state.pending && !state.result) {
    const current = player(state, state.turn.playerId)
    if (current && !current.alive) {
      queue(state, { type: 'nextTurn' })
      settle(state)
      return
    }
    if (state.turn.phase === 'discard' && current?.alive) {
      state.turn.discardCount = Math.max(0, current.hand.length - handLimit(state, current))
      if (!state.turn.discardCount) {
        queue(state, { type: 'endTurn' })
        settle(state)
      }
    }
  }
}

const movableZones = ['hand', 'equipment', 'judgment', 'sideCards', 'deck', 'discard']
const targetless = ['skip', 'endTurn', 'log']

function forceAction(state, actorId, action, hostId) {
  requireRule(hostId && actorId === hostId, '只有房主可以进行手动裁定。')
  const { operation, targetId, sourceId, otherId, cardId, fromZone, toZone, marker, cardKind, suit, rank } = action
  const host = player(state, actorId)
  const target = player(state, targetId)
  const source = player(state, sourceId)
  const amount = action.amount ?? 1
  const reason = typeof action.reason === 'string' ? action.reason.trim().slice(0, 200) : ''
  const integer = (low, high) => requireRule(Number.isInteger(amount) && amount >= low && amount <= high, '数量超出裁定允许范围。')
  const parkPending = () => {
    if (state.pending) {
      queue(state, { type: 'resumePending', pending: state.pending })
      state.pending = null
    }
  }
  const zoneList = (entry, zone) => ['deck', 'discard'].includes(zone) ? state[zone] : entry?.[zone]
  const other = player(state, otherId)
  const needsTarget = !targetless.includes(operation) && operation !== 'moveCard' && !(operation === 'reveal' && !targetId)
  if (needsTarget) requireRule(target, '请选择有效的裁定对象。')
  const canRestore = ['setHp', 'adjustMaxHp', 'setMarker', 'reveal', 'swapSeats'].includes(operation)
  if (needsTarget && !canRestore) requireRule(target.alive, '该角色已经阵亡。')
  switch (operation) {
    case 'draw':
    case 'damage':
    case 'heal':
      integer(1, 20)
      break
    case 'setHp': integer(0, 20); break
    case 'adjustMaxHp': integer(-20, 20); break
    case 'setMarker':
      integer(0, 100)
      requireRule(typeof marker === 'string' && /^[\p{L}\p{N}_-]{1,32}$/u.test(marker) && !Object.hasOwn(Object.prototype, marker), '标记名需为 1–32 个字母、数字、连字符或下划线。')
      break
    case 'moveCard': {
      requireRule(movableZones.includes(fromZone) && movableZones.includes(toZone), '来源或目标区域无效。')
      const origin = zoneList(source, fromZone)
      const destination = zoneList(target, toZone)
      const card = origin?.find((entry) => entry.id === cardId)
      requireRule(card && destination && origin !== destination, '牌不在来源区域，或没有指定不同的目标区域。')
      requireRule(['deck', 'discard'].includes(toZone) || target.alive, '目标角色已阵亡。')
      requireRule(toZone !== 'equipment' || (card.type === 'equipment' && !target.disabledSlots.includes(card.slot)), '此牌无法放入目标的装备区。')
      requireRule(toZone !== 'judgment' || (card.type === 'delayed' && !hasDelay(target, card.effectiveKind || card.kind)), '此牌无法放入目标的判定区。')
      break
    }
    case 'discard':
    case 'reveal':
      if (target && cardId) requireRule(api.findZoneCard(target, cardId), '该区域内找不到这张牌。')
      else if (target) requireRule(api.ownedCount(target) + target.sideCards.length > 0, '这个角色没有可用的牌。')
      else requireRule(!cardId && (state.deck.length || state.discard.length), '牌堆没有可翻开的牌。')
      break
    case 'print':
      requireRule(Object.hasOwn(cardDefinitions, cardKind) &&
        ['heart', 'spade', 'diamond', 'club'].includes(suit) &&
        Number.isInteger(rankValue({ rank })) && rankValue({ rank }) > 0, '请选择有效的牌名、花色和点数。')
      break
    case 'swapSeats': requireRule(other && target.id !== other.id, '请选择两个不同座位。'); break
    case 'skip': requireRule(state.pending, '当前没有待处理的操作。'); break
    case 'endTurn': requireRule(state.turn.playerId && !state.pending, '请先处理当前应答或选择。'); break
    case 'log': requireRule(reason.length > 0, '请输入裁定说明。'); break
    case 'flip':
    case 'link': break
    default: requireRule(false, '未知手动裁定。')
  }
  const descriptions = {
    draw: '摸牌', damage: '造成伤害', heal: '回复体力', setHp: '设置体力', adjustMaxHp: '调整体力上限',
    discard: '弃置牌', reveal: '展示牌', moveCard: '移动牌', setMarker: '设置标记', flip: '翻面或翻回',
    link: '横置或重置', endTurn: '结束回合', skip: '跳过当前应答', log: '记录说明', swapSeats: '交换座位', print: '创建牌',
  }
  const entry = target?.name ? `（${target.name}）` : ''
  log(state, 'force', `${host?.name || '房主'}手动裁定：${descriptions[operation]}${entry}${reason ? `。 ${reason}` : '。'}`,
    actorId, { operation, targetId, amount, reason })
  switch (operation) {
    case 'draw':
      parkPending()
      draw(state, target, amount)
      break
    case 'damage':
      parkPending()
      api.damage(state, target, amount, source?.id || null)
      break
    case 'heal':
      parkPending()
      heal(state, target, amount, source?.id || host?.id)
      break
    case 'setHp':
      if (amount > 0) {
        target.hp = Math.min(amount, target.maxHp)
        target.alive = true
      } else if (target.alive) {
        target.hp = 1
        parkPending()
        api.loseHp(state, target)
      }
      break
    case 'adjustMaxHp':
      parkPending()
      changeMaxHp(state, target, amount)
      break
    case 'discard':
    case 'reveal': {
      let chosen
      if (target) {
        const zone = cardId ? api.findZoneCard(target, cardId) : null
        chosen = zone ? { zone, card: target[zone].find((item) => item.id === cardId) } :
          api.randomOwnedCard(state, target, ['hand', 'equipment', 'judgment', 'sideCards'])
      }
      if (operation === 'reveal') {
        const card = target ? chosen.card : takeTop(state)
        if (!target) state.deck.push(card)
        log(state, 'reveal', `${target?.name || '牌堆'}的${card.name}已公开。`, actorId, { card })
      } else if (chosen) {
        parkPending()
        discard(state, removeZoneCard(state, target, chosen.zone, chosen.card.id))
      }
      break
    }
    case 'moveCard': {
      parkPending()
      const card = ['deck', 'discard'].includes(fromZone) ? api.removeCard(state[fromZone], cardId) :
        removeZoneCard(state, source, fromZone, cardId)
      if (toZone !== 'judgment') {
        delete card.effectiveKind
        delete card.originId
      }
      if (toZone === 'equipment') putEquipment(state, target, card)
      else if (toZone === 'discard') discard(state, card)
      else if (toZone === 'hand') api.gainHandCards(state, target, card)
      else zoneList(target, toZone).push(card)
      break
    }
    case 'print': {
      const card = makeCard(cardKind, `printed-${++state.createdCardCount}`, suit, rank)
      parkPending()
      api.gainHandCards(state, target, card)
      api.cardLifecycle(state, target, card, 'cardCreated')
      break
    }
    case 'setMarker':
      if (amount) target.markers[marker] = amount
      else delete target.markers[marker]
      break
    case 'flip':
      parkPending()
      flip(state, target)
      break
    case 'link': target.linked = !target.linked; break
    case 'swapSeats': {
      const index = state.players.indexOf(target)
      const otherIndex = state.players.indexOf(other)
      state.players[index] = other
      state.players[otherIndex] = target
      break
    }
    case 'skip': {
      const pending = state.pending
      const subject = player(state, pending.playerId)
      const options = subject?.alive ? getLegalActions(state, subject.id).filter((option) => validChoice(state, pending, subject, option)) : []
      respond(state, subject, options.find((option) => option.type === 'pass') || options[0] || { type: 'pass' })
      break
    }
    case 'endTurn': queue(state, { type: 'beginDiscard' }); break
    default: break
  }
}

function applyAction(state, actorId, action, { hostId } = {}) {
  requireRule(action && typeof action === 'object' && typeof action.type === 'string', '操作格式无效。')
  requireRule(!state.result, '此局已结束。')
  if (action.type === 'force') {
    forceAction(state, actorId, action, hostId)
    if (state.pending?.kind === 'choice') {
      const actor = player(state, state.pending.playerId)
      state.pending.options = state.pending.options.filter((option) => validChoice(state, state.pending, actor, option))
      if (!state.pending.options.length) respond(state, actor, { type: 'pass' })
    }
    settle(state)
    return state
  }
  const actor = player(state, actorId)
  requireRule(actor?.alive, '只有本局存活角色可以操作。')
  const legal = getLegalActions(state, actorId)
  let matched
  if (action.type === 'discard' && legal.some((option) => option.type === 'discard')) {
    const ids = action.cardIds
    const excess = Math.max(0, actor.hand.length - handLimit(state, actor))
    requireRule(Array.isArray(ids) && ids.length === excess && new Set(ids).size === excess &&
      ids.every((id) => actor.hand.some((card) => card.id === id)), `请从你的手牌中选择 ${excess} 张不同的牌弃置。`)
    matched = { type: 'discard', cardIds: ids }
  } else {
    matched = matchLegalAction(action, legal)
    if (matched && state.pending?.kind === 'choice') {
      requireRule(validChoice(state, state.pending, actor, matched), '该选项已不再可用。')
    }
  }
  requireRule(matched, state.pending ? '此操作无法应答当前效果。' : '当前阶段不能执行此操作。')
  if (state.pending) {
    respond(state, actor, matched)
  } else if (matched.type === 'play') {
    play(state, actor, matched)
  } else if (matched.type === 'end') {
    queue(state, { type: 'beginDiscard' })
  } else if (matched.type === 'discard') {
    const cards = matched.cardIds.map((id) => removeZoneCard(state, actor, 'hand', id))
    for (const card of cards) discard(state, card)
    log(state, 'discard', `${actor.name}弃置了 ${cards.length} 张牌。`, actor.id, { cards })
    queue(state, { type: 'endTurn' })
    event(state, 'afterDiscard', actor, { cards })
  } else if (matched.type === 'skill') {
    const uses = state.turn.skillPlays ||= {}
    uses[matched.skillId] = (uses[matched.skillId] || 0) + 1
    resolveSkill(contextFor(state, actor), matched)
  }
  settle(state)
  return state
}

function getPlayerView(state, viewerId, { hostId } = {}) {
  const currentPending = state.pending
  const activeViewer = currentPending?.playerId === viewerId
  const currentActor = currentPending?.kind !== 'counter' || activeViewer ? currentPending?.playerId : null
  let publicCards
  if (currentPending?.effect?.selection === 'draft') publicCards = currentPending.effect.draft.cards
  if (currentPending?.effect?.selection === 'takeCard') {
    const target = player(state, currentPending.targetId)
    publicCards = [...target.equipment, ...target.judgment]
  }
  if (currentPending?.kind === 'skill' && activeViewer) publicCards = currentPending.data.cards
  const pending = currentPending ? {
    kind: currentPending.kind, playerId: currentActor, sourceId: currentPending.sourceId,
    targetId: currentPending.targetId, required: currentPending.required, prompt: currentPending.prompt,
    card: currentPending.effect?.card, cards: publicCards, optional: currentPending.optional,
    selection: currentPending.effect?.selection, skillId: currentPending.skillId,
    revealedCards: activeViewer ? currentPending.data?.privateCards : undefined,
    revealedRole: activeViewer ? currentPending.data?.privateRole : undefined,
  } : null
  const visible = {
    mode: state.mode, packs: state.packs, turn: state.turn, result: state.result, pending,
    deckCount: state.deck.length, discardCount: state.discard.length, lastDiscard: state.discard.at(-1) || null,
    startedAt: state.startedAt, finishedAt: state.finishedAt,
    isHost: Boolean(hostId && hostId === viewerId),
    log: state.log.filter((entry) => !entry.only || entry.only === viewerId)
      .map(({ only, ...entry }) => entry),
    legalActions: getLegalActions(state, viewerId),
    players: state.players.map((entry) => {
      const self = viewerId === entry.id
      const role = self || !entry.alive || entry.flags.ghost || entry.role === 'lord' || state.mode !== 'identity' || state.result ? entry.role : null
      return {
        id: entry.id, name: entry.name, characterId: entry.characterId, hp: entry.hp, maxHp: entry.maxHp,
        role, team: entry.team, alive: entry.alive, isBot: entry.isBot, difficulty: entry.difficulty,
        handCount: entry.hand.length, ...(self ? { hand: entry.hand, handLimit: handLimit(state, entry) } : {}),
        equipment: entry.equipment, judgment: entry.judgment, sideCardCount: entry.sideCards.length,
        sideCards: entry.sideCards.filter((card) => !card.hidden && (self || card.public)),
        flipped: entry.flipped, linked: entry.linked, markers: entry.markers,
        extraSkills: entry.extraSkills, disabledSkills: entry.disabledSkills, disabledSlots: entry.disabledSlots,
      }
    }),
  }
  return JSON.parse(JSON.stringify(visible))
}

module.exports = { createGame, applyAction, getPlayerView, getLegalActions }
