'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { getCatalog } = require('../game')

const root = path.resolve(__dirname, '..')
const runtime = path.join(root, 'runtime', 'ai')
const report = path.join(root, 'reports', 'ai')
const modelPath = path.join(root, 'models', 'decision-tree')
const { characters } = getCatalog()
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const fileHash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] || 0), 0)

function combine(rows, key) {
  const counts = {}
  for (const row of rows) {
    for (const [name, count] of Object.entries(row[key])) counts[name] = (counts[name] || 0) + count
  }
  return counts
}

function training(name, corpus) {
  const metrics = read(path.join(runtime, 'checkpoints', name + '.metrics.json'))
  const { shards, ...settings } = read(path.join(runtime, corpus, 'manifest.json'))
  const dataset = {
    ...settings, attempted: sum(shards, 'matches'), finished: sum(shards, 'finished'), rows: sum(shards, 'rows'),
    terminalPairs: sum(shards, 'terminalPairs'), preferencesChanged: sum(shards, 'preferenceChanges'),
    heroes: combine(shards, 'heroes'), skills: combine(shards, 'skills'), windows: combine(shards, 'windows'),
    modes: combine(shards, 'modes'), failures: combine(shards, 'failures'),
    examples: shards.flatMap(shard => shard.samples),
  }
  return { metrics, dataset }
}

const archive = ['tree-calibration-bc', 'tree-calibration-rl1', 'cf-calibration-2',
  'v2-calibration-a', 'v2-calibration-b', 'v2-calibration-c', 'ai-final-full', 'ai-final-field']
const followup = ['ai-large-field', 'ai-window-calibration', 'ai-candidate-qualification',
  'ai-decibel-regression', 'ai-large-field-identity-fixed', 'ai-specialists-release-smoke']
for (const name of followup) {
  if (fs.existsSync(path.join(runtime, name, 'arena.json')) || fs.existsSync(path.join(report, name + '.json'))) archive.push(name)
}
fs.mkdirSync(report, { recursive: true })
const arenas = Object.fromEntries(archive.map(name => {
  const source = path.join(runtime, name, 'arena.json')
  const arena = read(fs.existsSync(source) ? source : path.join(report, name + '.json'))
  for (const setting of arena.settings) {
    if (setting.model) setting.model = path.basename(setting.model)
    for (const profile of Object.values(setting.profiles || {})) profile.file = path.basename(profile.file)
  }
  for (const profile of Object.values(arena.control || {})) profile.file = path.basename(profile.file)
  return [name, arena]
}))
const final = arenas['ai-final-full'].variants['deployment-full']
if (Object.keys(final).length !== 5 || Object.values(final).some(mode => mode.complete * 2 < 50001)) {
  throw new Error('正式联赛仍未达到每模式至少 50,001 个完成局。')
}
for (const [name, data] of Object.entries(arenas)) write(path.join(report, name + '.json'), data)

const trainingRuns = [
  ['tree-bc', 'tree-teacher-v1'], ['tree-rl1', 'tree-selfplay-1'], ['tree-cf', 'tree-counterfactual'],
  ['tree-v2-bc', 'tree-teacher-v2'], ['tree-v2-rl', 'tree-selfplay-v2'], ['tree-v2-cf', 'tree-counterfactual-v2'],
]
const trainingArchive = path.join(report, 'training-runs.json')
const previousTraining = fs.existsSync(trainingArchive) ? read(trainingArchive) : {}
for (const name of ['tree-terminal', 'tree-terminal-residual']) {
  if (fs.existsSync(path.join(runtime, 'checkpoints', name + '.metrics.json')) || previousTraining[name]) {
    trainingRuns.push([name, 'tree-counterfactual-v2'])
  }
}
const trainingResults = Object.fromEntries(trainingRuns.map(([name, dataset]) => {
  const present = fs.existsSync(path.join(runtime, 'checkpoints', name + '.metrics.json')) &&
    fs.existsSync(path.join(runtime, dataset, 'manifest.json'))
  return [name, present ? training(name, dataset) : previousTraining[name]]
}))
write(path.join(report, 'training-runs.json'), trainingResults)
const { table, ...draft } = read(path.join(modelPath, 'draft-value.json'))
const deployment = read(path.join(modelPath, 'deployment.json'))
const runtimeChecks = [...new Set(Object.values(deployment.modes).map(rule => path.basename(rule.file, '.json')))]
  .map(name => read(path.join(report, name + '-runtime.json')))
const hashes = Object.fromEntries(fs.readdirSync(modelPath).sort().map(file => [file, fileHash(path.join(modelPath, file))]))
const modeOrder = ['duel', 'identity', 'teams', 'free', 'landlord']
const field = arenas['ai-final-field'].variants['deployment-field']
const observed = trainingResults['tree-v2-bc'].dataset
const compact = source => Object.fromEntries(modeOrder.filter(mode => source[mode]).map(mode => {
  const { byHero, ...entry } = source[mode]
  return [mode, { ...entry, characters: Object.keys(byHero).length }]
}))
const summary = {
  reportDate: '2026-12-08', deployment, hashes, runtimeChecks, draft,
  full: compact(final), field: compact(field),
  fullSeconds: arenas['ai-final-full'].elapsed, fieldSeconds: arenas['ai-final-field'].elapsed,
  largeField: arenas['ai-large-field'] ? compact(arenas['ai-large-field'].variants['deployment-field']) : undefined,
  largeFieldSeconds: arenas['ai-large-field']?.elapsed,
  qualification: arenas['ai-candidate-qualification']
    ? compact(arenas['ai-candidate-qualification'].variants['deployment-field']) : undefined,
  coverage: characters.map(hero => ({ id: hero.id, name: hero.name,
    rows: observed.heroes[Number(hero.id.slice(5))] || 0,
    fullGames: Object.fromEntries(modeOrder.map(mode => {
      const row = final[mode].byHero[hero.id]
      return [mode, (row?.neuralSeats || 0) + (row?.baselineSeats || 0)]
    })),
  })),
  training: Object.fromEntries(trainingRuns.filter(([name]) => name.startsWith('tree-v2')).map(([name]) => {
    const { metrics, dataset } = trainingResults[name]
    const { heroes, skills, examples, ...counts } = dataset
    return [name, { ...counts, heroes: Object.keys(heroes).length, skills: Object.keys(skills).length, metrics }]
  })),
}
write(path.join(report, 'results.json'), summary)
console.log('已写入 ' + Object.values(final).reduce((total, mode) => total + mode.complete * 2, 0) + ' 个完成局的正式评估结果。')
