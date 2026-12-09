'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { createGame, applyAction, getCatalog } = require('../game')
const { initialSeed } = require('../game/state')
const { evaluateTrainedBotTurn } = require('../game/trained-bots')
const { tunedHeroes } = require('../game/hero-tactics')

const catalog = getCatalog()
const heroIds = catalog.characters.map(hero => hero.id)
const modes = { duel: 2, identity: 5, teams: 4, free: 4, landlord: 3 }

function fixture(hero, mode, index, config) {
  const { series, companions } = config
  const seed = [series, hero, mode, index].join(':')
  let random = initialSeed(seed)
  const pool = heroIds.filter(id => id !== hero && !companions.includes(id))
  const fixed = [...companions]
  const seats = modes[mode]
  const focal = index % seats
  const players = Array.from({ length: seats }, (_, seat) => {
    random ^= random << 13
    random ^= random >>> 17
    random ^= random << 5
    const characterId = seat === focal ? hero : fixed.shift() || pool.splice((random >>> 0) % pool.length, 1)[0]
    return { id: String(seat), name: String(seat + 1), characterId, difficulty: 'expert', isBot: true }
  })
  const packs = index % 7 === 0 ? ['core', 'storm', 'equipment', 'campus'] : index % 11 === 0 ? ['core'] : undefined
  return { state: createGame({ mode, seed, players, packs, simulation: true }), focal: String(focal) }
}

function countDecisions(stats, eligible, selected) {
  for (const skillId of eligible) {
    const row = (stats[skillId] ||= { windows: 0, uses: 0 })
    row.windows++
    row.uses += Number(selected === skillId)
  }
}

function playMatch(state, focal, hero, blend, cap) {
  const skills = {}
  const own = hero + ':'
  let trace = 2166136261
  let step = 0
  for (; !state.result && step < cap; step++) {
    const actor = state.pending?.playerId ?? state.turn.playerId
    const acting = actor === focal
    const { legal, action } = evaluateTrainedBotTurn(state, actor, acting ? blend : 0)
    if (!action) throw new Error('无合法动作')
    if (acting) {
      const eligible = new Set(legal.map(option => option.skillId).filter(id => id?.startsWith(own)))
      countDecisions(skills, eligible, action.skillId)
      for (const character of JSON.stringify(action)) trace = Math.imul(trace ^ character.charCodeAt(0), 16777619)
    }
    applyAction(state, actor, action, { legalOptions: legal })
  }
  if (!state.result) throw new Error('步数上限')
  const player = state.players.find(p => p.id === focal)
  return {
    delta: state.result.side === 'draw' ? .5 : Number(state.result.winnerIds.includes(focal)),
    trace, skills, role: player.role,
  }
}

function tally() {
  return { pairs: 0, base: 0, tuned: 0, delta: 0, squared: 0, changed: 0, errors: {}, baselineSkills: {}, tunedSkills: {}, roles: {} }
}

function merge(destination, source) {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number') destination[key] = (destination[key] || 0) + value
    else merge(destination[key] ||= {}, value)
  }
}

function addPair(stats, base, tuned) {
  const diff = tuned.delta - base.delta
  stats.pairs++
  stats.base += base.delta
  stats.tuned += tuned.delta
  stats.delta += diff
  stats.squared += diff ** 2
  stats.changed += Number(base.trace !== tuned.trace)
  const band = (stats.roles[base.role] ||= { pairs: 0, base: 0, tuned: 0, delta: 0, squared: 0 })
  band.pairs++
  band.base += base.delta
  band.tuned += tuned.delta
  band.delta += diff
  band.squared += diff ** 2
  merge(stats.baselineSkills, base.skills)
  merge(stats.tunedSkills, tuned.skills)
}

function sample(config, shard) {
  const batch = {}
  for (let task = shard; task < config.schedule.length * config.pairs; task += config.workers) {
    const spec = config.schedule[Math.floor(task / config.pairs)]
    const index = task % config.pairs
    const { hero, mode, alternatives } = spec
    const { state, focal } = fixture(hero, mode, index, config)
    const results = ((batch[hero] ||= {})[mode] ||= {})
    let base
    for (const blend of alternatives) {
      const stats = (results[blend] ||= tally())
      try {
        base ||= playMatch(structuredClone(state), focal, hero, 0, config.cap)
        const specialization = config.recipe ? { blend, recipe: config.recipe } : blend
        const tuned = playMatch(structuredClone(state), focal, hero, specialization, config.cap)
        addPair(stats, base, tuned)
      } catch (error) {
        const reason = error.code || error.message
        stats.errors[reason] = (stats.errors[reason] || 0) + 1
        if (reason !== '步数上限') parentPort.postMessage({ fault: { hero, mode, index, blend, reason, stack: error.stack } })
      }
    }
    if (shard === 0 && task % (config.workers * 250) === 0) parentPort.postMessage({ progress: task })
  }
  return batch
}

function summarize(stats) {
  if (!stats.pairs) return
  stats.gain = stats.delta / stats.pairs
  const variance = Math.max(0, (stats.squared - stats.pairs * stats.gain ** 2) / Math.max(1, stats.pairs - 1))
  stats.se = Math.sqrt(variance / stats.pairs)
  stats.interval = [stats.gain - 1.96 * stats.se, stats.gain + 1.96 * stats.se]
}

async function main() {
  const arg = (name, fallback) => process.argv.find(s => s.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback
  const workers = Number(arg('workers', Math.min(14, os.availableParallelism())))
  const pairs = Number(arg('pairs', 320))
  const cap = Number(arg('cap', 2400))
  const series = arg('series', 'hero-calibration')
  const heroes = arg('heroes', tunedHeroes.join(',')).split(',')
  const selectedModes = arg('modes', Object.keys(modes).join(',')).split(',')
  const alternatives = arg('blends', '.65,1').split(',').map(Number)
  const selectionFile = arg('selection', '')
  const recipe = arg('recipe', '')
  const companions = arg('companions', '').split(',').filter(Boolean)
  const selection = selectionFile && JSON.parse(fs.readFileSync(selectionFile, 'utf8'))
  const schedule = heroes.flatMap(hero => selectedModes.map(mode => ({
    hero, mode, alternatives: selection ? [selection[hero]?.[mode]].filter(Boolean) : alternatives,
  }))).filter(item => item.alternatives.length)
  if (![workers, pairs, cap].every(n => Number.isInteger(n) && n > 0) || !schedule.length ||
      recipe && (recipe !== 'phys-cycle' || heroes.some(hero => hero !== 'hero_073')) ||
      new Set(companions).size !== companions.length || companions.some(id => !heroIds.includes(id) || heroes.includes(id)) ||
      selectedModes.some(mode => companions.length >= modes[mode]) ||
      schedule.some(s => !tunedHeroes.includes(s.hero) || !modes[s.mode] || s.alternatives.some(n => !(n > 0 && n <= 1)))) {
    throw new Error('用法：node scripts/hero-tuning.js --pairs=320 --workers=14 --series=hero-calibration')
  }
  const config = { workers, pairs, cap, series, schedule, recipe, companions }
  const started = Date.now()
  const parts = await Promise.all(Array.from({ length: workers }, (_, shard) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { config, shard } })
    worker.on('message', msg => {
      if (msg.fault) console.error(JSON.stringify(msg.fault))
      else if (Object.hasOwn(msg, 'progress')) console.log('进度 ' + series + ' · ' + msg.progress + '/' + schedule.length * pairs)
      else resolve(msg)
    })
    worker.on('error', reject)
    worker.on('exit', code => { if (code) reject(new Error('线程退出 ' + code)) })
  })))
  const results = {}
  for (const part of parts) merge(results, part)
  for (const rows of Object.values(results)) {
    for (const byBlend of Object.values(rows)) {
      for (const stats of Object.values(byBlend)) {
        summarize(stats)
        for (const role of Object.values(stats.roles)) summarize(role)
      }
    }
  }
  const target = path.resolve(arg('output', path.join('runtime', 'ai', series + '.json')))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify({ ...config, elapsed: (Date.now() - started) / 1000, results }, null, 2) + '\n')
  console.log('已写入 ' + target)
}

if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1 })
else parentPort.postMessage(sample(workerData.config, workerData.shard))
