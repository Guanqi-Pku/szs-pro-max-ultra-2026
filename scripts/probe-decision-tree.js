
'use strict'
const fs = require('node:fs')
const { performance } = require('node:perf_hooks')
const { createGame, applyAction } = require('../game')
const { rankTreeOptions, evaluateBotTurn } = require('../game/bots')
const { decisionFeatures, loadModel, predict } = require('../game/tree-inference')
const { decideWithModel, getDeployment } = require('../game/trained-bots')

const profile = Object.values(getDeployment().modes || {})[0]
const model = process.argv[2] ? loadModel(process.argv[2]) : profile?.model
if (!model) throw new Error('请提供模型文件或先放置 models/decision-tree/deployment.json。')
const templates = [
  ['duel', [8, 25]], ['landlord', [58, 73, 77]], ['teams', [23, 26, 60, 64]],
  ['identity', [31, 32, 52, 67, 71]], ['free', [19, 54, 62, 76]],
]
const samples = []
const input = []
const legacyTimes = [], learnedTimes = []
for (const [mode, heroes] of templates) {
  let fixtures = 0
  for (let seed = 0; seed < 18; seed++) {
    const state = createGame({ mode, seed: 'probe:' + seed, simulation: true, players: heroes.map((hero, i) => ({
      id: String(i), name: String(i), characterId: 'hero_' + String(hero).padStart(3, '0'), difficulty: 'expert',
    })) })
    for (let step = 0; !state.result && step < 45; step++) {
      const actor = state.pending?.playerId ?? state.turn.playerId
      const start = performance.now()
      const rule = evaluateBotTurn(state, actor)
      const ruleTime = performance.now() - start
      if (!rule.action) break
      const ranked = rankTreeOptions(state, actor)
      if (ranked.branches.length >= 2) {
        const start = performance.now()
        decideWithModel(state, actor, model, 1)
        learnedTimes.push(performance.now() - start)
        legacyTimes.push(ruleTime)
        if (fixtures < 40) {
          const features = decisionFeatures(state, actor, ranked, model)
          const prediction = predict(model, features)
          input.push({ observation: Array.from(features.state),
            options: features.options.map(o => ({ features: Array.from(o.features), family: o.family, prior: o.prior })),
            logits: Array.from(prediction.logits), value: prediction.value })
          samples.push(mode)
          fixtures++
        }
      }
      applyAction(state, actor, rule.action, { legalOptions: rule.legal })
    }
  }
}
const percent = (samples, p) => samples.sort((a, b) => a - b)[Math.floor(p * (samples.length - 1))]
const info = { revision: model.checkpoint, samples: learnedTimes.length,
  byMode: Object.fromEntries(templates.map(([mode]) => [mode, samples.filter(item => item === mode).length])),
  baseline_ms: { median: percent(legacyTimes, .5), p95: percent(legacyTimes, .95), p99: percent(legacyTimes, .99) },
  node_ms: { median: percent(learnedTimes, .5), p95: percent(learnedTimes, .95), p99: percent(learnedTimes, .99) },
  parameters: Object.values(model.layers).reduce((n, layer) => n + layer.w.length + layer.b.length, 0) }
fs.mkdirSync('runtime/ai', { recursive: true })
fs.writeFileSync('runtime/ai/parity.json', JSON.stringify({ info, input }))
console.log(JSON.stringify(info))

