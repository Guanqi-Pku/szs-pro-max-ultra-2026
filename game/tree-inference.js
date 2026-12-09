
'use strict'

const { K, FAMILIES, schemas, prepareFeatures, optionFeatures } = require('./tree-features')

function mul(layer, input, shift) {
  const output = new Float32Array(layer.out)
  const weights = layer.w
  for (let i = 0; i < layer.out; i++) {
    let sum = layer.b[i] + (shift ? shift[i] : 0)
    const start = i * layer.in
    for (let j = 0; j < layer.in; j++) sum += weights[start + j] * input[j]
    output[i] = sum
  }
  return output
}
function activate(x) {
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i])
  return x
}

function loadModel(file) {
  const data = JSON.parse(require('node:fs').readFileSync(file, 'utf8'))
  const schema = schemas[data.version]
  if (!schema || data.state !== schema.state || data.action !== schema.action || data.families !== FAMILIES) {
    throw new Error('模型和动作特征版本不一致。')
  }
  const names = ['state', 'gate', 'context', 'candidate', 'leaf', 'target', 'value']
  const dimensions = { state: [schema.state, 32], gate: [32, FAMILIES], context: [32, 32], candidate: [schema.action, 32],
    leaf: [32, 1], target: [12, FAMILIES], value: [32, 1] }
  const weights = {}
  for (const name of names) {
    const layer = data.layers[name]
    const [input, output] = dimensions[name]
    if (layer?.in !== input || layer?.out !== output || layer.b.length !== output || layer.w.length !== input * output ||
        layer.b.some(v => !Number.isFinite(v)) || layer.w.some(v => !Number.isFinite(v))) {
      throw new Error('模型层数据不完整。')
    }
    weights[name] = { w: Float32Array.from(layer.w), b: Float32Array.from(layer.b), in: layer.in, out: layer.out }
  }
  return { ...data, weights }
}

function decisionFeatures(state, actorId, ranked, model) {
  const observation = prepareFeatures(state, actorId)
  return {
    state: observation.vector.subarray(0, model?.state),
    options: ranked.branches.slice(0, K).map(branch => {
      const option = optionFeatures(observation, branch.action, branch.score)
      return { ...option, features: option.features.subarray(0, model?.action) }
    }),
  }
}

function predict(model, vectors, explain = false) {
  const w = model.weights
  const z = activate(mul(w.state, vectors.state))
  const windowIntent = mul(w.gate, z)
  const condition = mul(w.context, z)
  const logits = new Float32Array(vectors.options.length)
  const paths = explain ? [] : undefined
  for (let index = 0; index < vectors.options.length; index++) {
    const { family, features } = vectors.options[index]
    const leaf = activate(mul(w.candidate, features, condition))
    let target = w.target.b[family]
    for (let j = 0; j < 12; j++) target += w.target.w[family * 12 + j] * features[67 + j]
    const outcome = mul(w.leaf, leaf)[0]
    logits[index] = windowIntent[family] + .5 * target + outcome
    paths?.push({ intent: windowIntent[family], target: .5 * target, operation: outcome })
  }
  const value = mul(w.value, z)[0]
  return { logits, value: 1 / (1 + Math.exp(-value)), paths }
}

function policyScores(model, vectors, modelWeight = 1, temperature = 1) {
  const { logits, value } = predict(model, vectors)
  const values = vectors.options.map(({ prior }, i) => (prior * 1.5 + modelWeight * logits[i]) / temperature)
  return { scores: values, value }
}

function bestIndex(scores) {
  let best = 0
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i
  return best
}

function choosePolicyIndex(state, ranked, scores, margin = 0) {
  if (!margin) return bestIndex(scores)
  const { pending } = state
  const baseline = ranked.branches[0]
  let chosen = 0
  let score = scores[0] + margin
  for (let i = 1; i < scores.length; i++) {
    const option = ranked.branches[i]
    const isPass = option.action.type === 'pass'
    const baselinePass = baseline.action.type === 'pass'
    if (pending?.kind === 'rescue' && isPass !== baselinePass) continue
    if (isPass && !baselinePass && pending?.kind === 'dodge' && baseline.score >= 5) continue
    if (option.action.type === 'end' && baseline.score > 5) continue
    if (scores[i] > score) {
      chosen = i
      score = scores[i]
    }
  }
  return chosen
}

function sampleIndex(scores, u) {
  const best = scores[bestIndex(scores)]
  const weights = scores.map(score => Math.exp(score - best))
  const sum = weights.reduce((total, value) => total + value, 0)
  let current = u * sum
  for (let i = 0; i < weights.length; i++) {
    current -= weights[i]
    if (current <= 0) return { index: i, logp: scores[i] - best - Math.log(sum) }
  }
  return { index: scores.length - 1, logp: scores.at(-1) - best - Math.log(sum) }
}

module.exports = { loadModel, decisionFeatures, predict, policyScores, bestIndex, choosePolicyIndex, sampleIndex }

