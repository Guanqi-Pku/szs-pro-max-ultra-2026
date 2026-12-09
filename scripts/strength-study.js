
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { availableParallelism } = require('node:os')
const { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { join } = require('node:path')
const { createGame, applyAction, getCatalog } = require('../game')

const { evaluateBotTurn } = require('../game/bots')

const root = join(__dirname, '..')
const modes = { duel: 2, identity: 5, teams: 4, free: 4, landlord: 3 }
const difficulties = ['easy', 'normal', 'hard', 'expert']
const { characters, packs } = getCatalog()
const defaultPacks = packs.filter(pack => pack.default).map(pack => pack.id)

function randomFor(seed) {
  let state = (seed * 2654435761) | 1
  return n => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) % n
  }
}

function lineup(mode, index) {
  const size = modes[mode]
  const random = randomFor(index + 374761393 + Object.keys(modes).indexOf(mode) * 741101)
  const picked = new Set()
  const anchor = index % characters.length
  picked.add(anchor)
  while (picked.size < size) picked.add(random(characters.length))
  const ids = [...picked]
  // Balance the focal character across seats within each mode independent of the other chosen characters.
  const focal = Math.floor(index / characters.length) % size
  ;[ids[focal], ids[0]] = [ids[0], ids[focal]]
  return ids.map((hero, seat) => ({
    id: String(seat), name: String(seat + 1), characterId: characters[hero].id, isBot: true,
    difficulty: difficulties[(seat === focal ? Math.floor(index / (characters.length * size)) : random(4)) % 4],
  }))
}

function counter() { return { n: 0, wins: 0, alive: 0, damage: 0, taken: 0, skills: 0 } }

function eventsSince(state, last, stats) {
  let i = state.log.length - 1
  if (state.log[i]?.id === last) return last
  while (i >= 0 && state.log[i].id > last) {
    const event = state.log[i--]
    if (event.type !== 'damage' || !event.amount) continue
    if (stats[event.actorId]) stats[event.actorId].damage += event.amount
    if (stats[event.targetId]) stats[event.targetId].taken += event.amount
  }
  return state.lastLogId
}

function oneMatch(mode, index, cap) {
  const players = lineup(mode, index)
  const seed = 'study-v3:' + mode + ':' + index
  const stats = players.map(counter)
  let state
  let actions = 0
  let last = 0
  let moved
  try {
    state = createGame({ mode, players, packs: defaultPacks, seed, simulation: true })
    last = eventsSince(state, last, stats)
    while (!state.result && actions < cap) {
      const id = state.pending?.playerId ?? state.turn.playerId
      const { action, legal } = evaluateBotTurn(state, id)
      if (!action) return { failure: '无合法行动', seed, players, actions, pending: state.pending }
      moved = [id, action]
      if (action.type === 'skill' || action.skillId) stats[id].skills++
      applyAction(state, id, action, { legalOptions: legal })
      last = eventsSince(state, last, stats)
      actions++
    }
    if (!state.result) return { failure: '步数上限', seed, players, actions, pending: state.pending, turn: state.turn, moved }
    return { state, stats, actions }
  } catch (error) {
    return { failure: error.stack.split('\n').slice(0, 5).join('\n'), seed, players, actions, pending: state?.pending, moved }
  }
}

function add(table, key, sample, won, alive) {
  const value = table[key] ||= counter()
  value.n++
  value.wins += Number(won)
  value.alive += Number(alive)
  value.damage += sample.damage
  value.taken += sample.taken
  value.skills += sample.skills
}

function crunch({ mode, quota, shard, stride, cap, every }) {
  const batch = { mode, completed: 0, attempts: 0, actions: 0, turns: 0, sides: {}, overall: {}, tiers: {}, roles: {}, byHero: {},
    byHeroRole: {}, byHeroTier: {}, pairs: {}, failureCounts: {}, samples: [] }
  for (let n = 0; batch.completed < quota && n < quota + Math.max(100, Math.ceil(quota / 20)); n++) {
    const index = shard + n * stride
    const result = oneMatch(mode, index, cap)
    batch.attempts++
    if (result.failure) {
      const reason = result.failure.split('\n')[0]
      batch.failureCounts[reason] = (batch.failureCounts[reason] || 0) + 1
      if (batch.samples.length < 6) batch.samples.push(result)
      continue
    }
    const { state, stats, actions } = result
    batch.completed++
    batch.actions += actions
    batch.turns += state.turn.number
    batch.sides[state.result.side] = (batch.sides[state.result.side] || 0) + 1
    for (const participant of state.players) {
      const { characterId: hero, role, difficulty: tier } = participant
      const won = state.result.winnerIds.includes(participant.id)
      const alive = participant.alive && !participant.flags.ghost
      add(batch.overall, 'all', stats[participant.id], won, alive)
      add(batch.tiers, tier, stats[participant.id], won, alive)
      add(batch.roles, role, stats[participant.id], won, alive)
      add(batch.byHero, hero, stats[participant.id], won, alive)
      add(batch.byHeroRole, hero + ':' + role, stats[participant.id], won, alive)
      add(batch.byHeroTier, hero + ':' + tier, stats[participant.id], won, alive)
    }
    if (mode === 'duel') {
      const [first, second] = state.players
      const [left, right] = [first, second].sort((a, b) => a.characterId.localeCompare(b.characterId))
      add(batch.pairs, left.characterId + ':' + right.characterId, stats[left.id], state.result.winnerIds.includes(left.id), left.alive)
    }
    if (batch.completed % every === 0) parentPort.postMessage({ progress: batch.completed, mode, shard })
  }
  return batch
}

function fingerprint() {
  const hash = createHash('sha256')
  for (const folder of ['data', 'game']) for (const file of readdirSync(join(root, folder)).sort()) {
    if (!/\.(js|csv)$/.test(file)) continue
    hash.update(folder + '/' + file + '\n').update(readFileSync(join(root, folder, file)))
  }
  return hash.digest('hex')
}

function merge(destination, source) {
  for (const [key, value] of Object.entries(source)) {
    if (key === 'mode') destination.mode = value
    else if (Array.isArray(value)) destination[key] = [...(destination[key] || []), ...value].slice(0, 30)
    else if (typeof value === 'object') merge(destination[key] ||= {}, value)
    else destination[key] = (destination[key] || 0) + value
  }
}

async function main() {
  const option = (name, fallback) => process.argv.find(arg => arg.startsWith('--' + name + '='))?.split('=')[1] || fallback
  const games = Number(option('games', 50001))
  const cores = Number(option('workers', Math.min(16, Math.max(1, availableParallelism() - 1))))
  const cap = Number(option('cap', 2500))
  const selected = String(option('mode', Object.keys(modes).join(','))).split(',')
  if (![games, cores, cap].every(n => Number.isInteger(n) && n > 0) || selected.some(mode => !modes[mode])) {
    throw new Error('用法：node scripts/strength-study.js --games=50001 --workers=12 --mode=duel,identity,teams,free,landlord')
  }
  const destination = join(root, 'reports')
  mkdirSync(destination, { recursive: true })
  const tasks = []
  const stride = Math.max(1, Math.min(games, Math.ceil(cores / selected.length) * 2))
  for (const mode of selected) {
    for (let shard = 0; shard < stride; shard++) {
      tasks.push({ mode, shard, stride, cap, quota: Math.floor((games + stride - shard - 1) / stride), every: 1000 })
    }
  }
  // Start workers for all selected modes so throughput and anomalies are visible early.
  tasks.sort((a, b) => a.shard - b.shard)
  const ruleSource = fingerprint()
  const summary = { tool: 'strength-study-v3', ruleSource, gamesPerMode: games, cap, workers: cores, packs: defaultPacks,
    characters: characters.map(({ id, name, nation, initialHp }) => ({ id, name, nation, initialHp })), modes: {} }
  const started = Date.now()
  async function work() {
    while (tasks.length) {
      const task = tasks.shift()
      const data = await new Promise((resolve, reject) => {
        const worker = new Worker(__filename, { workerData: task })
        worker.on('message', event => {
          if (event.progress) {
            if (!process.env.SZS_STUDY_QUIET) console.log(event.mode, event.shard, event.progress)
          } else resolve(event)
        })
        worker.on('error', reject)
        worker.on('exit', code => { if (code) reject(new Error('统计进程退出：' + code)) })
      })
      merge(summary.modes[task.mode] ||= {}, data)
      console.log(task.mode + ' 已归档 ' + summary.modes[task.mode].completed + '/' + games + ' 局')
    }
  }
  await Promise.all(Array.from({ length: Math.min(cores, tasks.length) }, work))
  if (fingerprint() !== ruleSource) throw new Error('统计期间规则有变化，请在固定规则版本重新执行。')
  summary.elapsedSeconds = Math.round((Date.now() - started) / 1000)
  summary.generatedAt = new Date().toISOString()
  const complete = selected.every(mode => summary.modes[mode].completed === games)
  const filename = games < 50001 || !complete || selected.length !== Object.keys(modes).length ? 'strength-study-check.json' : 'strength-study.json'
  writeFileSync(join(destination, filename), JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify({ elapsedSeconds: summary.elapsedSeconds, filename, modes: Object.fromEntries(Object.entries(summary.modes)
    .map(([mode, batch]) => [mode, { completed: batch.completed, attempts: batch.attempts, actions: batch.actions, failures: batch.failureCounts }])) }))
  if (!complete) process.exitCode = 1
}

if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1 })
else parentPort.postMessage(crunch(workerData))

