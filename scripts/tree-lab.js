
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Worker, workerData, parentPort, isMainThread } = require('node:worker_threads')
const { createGame, applyAction, getCatalog } = require('../game')
const { rankTreeOptions, evaluateBotTurn, chooseBotHero, chooseBotBid } = require('../game/bots')
const { chooseModelHero, chooseModelBid, decideWithModel, usesModel, policyWindow } = require('../game/trained-bots')
const { heroAdjustment } = require('../game/hero-tactics')
const { recordBid } = require('../game/auction')
const { VERSION, K, STATE, ACTION, modes, windows, prepareFeatures } = require('../game/tree-features')
const { loadModel, decisionFeatures, predict, policyScores, bestIndex, sampleIndex } = require('../game/tree-inference')

const SIZE = STATE + K * (ACTION + 2) + 8
const seatCounts = [2, 5, 4, 4, 3]
const { characters } = getCatalog()
const heroIds = characters.map(c => c.id)
const root = path.join(__dirname, '..')

function randomizer(seed) {
  let x = (seed * 2654435761) | 1
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296 }
}

function playersFor(mode, index, wide, key) {
  const random = randomizer(index + key + mode * 843721)
  const variedSeats = wide === 'all' && index % 7 === 0 && {
    identity: 3 + Math.floor(index / 7) % 8,
    free: 2 + Math.floor(index / 7) % 9,
    teams: 6,
  }[modes[mode]]
  const seats = variedSeats || (wide && mode === 1 && index % 7 === 0 ? (index % 2 ? 10 : 3) :
    wide && mode === 2 && index % 7 === 0 ? 6 :
      wide && mode === 3 && index % 7 === 0 ? (index % 2 ? 8 : 5) : seatCounts[mode])
  const anchor = (index + mode * 13) % heroIds.length
  const ids = new Set([heroIds[anchor]])
  while (ids.size < seats) ids.add(heroIds[Math.floor(random() * heroIds.length)])
  const lineup = [...ids]
  const seat = Math.floor(index / heroIds.length) % seats
  ;[lineup[seat], lineup[0]] = [lineup[0], lineup[seat]]
  return lineup.map((characterId, i) => ({ id: String(i), name: String(i + 1), characterId, isBot: true, difficulty: 'expert' }))
}

function compareOutcome(state, actorId, action, legal, model, horizon) {
  const copy = structuredClone(state)
  applyAction(copy, actorId, action, { legalOptions: legal })
  for (let step = 0; !copy.result && step < horizon; step++) {
    const id = copy.pending?.playerId ?? copy.turn.playerId
    const trial = evaluateBotTurn(copy, id)
    if (!trial.action) return { value: .5, terminal: false }
    applyAction(copy, id, trial.action, { legalOptions: trial.legal })
  }
  if (copy.result) return {
    terminal: true, value: copy.result.side === 'draw' ? .5 : Number(copy.result.winnerIds.includes(actorId)),
  }
  const actor = copy.players.find(player => player.id === actorId)
  if (!actor.alive || actor.flags.ghost) return { terminal: false, value: .1 }
  return { terminal: false, value: predict(model, { state: prepareFeatures(copy, actorId).vector, options: [] }).value }
}

function preference(state, actorId, ranked, model, vectors, rng, horizon) {
  const available = ranked.branches.slice(1, 5).filter(branch => branch.score >= ranked.branches[0].score - 5)
  if (!available.length) return null
  const scored = policyScores(model, vectors, 1)
  const alternative = bestIndex(scored.scores)
  const selected = alternative && available.includes(ranked.branches[alternative]) ? alternative : 1 + Math.floor(rng() * available.length)
  const base = compareOutcome(state, actorId, ranked.base, ranked.legal, model, horizon)
  const future = compareOutcome(state, actorId, ranked.branches[selected].action, ranked.legal, model, horizon)
  const terminal = base.terminal && future.terminal
  const gap = future.value - base.value
  if (Math.abs(gap) < (terminal ? .32 : .30)) return null
  const advantage = Math.abs(gap) * (terminal ? 1 : .45)
  if (gap > 0) return { index: selected, comparator: 0, advantage, terminal }
  return { index: 0, comparator: selected, advantage, terminal }
}

function writeRow(buffer, offset, item, result, gameId, mode, hero) {
  buffer.set(item.vectors.state, offset)
  let pos = offset + STATE
  for (let i = 0; i < K; i++) {
    const option = item.vectors.options[i]
    if (option) {
      buffer.set(option.features, pos)
      buffer[pos + ACTION] = option.prior
      buffer[pos + ACTION + 1] = option.family
    } else {
      buffer[pos + ACTION + 1] = -1
    }
    pos += ACTION + 2
  }
  buffer.set([item.index, result, item.logp, item.optimized, gameId, mode, hero, item.window], pos)
}

function collect(config) {
  const model = config.model ? loadModel(config.model) : null
  if (model && model.version !== VERSION) throw new Error('轨迹采样需要与当前特征版本一致的权重。')
  const filename = path.join(config.dir, 'part-' + config.shard + '.bin')
  const fd = fs.openSync(filename, 'w')
  const chunk = Buffer.allocUnsafe(256 * SIZE * 4)
  const output = new Float32Array(chunk.buffer, chunk.byteOffset, chunk.length / 4)
  const report = {
    filename: path.basename(filename), matches: 0, finished: 0, failures: {}, rows: 0,
    modes: {}, heroes: {}, windows: {}, skills: {}, samples: [], terminalPairs: 0, preferenceChanges: 0,
  }
  let used = 0
  const flush = () => { if (used) { fs.writeSync(fd, chunk, 0, used * SIZE * 4); used = 0 } }
  try {
    for (let i = config.shard; i < config.matches; i += config.stride) {
      const index = Math.floor(i / 5)
      const mode = i % 5
      const players = playersFor(mode, index, true, config.key)
      const rng = randomizer(i + config.key * 3 + 53)
      const state = createGame({ mode: modes[mode], players, seed: config.series + ':' + i, simulation: true,
        packs: index % 7 === 0 ? ['core', 'storm', 'equipment', 'campus'] : index % 11 === 0 ? ['core'] : undefined })
      const selected = []
      const optimizedParity = Math.floor(rng() * 2)
      let failure
      report.matches++
      try {
        for (let step = 0; !state.result && step < config.cap; step++) {
          const id = state.pending?.playerId ?? state.turn.playerId
          const optimized = model && !config.compare && Number(id) % 2 === optimizedParity
          const diagnostic = state.pending?.kind === 'skill' || state.pending?.kind === 'rescue'
          const record = rng() < config.rate * (diagnostic ? 1.9 : 1)
          const explore = !model && rng() < config.explore
          if (!record && !optimized && !explore) {
            const { legal, action } = evaluateBotTurn(state, id)
            if (!action) throw new Error('无合法动作')
            applyAction(state, id, action, { legalOptions: legal })
            continue
          }
          const ranked = rankTreeOptions(state, id, K)
          if (!ranked.base) throw new Error('无合法动作')
          if (ranked.branches.length < 2) {
            applyAction(state, id, ranked.base, { legalOptions: ranked.legal })
            continue
          }
          let index = 0
          let logp = 0
          const vectors = record || optimized ? decisionFeatures(state, id, ranked) : null
          if (optimized) {
            const { scores } = policyScores(model, vectors, 1, config.temperature)
            const sample = sampleIndex(scores, rng())
            index = sample.index
            logp = sample.logp
          } else if (explore && ranked.base.type !== 'discard' && !state.pending?.data?.arrangeDeck) {
            const nearby = ranked.branches.filter(branch => branch.score >= Math.max(-.5, ranked.branches[0].score - 4))
            index = Math.floor(rng() * nearby.length) || 0
          }
          if (record && config.compare) {
            const label = preference(state, id, ranked, model, vectors, rng, config.horizon)
            if (label) {
              selected.push({ id, vectors, index: label.index, logp: label.comparator, optimized: label.advantage,
                window: windows.indexOf(state.pending?.kind), skill: state.pending?.skillId || ranked.branches[index].action.skillId })
              if (label.terminal) report.terminalPairs++
              if (label.index) report.preferenceChanges++
            }
          } else if (record && !config.compare) selected.push({ id, vectors, index, logp, optimized: Number(Boolean(optimized)),
            window: windows.indexOf(state.pending?.kind), skill: state.pending?.skillId || ranked.branches[index].action.skillId })
          applyAction(state, id, ranked.branches[index].action, { legalOptions: ranked.legal })
        }
        if (!state.result) failure = '步数上限'
      } catch (error) {
        failure = error.message
      }
      if (failure) {
        report.failures[failure] = (report.failures[failure] || 0) + 1
        if (report.samples.length < 8) report.samples.push({ game: i, mode: modes[mode], failure })
        continue
      }
      report.finished++
      for (const item of selected) {
        const hero = Number(players[Number(item.id)].characterId.slice(5))
        const score = state.result.side === 'draw' ? .5 : Number(state.result.winnerIds.includes(item.id))
        writeRow(output, used++ * SIZE, item, score, i, mode, hero)
        if (used === 256) flush()
        report.rows++
        report.modes[modes[mode]] = (report.modes[modes[mode]] || 0) + 1
        report.heroes[hero] = (report.heroes[hero] || 0) + 1
        const win = windows[item.window] || 'turn'
        report.windows[win] = (report.windows[win] || 0) + 1
        if (item.skill) report.skills[item.skill] = (report.skills[item.skill] || 0) + 1
      }
      if (i % 400 === config.shard) parentPort.postMessage({ progress: i, rows: report.rows })
    }
  } finally {
    flush()
    fs.closeSync(fd)
  }
  return report
}

function roomSetup(roster, mode, index, key, useModel, table, opening) {
  const random = randomizer(key + index * 92821 + mode * 843721)
  const pool = [...heroIds]
  const offers = new Map(roster.map(p => [p.id, [0, 1, 2].map(() => pool.splice(Math.floor(random() * pool.length), 1)[0])]))
  let auction
  let changedBids = 0
  if (modes[mode] === 'landlord') {
    const ids = roster.map(p => p.id)
    const first = Math.floor(random() * ids.length)
    auction = { order: [...ids.slice(first), ...ids.slice(0, first)], calls: [], points: 0, landlordId: null }
    for (const id of auction.order) {
      const candidates = offers.get(id)
      const standard = chooseBotBid(candidates, auction.points, 'expert')
      const points = useModel(id) && (opening === 'bid' || opening === 'both')
        ? chooseModelBid(table, candidates, auction.points, 'expert') : standard
      changedBids += Number(points !== standard)
      if (recordBid(auction, id, points)) break
    }
  }
  let changedDraft = 0
  const players = roster.map(p => {
    const role = auction && (auction.landlordId === p.id ? 'landlord' : 'farmer')
    const options = { mode: modes[mode], role, difficulty: 'expert' }
    const candidates = offers.get(p.id)
    const baseline = chooseBotHero(candidates, options)
    const characterId = useModel(p.id) && (opening === 'hero' || opening === 'both')
      ? chooseModelHero(table, candidates, options) : baseline
    changedDraft += Number(characterId !== baseline)
    return { ...p, role, characterId }
  })
  return { players, bid: auction?.points, changedBids, changedDraft }
}

function evaluate(config) {
  const files = config.variants.flatMap(v => v.model ? [v.model] : Object.values(v.profiles || {}).map(p => p.file))
  files.push(...Object.values(config.control || {}).map(p => p.file))
  const models = new Map([...new Set(files)].map(file => [file, loadModel(file)]))
  const draft = config.draft ? JSON.parse(fs.readFileSync(config.draft, 'utf8')).table : null
  const accum = {}
  const n = config.pairs
  const plan = config.variants.flatMap(variant => modes.flatMap((name, mode) => {
    if (variant.opening === 'bid' && name !== 'landlord') return []
    if (variant.modes && !variant.modes.includes(name)) return []
    return [{ variant, mode }]
  }))
  for (let game = config.shard; game < n * plan.length; game += config.stride) {
    const { variant, mode } = plan[game % plan.length]
    const index = Math.floor(game / plan.length)
    if (config.fixture !== null && index !== config.fixture) continue
    const roster = playersFor(mode, index, config.wide ? 'all' : false, config.key)
    const profile = variant.profiles ? variant.profiles[modes[mode]] : { ...variant, file: variant.model }
    const model = models.get(profile?.file)
    const controlProfile = config.control?.[modes[mode]]
    const controlModel = models.get(controlProfile?.file)
    const row = (accum[variant.label] ||= Object.create(null))
    const results = (row[modes[mode]] ||= { pairs: 0, complete: 0, neural: 0, baseline: 0, diff: 0, sq: 0,
      changed: 0, decisions: 0, actions: 0, failures: 0, changedBids: 0, changedDraft: 0, errors: {},
      byRole: {}, byHero: {}, byWindow: {} })
    results.pairs++
    const match = []
    for (let swap = 0; swap < 2; swap++) {
      const useModel = id => (Number(id) + swap) % 2 === 0
      const setup = variant.opening ? roomSetup(roster, mode, index, config.key, useModel, draft, variant.opening) : { players: roster }
      const state = createGame({ mode: modes[mode], ...setup, seed: config.series + ':' + mode + ':' + index, simulation: true,
        ...(config.variedPacks && index % 7 === 0 ? { packs: ['core', 'storm', 'equipment', 'campus'] } :
          config.variedPacks && index % 11 === 0 ? { packs: ['core'] } : {}) })
      try {
        let decisions = 0
        let changed = 0
        let steps = 0
        const windows = {}
        for (; !state.result && steps < config.cap; steps++) {
          const id = state.pending?.playerId ?? state.turn.playerId
          const challenger = useModel(id)
          const fieldModel = challenger ? model : controlModel
          const fieldProfile = challenger ? profile : controlProfile
          const specialized = challenger ? variant.heroes : config.controlHeroes
          const characterId = specialized && state.players.find(p => p.id === id)?.characterId
          const adjustment = characterId && heroAdjustment(characterId, specialized[characterId]?.[modes[mode]], state)
          const useFieldModel = fieldModel && usesModel(state, id, fieldProfile)
          if (useFieldModel || adjustment) {
            const ranked = rankTreeOptions(state, id, K, adjustment)
            if (!ranked.base) throw new Error('无合法动作')
            let action = ranked.base
            if (useFieldModel && ranked.branches.length >= 2) {
              const decision = decideWithModel(state, id, fieldModel, fieldProfile.weight, fieldProfile.margin, ranked)
              if (challenger) {
                changed += Number(Boolean(decision.index))
                decisions++
                const window = (windows[policyWindow(state)] ||= { decisions: 0, changed: 0 })
                window.decisions++
                window.changed += Number(Boolean(decision.index))
              }
              action = decision.action
            }
            applyAction(state, id, action, { legalOptions: ranked.legal })
          } else {
            const { legal, action } = evaluateBotTurn(state, id)
            if (!action) throw new Error('无合法动作')
            applyAction(state, id, action, { legalOptions: legal })
          }
        }
        if (!state.result) throw new Error('步数上限')
        let neural = 0, baseline = 0
        const roles = {}
        const heroes = {}
        for (const p of state.players) {
          const won = state.result.side === 'draw' ? .5 : Number(state.result.winnerIds.includes(p.id))
          const policy = useModel(p.id) ? 'neural' : 'baseline'
          const side = (roles[p.role] ||= { neural: 0, baseline: 0, neuralSeats: 0, baselineSeats: 0 })
          side[policy] += won
          side[policy + 'Seats']++
          if (config.heroStats) {
            const hero = (heroes[p.characterId] ||= { neural: 0, baseline: 0, neuralSeats: 0, baselineSeats: 0 })
            hero[policy] += won
            hero[policy + 'Seats']++
          }
          if (useModel(p.id)) neural += won
          else baseline += won
        }
        match.push({ neural, baseline, changed, decisions, steps, roles, heroes, setup, windows })
      } catch (error) {
        results.failures++
        const failure = error.code || error.message
        results.errors[failure] = (results.errors[failure] || 0) + 1
        if (config.traceFailures && failure !== '步数上限') {
          parentPort.postMessage({ fault: { mode: modes[mode], fixture: index, swap, turn: state.turn.number,
            pending: state.pending?.skillId || state.pending?.kind, lineup: roster.map(p => p.characterId), stack: error.stack } })
        }
      }
    }
    if (match.length !== 2) continue
    const neural = (match[0].neural + match[1].neural) / roster.length
    const baseline = (match[0].baseline + match[1].baseline) / roster.length
    const difference = neural - baseline
    results.complete++
    results.neural += neural
    results.baseline += baseline
    results.diff += difference
    results.sq += difference ** 2
    for (const entry of match) {
      results.actions += entry.steps
      results.changed += entry.changed
      results.decisions += entry.decisions
      results.changedBids += entry.setup.changedBids || 0
      results.changedDraft += entry.setup.changedDraft || 0
      merge(results.byRole, entry.roles)
      merge(results.byWindow, entry.windows)
      if (config.heroStats) merge(results.byHero, entry.heroes)
    }
    if (config.shard === 0 && (game / config.stride) % 500 === 0) {
      parentPort.postMessage({ progress: game, rows: config.pairs * plan.length })
    }
  }
  return accum
}

function merge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number') target[key] = (target[key] || 0) + value
    else merge(target[key] ||= {}, value)
  }
}

function readProfiles(file) {
  const absolute = path.resolve(file)
  const settings = JSON.parse(fs.readFileSync(absolute, 'utf8'))
  const profiles = Object.fromEntries(Object.entries(settings.modes).map(([mode, rule]) =>
    [mode, { ...rule, file: path.resolve(path.dirname(absolute), rule.file) }]))
  return { settings, profiles, directory: path.dirname(absolute) }
}

async function main() {
  const action = process.argv[2]
  const arg = (name, fallback) => process.argv.slice(3).find(s => s.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback
  const stride = Number(arg('workers', Math.min(12, os.availableParallelism())))
  const suffix = arg('series', action === 'collect' ? 'teacher-v1' : 'calibration-v1')
  const dir = path.resolve(arg('dir', path.join(root, 'runtime', 'ai', suffix)))
  fs.mkdirSync(dir, { recursive: true })
  const config = { dir, stride, series: suffix, rate: Number(arg('rate', '.20')), explore: Number(arg('explore', '.08')),
    temperature: Number(arg('temperature', '.95')), cap: Number(arg('cap', '2300')), key: Number(arg('seed', '186753')),
    matches: Number(arg('matches', '6000')), pairs: Number(arg('pairs', '200')), model: arg('model', ''),
    compare: process.argv.includes('--compare'), horizon: Number(arg('horizon', '100')),
    draft: arg('draft', ''), variedPacks: process.argv.includes('--varied-packs'), wide: process.argv.includes('--wide'),
    heroStats: process.argv.includes('--character-stats'), traceFailures: process.argv.includes('--trace-failures'),
    fixture: arg('fixture', '') === '' ? null : Number(arg('fixture')),
    variants: process.argv.slice(3).filter(s => s.startsWith('--variant=')).map(s => {
      const [label, model, weight, margin = 0, opening, only, windows, roles] = s.slice(10).split('|')
      return { label, model: model && model !== '-' ? path.resolve(model) : null,
        weight: Number(weight), margin: Number(margin), opening, modes: only ? only.split(',') : undefined,
        windows: windows ? windows.split(',') : undefined, roles: roles ? roles.split(',') : undefined }
    }) }
  const deployment = arg('deployment', '')
  const control = arg('control', '')
  if (action === 'eval' && control) {
    const { settings, profiles } = readProfiles(control)
    config.control = profiles
    config.controlHeroes = settings.heroes
  }
  if (action === 'eval' && deployment) {
    const { settings, profiles, directory } = readProfiles(deployment)
    const opening = settings.draft ? (settings.bid ? 'both' : 'hero') : undefined
    const only = arg('only', 'both')
    if (opening && !config.draft) config.draft = path.resolve(directory, 'draft-value.json')
    if (only !== 'full') config.variants.push({ label: 'deployment-field', profiles, heroes: settings.heroes, weight: 0, margin: 0, model: null,
      modes: arg('modes', modes.join(',')).split(',') })
    if (opening && only !== 'field') config.variants.push({ label: 'deployment-full', profiles, heroes: settings.heroes, opening, weight: 0, margin: 0, model: null })
  }
  if (!['collect', 'eval'].includes(action) || !Number.isInteger(stride) || stride < 1 || !config.matches || !config.pairs ||
      action === 'eval' && (config.fixture !== null && (!Number.isInteger(config.fixture) || config.fixture < 0 || config.fixture >= config.pairs) ||
      !config.variants.length || config.variants.some(v =>
        !v.label || (!v.model && !v.opening && !v.profiles) || !Number.isFinite(v.weight) || v.weight < 0 ||
        !Number.isFinite(v.margin) || v.margin < 0 ||
        v.opening && (!['hero', 'bid', 'both'].includes(v.opening) || !config.draft)))) {
    throw new Error('用法：node scripts/tree-lab.js collect|eval --dir=... --variant=名称|权重文件|系数|门槛|开局策略')
  }
  const start = Date.now()
  const rows = await Promise.all(Array.from({ length: stride }, (_, shard) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { action, config: { ...config, shard } } })
    worker.on('message', msg => {
      if (msg.fault) {
        console.error(JSON.stringify(msg.fault))
      } else if (Object.hasOwn(msg, 'progress')) {
        if (shard < 2) console.log('进度 ' + suffix + ' · ' + msg.progress + ' · ' + msg.rows)
      } else {
        console.log('线程 ' + (shard + 1) + '/' + stride + ' 完成')
        resolve(msg)
      }
    })
    worker.on('error', reject)
    worker.on('exit', code => { if (code) reject(new Error('线程退出 ' + code)) })
  })))
  const header = { version: VERSION, state: STATE, action: ACTION, candidates: K, floats: SIZE, started: new Date(start).toISOString(),
    elapsed: (Date.now() - start) / 1000, series: suffix, key: config.key, workers: stride, cap: config.cap }
  if (action === 'collect') {
    const stats = { ...header, temperature: config.temperature, rate: config.rate, explore: config.explore, compare: config.compare, horizon: config.horizon, shards: rows }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(stats, null, 2))
    console.log(JSON.stringify({ elapsed: header.elapsed, rows: rows.reduce((n, r) => n + r.rows, 0),
      valid: rows.reduce((n, r) => n + r.finished, 0), games: config.matches }))
  } else {
    const variants = {}
    for (const row of rows) merge(variants, row)
    for (const row of Object.values(variants)) for (const v of Object.values(row)) {
      v.gain = v.diff / v.complete
      const variance = Math.max(0, (v.sq - v.complete * v.gain ** 2) / Math.max(1, v.complete - 1))
      const ci = 1.96 * Math.sqrt(variance / v.complete)
      v.interval = [v.gain - ci, v.gain + ci]
    }
    fs.writeFileSync(path.join(dir, 'arena.json'), JSON.stringify({ ...header, variedPacks: config.variedPacks, wide: config.wide, fixture: config.fixture,
      settings: config.variants, control: config.control, controlHeroes: config.controlHeroes, variants }, null, 2))
    console.log(JSON.stringify({ elapsed: header.elapsed, variants: Object.fromEntries(Object.entries(variants).map(([label, results]) => [label,
      Object.fromEntries(Object.entries(results).map(([mode, r]) => [mode, { complete: r.complete, gain: r.gain,
        interval: r.interval, overrides: r.changed, failures: r.failures }]))])) }))
  }
}

if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1 })
else parentPort.postMessage(workerData.action === 'collect' ? collect(workerData.config) : evaluate(workerData.config))

