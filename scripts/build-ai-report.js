'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createGame, applyAction, getCatalog } = require('../game')
const { rankTreeOptions, evaluateBotTurn } = require('../game/bots')
const { getDeployment, usesModel } = require('../game/trained-bots')
const { heroAdjustment } = require('../game/hero-tactics')
const { prepareFeatures } = require('../game/tree-features')
const { decisionFeatures, predict, choosePolicyIndex } = require('../game/tree-inference')
const { cardDefinitions, rulesCardName } = require('../game/cards')

const root = path.join(__dirname, '..')
const { modes, characters } = getCatalog()
const names = new Map(characters.map(hero => [hero.id, hero.name]))
const modeNames = new Map(modes.map(mode => [mode.id, mode.name]))
const families = ['放弃或结束', '攻击与伤害', '锦囊与控场', '装备', '回复、酒与救援', '应答与反制',
  '选牌并指定目标', '指定目标', '选择牌或材料', '技能选项', '弃牌阶段', '牌堆排序']
const types = { play: '使用', respond: '打出或响应', skill: '发动', discard: '弃置', pass: '放弃', end: '结束出牌' }
const suits = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' }
const formatCard = card => card?.kind ? '【' + rulesCardName(card) + '】' +
  [suits[card.suit], card.rank].filter(Boolean).join(' ') : ''

function exampleType(state, ranked) {
  const { pending } = state
  const ids = [pending?.skillId, ...ranked.branches.map(branch => branch.action.skillId)].filter(Boolean)
  if (pending?.data?.arrangeDeck) return '牌堆顶底排序'
  if (pending?.kind === 'rescue') return '濒死救援'
  if (pending?.kind === 'counter') return '无懈可击'
  if (pending?.effect?.selection === 'draft') return '公开牌中挑选'
  if (pending?.effect?.selection === 'landlordFeiyang') return '斗地主飞扬'
  if (pending?.effect?.selection === 'landlordCompensate') return '农民阵亡补偿'
  if (pending?.skillId === 'hero_045:分贝' && pending.data?.step === 'compare') return '分贝确认拼点'
  if (pending?.skillId === 'hero_058:僵尸' && pending.data?.suit) return '僵尸舞伴费用'
  if (ids.some(id => /:Phys$|:Bio$/.test(id))) return '移除与收回实体牌'
  if (ids.some(id => /:Vibe Research$|:群师$|:Agent$/.test(id))) return 'Agent 旁置牌'
  if (ids.some(id => /:踢球$|:贪赃$|:落马$/.test(id))) return '技能印牌'
  if (pending?.data?.judgmentId) return '改判'
  if (['teacherSwordInvoke', 'teacherSwordPay'].includes(pending?.effect?.selection)) return '师生双股剑用杀'
  if (ranked.base.type === 'discard') return '弃牌与保留应答牌'
  if (!pending && ranked.branches.some(branch => branch.action.type === 'play')) return '出牌阶段'
  return null
}

function describeExample(state, id, ranked, title, profile, blend) {
  const { actor, visible } = prepareFeatures(state, id)
  const vectors = decisionFeatures(state, id, ranked, profile.model)
  const prediction = predict(profile.model, vectors, true)
  const scores = vectors.options.map(({ prior }, i) => 1.5 * prior + profile.weight * prediction.logits[i])
  const modelActive = usesModel(state, id, profile)
  const choice = modelActive ? choosePolicyIndex(state, ranked, scores, profile.margin) : 0
  const playerName = targetId => {
    const target = state.players.find(player => player.id === targetId)
    return target ? target.name + ' ' + names.get(target.characterId) : ''
  }
  const leaves = ranked.branches.map(({ action, score }, i) => {
    const collected = action.cardIds || (action.cardId ? [action.cardId] : [])
    const cards = collected.map(id => formatCard(visible.get(id))).filter(Boolean)
    const order = ids => (ids || []).map(id => formatCard(visible.get(id))).filter(Boolean).join(' → ')
    const skill = action.skillId?.split(':').slice(1).join(':')
    const material = [action.as ? '按【' + (cardDefinitions[action.as]?.standardName || action.as) + '】结算' : '',
      cards.join('、'), action.topIds ? '堆顶 ' + (order(action.topIds) || '空') : '',
      action.bottomIds ? '堆底 ' + (order(action.bottomIds) || '空') : ''].filter(Boolean).join(' · ')
    const target = (action.targetIds || []).map(playerName).filter(Boolean).join('、') ||
      playerName(state.pending?.targetId || state.pending?.data?.targetId) || '无需指定'
    const { intent, target: targetScore, operation } = prediction.paths[i]
    return { family: families[vectors.options[i].family], target, action: [types[action.type], skill, action.value].filter(Boolean).join(' · '),
      material, rule: score, prior: 1.5 * vectors.options[i].prior, intent, targetScore, operation, final: scores[i],
      selected: i === choice, baseline: i === 0 }
  })
  return { title, seat: playerName(actor.id), mode: modeNames.get(state.mode), phase: state.turn.phase,
    window: state.pending?.prompt || (ranked.base.type === 'discard' ? '选择本阶段弃置的手牌' : '选择本次使用的牌或技能'),
    checkpoint: profile.model.checkpoint, weight: profile.weight, margin: profile.margin, modelActive, blend,
    value: prediction.value, leaves }
}

function collectExamples() {
  const deployed = getDeployment()
  const profiles = deployed.modes || {}
  if (!Object.keys(profiles).length) throw new Error('请先部署场内模型。')
  const samples = new Map()
  const templates = [
    ['duel', [8, 10]], ['duel', [54, 51]], ['duel', [19, 14]], ['duel', [42, 59]],
    ['duel', [39, 61]], ['duel', [45, 41]], ['landlord', [58, 73, 77]], ['teams', [23, 26, 60, 64]],
    ['identity', [31, 32, 52, 67, 71]], ['free', [4, 7, 22, 76]],
  ]
  const allPacks = ['core', 'storm', 'equipment', 'campus']
  for (const [mode, heroes] of templates) {
    const profile = profiles[mode] || Object.values(profiles)[0]
    for (let seed = 0; seed < 35; seed++) {
      const state = createGame({
        mode, packs: allPacks, seed: 'decision-visual:' + seed, simulation: true,
        players: heroes.map((hero, i) => ({ id: String(i), name: '席' + (i + 1),
          characterId: 'hero_' + String(hero).padStart(3, '0'), difficulty: 'expert' })),
      })
      for (let step = 0; !state.result && step < 190; step++) {
        const id = state.pending?.playerId ?? state.turn.playerId
        const character = state.players.find(player => player.id === id)?.characterId
        const specialization = deployed.heroes?.[character]?.[mode]
        const adjust = heroAdjustment(character, specialization, state)
        const blend = adjust && (typeof specialization === 'number' ? specialization : specialization.blend)
        const ranked = rankTreeOptions(state, id, 10, adjust)
        if (ranked.branches.length >= 2) {
          const title = exampleType(state, ranked)
          if (title && !samples.has(title)) samples.set(title, describeExample(state, id, ranked, title, profile, blend))
        }
        const baseline = ranked.base || evaluateBotTurn(state, id).action
        if (!baseline) break
        applyAction(state, id, baseline, { legalOptions: ranked.legal })
      }
    }
  }
  return [...samples.values()]
}

function readJSON(file) { return JSON.parse(fs.readFileSync(file, 'utf8')) }

const evidence = readJSON(path.join(root, 'reports', 'ai', 'results.json'))
const examples = collectExamples()
const template = fs.readFileSync(path.join(__dirname, 'ai-report-template.html'), 'utf8')
const data = JSON.stringify({ evidence, examples }).replaceAll('<', '\\u003c')
fs.writeFileSync(path.join(root, 'reports', '三中杀AI训练与决策树.html'), template.replace('<!-- AI_REPORT -->', () => data))
console.log('已写入决策树报告，共 ' + examples.length + ' 个由规则引擎生成的交互实例。')
