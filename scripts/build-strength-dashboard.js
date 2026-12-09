
const fs = require('node:fs')
const path = require('node:path')
const { createGame, applyAction, getLegalActions, getPlayerView, explainBotAction, getCatalog } = require('../game')
const { makeCard, rulesCardName } = require('../game/cards')
const { profiles } = require('../game/bot-policy')

const catalog = getCatalog()
const ranks = { spade: '♠ 黑桃', heart: '♥ 红桃', diamond: '♦ 方块', club: '♣ 梅花' }
const names = Object.fromEntries(catalog.cards.map(card => [card.kind, card.standardName]))
const root = path.join(__dirname, '..')
const dataPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'reports/strength-study.json')
const result = JSON.parse(fs.readFileSync(dataPath, 'utf8'))

function setup(ids, mode = 'free') {
  return createGame({ mode, seed: 'dashboard-fixtures', players: ids.map((characterId, index) => ({
    id: String(index), name: ['操作席', '二号席', '三号席', '四号席'][index], characterId,
    ...(mode === 'landlord' ? { role: index ? 'farmer' : 'landlord' } : {}),
  })) })
}

function fixtureCard(kind, id, suit = 'spade', rank = '8') { return makeCard(kind, id, suit, rank) }

function examples() {
  const examples = []
  function record(state, title, description, id = state.pending?.playerId || state.turn.playerId) {
    const view = getPlayerView(state, id)
    const known = new Map(view.players.flatMap(player => [
      ...(player.hand || []), ...player.equipment, ...player.judgment, ...player.sideCards,
    ]).concat(view.pending?.cards || [], view.pending?.revealedCards || []).map(card => [card.id, card]))
    function cardLabel(id) {
      const card = known.get(id)
      return card ? ['【' + rulesCardName(card) + '】', ranks[card.suit], card.rank].filter(Boolean).join(' ') : id
    }
    function actionLabel(action) {
      if (!action) return '无操作'
      if (action.type === 'pass') return '跳过'
      if (action.type === 'end') return '结束出牌'
      const translated = {
        draw: '摸两张牌', heal: '回复一点体力', extract: '移出游戏', return: '放回牌堆顶',
        register: '登记 Agent', use: '使用 Agent', link: '横置',
      }
      const cards = (action.cardIds || (action.cardId ? [action.cardId] : [])).map(cardLabel)
      return [action.skillId?.split(':').at(-1), action.as && '视为【' + names[action.as] + '】', action.value && (translated[action.value] || action.value),
        cards.join('、'), (action.targetIds || []).map(id => view.players.find(p => p.id === id)?.name || id).join('、')].filter(Boolean).join(' · ')
    }
    const actor = state.players.find(player => player.id === id)
    const alternatives = {}
    for (const tier of Object.keys(profiles)) {
      actor.difficulty = tier
      const { choice, candidates } = explainBotAction(state, id)
      alternatives[tier] = { choice: actionLabel(choice), candidates: candidates.map(candidate => ({
        label: actionLabel(candidate.action), score: candidate.score,
      })) }
    }
    examples.push({ title, description, alternatives, prompt: view.pending?.prompt || '出牌阶段' })
  }
  let state = setup(['hero_002', 'hero_017', 'hero_041'], 'landlord')
  let actor = state.players[0]
  actor.hand = [fixtureCard('heal', 'keep-peach', 'heart', 'Q'), fixtureCard('attack', 'cost-kill'),
    fixtureCard('link', 'cost-chain', 'club'), fixtureCard('dodge', 'keep-dodge', 'diamond', 'A')]
  actor.judgment = [fixtureCard('skipPlay', 'feiyang-target', 'heart', '4'), fixtureCard('skipDraw', 'feiyang-draw', 'club', '4')]
  state.turn.phase = 'start'
  state.effects = [{ type: 'judgeTurn' }]
  applyAction(state, '0', { type: 'force', operation: 'log', reason: '构造飞扬场景' }, { hostId: '0' })
  record(state, '地主 · 飞扬', '比较判定区内不同威胁的代价。候选的两张费用来自现有手牌，保留残血时的桃和最后一张闪会改变排名。')

  state = setup(['hero_002', 'hero_017', 'hero_041'], 'landlord')
  for (const player of state.players) player.hand = []
  state.players[1].hp = 1
  state.players[2].hp = 1
  applyAction(state, '0', { type: 'force', operation: 'damage', targetId: '1', sourceId: '0' }, { hostId: '0' })
  while (state.pending?.kind === 'rescue') applyAction(state, state.pending.playerId, { type: 'pass' })
  record(state, '农民 · 队友阵亡', '手牌与体力之间的选择。濒临阵亡时提高一点体力的价值，状况稳定时优先取得两张牌。')

  state = setup(['hero_032', 'hero_002', 'hero_017'])
  actor = state.players[0]
  actor.hand = [fixtureCard('dodge', 'quarrel-king', 'heart', 'K'), fixtureCard('attack', 'quarrel-low', 'spade', '2'),
    fixtureCard('heal', 'quarrel-peach', 'diamond', 'Q')]
  const open = getLegalActions(state, actor.id).find(action => action.skillId === 'hero_032:对骂' && action.targetIds[0] === '1')
  applyAction(state, actor.id, open)
  record(state, '对骂 · 选择拼点牌', '用点数估计拼点收益，同时给桃、最后一张闪等保留价值。对方选中的牌直到结果公开前都属于隐藏信息。')

  state = setup(['hero_073', 'hero_002', 'hero_017'])
  actor = state.players[0]
  actor.markers.Phys = 4
  actor.flags.lastPhysOption = 'link'
  const fuel = fixtureCard('dodge', 'removed-card', 'heart', 'J')
  state.players[1].sideCards.push({ ...fuel, physicallyRemoved: true })
  actor.hand = [fixtureCard('fireAttack', 'phys-fire', 'heart', '4'), fixtureCard('link', 'phys-link', 'club', 'K')]
  state.players[1].linked = true
  record(state, 'Phys · 标记与公有移除区', '比较横置、存牌和回收的机会成本。换用不同操作会摸底牌，牌堆顶的回收牌可能被下一位角色先摸到。')

  state = setup(['hero_077', 'hero_002'])
  actor = state.players[0]
  actor.hand = [fixtureCard('heal', 'studio-peach', 'heart', 'Q'), fixtureCard('dodge', 'studio-dodge', 'heart', '3'),
    fixtureCard('attack', 'studio-attack', 'club', '9')]
  actor.sideCards.push({ ...fixtureCard('drawTwo', 'studio-agent', 'heart', '7'), campusAgent: true, public: true })
  record(state, '名师工作室 · Agent 与代打', '同时比较实体手牌、现成 Agent 和群师代打。Agent 刷新需要支付 Token，身边已有保护时保留实体防御牌的价值会上升。')
  state = setup(['hero_025', 'hero_013', 'hero_013', 'hero_013'], 'teams')
  const [rescuer, attacker, defender] = state.players
  state.turn.playerId = attacker.id
  rescuer.hand = [fixtureCard('attack', 'judgment-red', 'heart', '3'), fixtureCard('heal', 'judgment-cost', 'heart', 'J')]
  attacker.hand = [fixtureCard('attack', 'judgment-attack')]
  defender.hand = []
  defender.equipment = [fixtureCard('shield', 'judgment-shield')]
  state.deck.push(fixtureCard('drawTwo', 'judgment-black', 'club', 'Q'))
  applyAction(state, attacker.id, { type: 'play', cardId: 'judgment-attack', targetIds: [defender.id] })
  applyAction(state, defender.id, { type: 'respond', equipment: 'shield' })
  record(state, '贤助 · 让队友的八卦阵生效', '先对比公开判定的效果，再计换牌成本。用低价值红牌代替黑牌，可以保留桃。')

  state = setup(['hero_064', 'hero_013', 'hero_013', 'hero_013'], 'teams')
  actor = state.players[0]
  actor.sideCards = [
    { ...fixtureCard('drawTwo', 'hair-club', 'club'), hair: true, hidden: true },
    { ...fixtureCard('dodge', 'hair-diamond', 'diamond'), hair: true, public: true },
  ]
  actor.hand = [fixtureCard('attack', 'hair-attack'), fixtureCard('focus', 'hair-cheap', 'club'), fixtureCard('dodge', 'hair-reserve', 'heart')]
  applyAction(state, actor.id, { type: 'play', cardId: 'hair-attack', targetIds: ['1'] })
  record(state, '变换 · 方块发型支付', '先满足至少一张的费用。接下来由目标调整发型顺序，当目标是对手时，保留额外防御牌更重要。')
  return examples
}

const model = JSON.stringify({ result, examples: examples(), profiles }).replaceAll('<', '\\u003c')
const template = fs.readFileSync(path.join(__dirname, 'strength-dashboard.html'), 'utf8')
const destination = path.join(root, 'reports', result.gamesPerMode >= 50001 ? '三中杀五模式强度与陪练决策.html' : 'strength-dashboard-preview.html')
fs.writeFileSync(destination, template.replace('/*__STUDY_DATA__*/', () => model), 'utf8')
console.log(destination)

