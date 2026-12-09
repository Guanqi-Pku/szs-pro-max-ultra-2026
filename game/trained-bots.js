
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { evaluateBotTurn, chooseBotHero, chooseBotBid, rankTreeOptions } = require('./bots')
const { heroAdjustment } = require('./hero-tactics')
const { characters } = require('./catalog')
const { loadModel, decisionFeatures, policyScores, choosePolicyIndex } = require('./tree-inference')

const directory = path.join(__dirname, '..', 'models', 'decision-tree')
let deployment

function getDeployment() {
  if (deployment) return deployment
  if (process.env.SZS_LEARNED_BOT === '0') return { enabled: false }
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(directory, 'deployment.json'), 'utf8'))
    const weights = new Map()
    const modes = {}
    for (const [mode, rule] of Object.entries(settings.modes)) {
      if (typeof rule.file !== 'string' || path.basename(rule.file) !== rule.file || !Number.isFinite(rule.weight) || rule.weight <= 0) continue
      if (!weights.has(rule.file)) weights.set(rule.file, loadModel(path.join(directory, rule.file)))
      modes[mode] = { model: weights.get(rule.file), weight: rule.weight,
        margin: Number.isFinite(rule.margin) && rule.margin > 0 ? rule.margin : 0,
        windows: Array.isArray(rule.windows) ? rule.windows : null,
        roles: Array.isArray(rule.roles) ? rule.roles : null }
    }
    let draft
    if (settings.draft) draft = JSON.parse(fs.readFileSync(path.join(directory, 'draft-value.json'), 'utf8'))
    deployment = { enabled: Boolean(Object.keys(modes).length || draft), modes, draft, bid: settings.bid === true,
      heroes: settings.heroes }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('训练模型暂未加载，使用规则陪练。', error.message)
    deployment = { enabled: false }
  }
  return deployment
}

function decideWithModel(state, actorId, model, weight, margin = 0, ranked = rankTreeOptions(state, actorId)) {
  if (ranked.branches.length < 2) return { action: ranked.base, legal: ranked.legal }
  const observation = decisionFeatures(state, actorId, ranked, model)
  const prediction = policyScores(model, observation, weight)
  const index = choosePolicyIndex(state, ranked, prediction.scores, margin)
  return { action: ranked.branches[index].action, legal: ranked.legal, index, families: observation.options.map(option => option.family),
    scores: prediction.scores, value: prediction.value }
}

function policyWindow(state) {
  return state.pending ? state.pending.kind : state.turn.phase === 'discard' ? 'discard' : 'play'
}

function usesModel(state, actorId, profile) {
  return Boolean(profile &&
    (!profile.windows || profile.windows.includes(policyWindow(state))) &&
    (!profile.roles || profile.roles.includes(state.players.find(p => p.id === actorId)?.role)))
}

function evaluateTrainedBotTurn(state, actorId, blend) {
  const actor = state.players.find(player => player.id === actorId)
  if (actor?.difficulty !== 'expert') return evaluateBotTurn(state, actorId)
  const deployed = getDeployment()
  const profile = deployed.modes?.[state.mode]
  const specialization = blend ?? deployed.heroes?.[actor.characterId]?.[state.mode]
  const adjust = heroAdjustment(actor.characterId, specialization, state)
  const useModel = usesModel(state, actorId, profile)
  if (!useModel && !adjust) return evaluateBotTurn(state, actorId)
  const ranked = rankTreeOptions(state, actorId, 10, adjust)
  if (!useModel) return { action: ranked.base, legal: ranked.legal }
  return decideWithModel(state, actorId, profile.model, profile.weight, profile.margin, ranked)
}

function chooseTrainedBotAction(state, actorId) {
  return evaluateTrainedBotTurn(state, actorId).action
}

function chooseModelHero(draft, candidates, options = {}) {
  const selected = draft && (draft[options.mode + ':' + (options.role || 'all')] || draft[options.mode + ':all'])
  const baseline = chooseBotHero(candidates, options)
  if (!selected || !candidates.length || !Number.isFinite(selected[baseline])) return baseline
  return candidates.reduce((best, candidate) => selected[candidate] > selected[best] ? candidate : best, baseline)
}

function chooseTrainedBotHero(candidates, options = {}) {
  return chooseModelHero(options.difficulty === 'expert' && getDeployment().draft?.table, candidates, options)
}

function chooseDoubleTeamLineup(candidates, { role, difficulty } = {}) {
  if (difficulty === 'easy') return candidates.slice(0, 2)
  const tables = difficulty === 'expert' ? getDeployment().draft?.table : undefined
  const value = tables?.['teams:all']
  const survival = id => {
    const hero = characters[id]
    return (value?.[id] ?? .5) + .044 * hero.initialHp + .026 * hero.maxHp
  }
  const backup = [...candidates].sort((a, b) => survival(b) - survival(a))[0]
  const opening = candidates.filter(id => id !== backup)
  const first = value ? [...opening].sort((a, b) => value[b] - value[a])[0] : chooseBotHero(opening, { difficulty })
  if (role === 'captain') return [first, backup]
  return [backup, first]
}

function chooseModelBid(table, candidates, points, difficulty) {
  const draft = table?.['landlord:landlord']
  if (!draft) return chooseBotBid(candidates, points, difficulty)
  const estimate = Math.max(0, ...candidates.map(candidate => draft[candidate] ?? 0))
  // A 3-point bid commits immediately. Require a substantial landlord advantage.
  const bid = estimate >= .44 ? 3 : estimate >= .38 ? 2 : estimate >= .335 ? 1 : 0
  return bid > points ? bid : 0
}

function chooseTrainedBotBid(candidates, points, difficulty) {
  const profile = difficulty === 'expert' && getDeployment()
  return chooseModelBid(profile?.bid && profile.draft?.table, candidates, points, difficulty)
}

module.exports = { chooseTrainedBotAction, chooseTrainedBotHero, chooseTrainedBotBid, chooseModelHero, chooseModelBid,
  decideWithModel, usesModel, policyWindow, getDeployment, evaluateTrainedBotTurn, chooseDoubleTeamLineup }

