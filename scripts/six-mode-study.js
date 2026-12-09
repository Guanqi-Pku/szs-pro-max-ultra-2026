'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { createGame, applyAction, getCatalog, chooseDoubleTeamLineup, chooseTrainedBotHero, chooseTrainedBotBid } = require('../game')
const { evaluateTrainedBotTurn, getDeployment } = require('../game/trained-bots')
const { initialSeed } = require('../game/state')
const { doubleTeamAssignments } = require('../game/double-team')
const { recordBid } = require('../game/auction')

const root = path.resolve(__dirname, '..')
const { characters, packs } = getCatalog()
const defaultPacks = packs.filter(pack => pack.default).map(pack => pack.id)
const heroIndex = new Map(characters.map((hero, index) => [hero.id, index]))
const studyModes = {
  duel: { name: '一对一', mode: 'duel', seats: 2 },
  identity5: { name: '五人身份', mode: 'identity', seats: 5 },
  identity8: { name: '八人身份', mode: 'identity', seats: 8 },
  double2: { name: '双命 2v2', mode: 'doubleTeams', seats: 4, double: true },
  double3: { name: '双命 3v3', mode: 'doubleTeams', seats: 6, double: true },
  landlord: { name: '斗地主', mode: 'landlord', seats: 3 },
}

function seedRandom(seed) {
  let n = initialSeed(seed)
  return bound => {
    n ^= n << 13
    n ^= n >>> 17
    n ^= n << 5
    return Math.floor((n >>> 0) / 0x100000000 * bound)
  }
}

function lineup(spec, seed, drafted) {
  const random = seedRandom(seed + ':lineup')
  const roster = characters.map(character => character.id)
  const take = () => {
    const index = random(roster.length)
    const hero = roster[index]
    const last = roster.pop()
    if (index < roster.length) roster[index] = last
    return hero
  }
  // Offer pools are disjoint. Balanced-roster matches draw the exact number of characters entering each seat.
  const count = drafted ? spec.double ? 5 : 3 : spec.double ? 2 : 1
  const offers = Array.from({ length: spec.seats }, () => Array.from({ length: count }, take))
  const duties = spec.double ? doubleTeamAssignments(spec.seats, seed + ':duties') : null
  let auction
  if (drafted && spec.mode === 'landlord') {
    const first = random(spec.seats)
    const order = Array.from({ length: spec.seats }, (_, offset) => String((first + offset) % spec.seats))
    auction = { order, calls: [], points: 0, landlordId: null }
    for (const id of order) {
      if (recordBid(auction, id, chooseTrainedBotBid(offers[Number(id)], auction.points, 'expert'))) break
    }
  }
  const players = offers.map((candidates, index) => {
    const id = String(index)
    const player = { id, name: id, difficulty: 'expert', isBot: true }
    if (spec.double) {
      const order = drafted ? chooseDoubleTeamLineup(candidates, { ...duties[index], difficulty: 'expert' }) : candidates
      return { ...player, ...duties[index], lineup: order, characterId: order[0] }
    }
    const role = auction ? id === auction.landlordId ? 'landlord' : 'farmer' : undefined
    const characterId = drafted ? chooseTrainedBotHero(candidates, { mode: spec.mode, role, difficulty: 'expert' }) : candidates[0]
    return { ...player, role, characterId }
  })
  return { players, bid: auction?.points, offers: drafted ? offers : undefined }
}

function measure(spec, seed, drafted, limit) {
  const { players, bid, offers } = lineup(spec, seed, drafted)
  let state, moved
  let steps = 0
  let seen = 0
  const activity = players.map(() => ({ life: 0, damage: [0, 0], actions: [0, 0], skills: [0, 0] }))
  try {
    state = createGame({ mode: spec.mode, players, packs: defaultPacks, seed, bid, simulation: true })
    function record() {
      let start = state.log.length
      while (start && state.log[start - 1].id > seen) start--
      for (let i = start; i < state.log.length; i++) {
        const event = state.log[i]
        if (event.type === 'lifeChange') activity[event.targetId].life = 1
        else if (event.type === 'damage' && activity[event.actorId]) activity[event.actorId].damage[activity[event.actorId].life] += event.amount || 0
      }
      seen = state.lastLogId
    }
    record()
    while (!state.result && steps < limit) {
      const id = state.pending?.playerId ?? state.turn.playerId
      const { legal, action } = evaluateTrainedBotTurn(state, id)
      if (!action) throw new Error('无合法行动')
      moved = [id, action]
      const sample = activity[id]
      sample.actions[sample.life]++
      if (action.type === 'skill' || action.skillId) sample.skills[sample.life]++
      applyAction(state, id, action, { legalOptions: legal })
      record()
      steps++
    }
    if (!state.result) throw new Error('步数上限')
    const first = Number(state.firstPlayerId)
    const entries = state.players.map((entry, index) => {
      const order = entry.lineup || [entry.characterId]
      const sample = activity[index]
      return [entry.role, entry.team, (index + players.length - first) % players.length,
        state.result.side === 'draw' ? .5 : Number(state.result.winnerIds.includes(entry.id)),
        entry.life || 1, Number(entry.alive && !entry.flags.ghost), order.map(id => heroIndex.get(id)),
        sample.damage, sample.actions, sample.skills]
    })
    return { entries, steps, turns: state.turn.number, side: state.result.side,
      ...(offers ? { offers: offers.map(pool => pool.map(id => heroIndex.get(id))) } : {}) }
  } catch (error) {
    return { failure: error.message, stack: error.stack.split('\n').slice(0, 6), seed, steps, moved,
      turn: state?.turn?.number, pending: state?.pending?.skillId || state?.pending?.kind, players }
  }
}

function runShard(task) {
  const counters = { key: task.key, shard: task.shard, sampled: 0, drafted: 0, attempts: 0, actions: 0, turns: 0,
    failureCounts: {}, failures: [], sides: {} }
  const fd = fs.openSync(task.filename + '.part', 'w')
  let rows = []
  function flush() {
    if (rows.length) fs.writeFileSync(fd, rows.join('\n') + '\n')
    rows = []
  }
  const spec = studyModes[task.key]
  try {
    for (const [type, target] of [['sampled', task.samples], ['drafted', task.drafts]]) {
      let attempt = 0
      for (; counters[type] < target && attempt < target + Math.max(100, Math.ceil(target * .12)); attempt++) {
        const index = task.shard + attempt * task.shards
        const seed = [task.series, task.key, type, index].join(':')
        const result = measure(spec, seed, type === 'drafted', task.cap)
        counters.attempts++
        if (result.failure) {
          counters.failureCounts[result.failure] = (counters.failureCounts[result.failure] || 0) + 1
          if (result.failure !== '步数上限' && counters.failures.length < 8) parentPort.postMessage({ fault: result })
          if (counters.failures.length < 12) counters.failures.push(result)
          continue
        }
        counters[type]++
        counters.actions += result.steps
        counters.turns += result.turns
        counters.sides[result.side] = (counters.sides[result.side] || 0) + 1
        rows.push(JSON.stringify([index, result.entries, result.steps, result.turns, result.side, result.offers ?? null]))
        if (rows.length >= 192) flush()
        if ((counters.sampled + counters.drafted) % 1000 === 0) parentPort.postMessage({
          progress: { key: task.key, shard: task.shard, complete: counters.sampled + counters.drafted },
        })
      }
    }
    flush()
  } finally {
    fs.closeSync(fd)
  }
  if (counters.sampled !== task.samples || counters.drafted !== task.drafts) throw new Error('试验未达到完成局配额。')
  fs.renameSync(task.filename + '.part', task.filename)
  return counters
}

function fingerprint() {
  const sha = createHash('sha256')
  for (const folder of ['data', 'game', 'models/decision-tree']) {
    for (const name of fs.readdirSync(path.join(root, folder)).sort()) {
      if (!/\.(js|json|csv)$/.test(name)) continue
      sha.update(folder + '/' + name + '\n').update(fs.readFileSync(path.join(root, folder, name)))
    }
  }
  return sha.update(fs.readFileSync(__filename)).digest('hex')
}

async function main() {
  const arg = (name, fallback) => process.argv.find(value => value.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback
  const games = Number(arg('games', 100001))
  const drafts = Number(arg('drafts', 2000))
  const workers = Number(arg('workers', Math.min(20, os.availableParallelism())))
  const cap = Number(arg('cap', 4000))
  const shards = Number(arg('shards', Math.min(16, games)))
  const series = arg('series', 'double-life-six-v1')
  const chosen = arg('mode', Object.keys(studyModes).join(',')).split(',')
  if (![games, workers, cap, shards].every(value => Number.isSafeInteger(value) && value > 0) ||
      !Number.isSafeInteger(drafts) || drafts < 0 || chosen.some(key => !Object.hasOwn(studyModes, key)) || !getDeployment().enabled) {
    throw new Error('需要有效的模式、对局数量以及已启用的大师模型。')
  }
  const dir = path.resolve(arg('dir', path.join(root, 'runtime', 'six-mode-study', series)))
  fs.mkdirSync(dir, { recursive: true })
  const metadata = { version: 1, fingerprint: fingerprint(), games, drafts, shards, series, cap, packs: defaultPacks,
    modes: Object.fromEntries(chosen.map(key => [key, studyModes[key]])),
    heroes: characters.map(({ id, name, initialHp, maxHp }) => ({ id, name, initialHp, maxHp })) }
  const manifest = path.join(dir, 'manifest.json')
  const spec = JSON.stringify(metadata)
  if (fs.existsSync(manifest) && fs.readFileSync(manifest, 'utf8') !== spec) {
    throw new Error('此结果目录属于另一套参数或规则，请指定新目录。')
  }
  fs.writeFileSync(manifest, spec)
  const tasks = Array.from({ length: shards }, (_, shard) => chosen.map(key => ({
    key, shard, shards, series, cap,
    samples: Math.floor((games + shards - shard - 1) / shards),
    drafts: Math.floor((drafts + shards - shard - 1) / shards),
    filename: path.join(dir, key + '-' + shard + '.ndjson'),
  }))).flat()
  const results = []
  const started = Date.now()
  async function doWork() {
    while (tasks.length) {
      const task = tasks.shift()
      const checkpoint = task.filename + '.json'
      let result
      if (fs.existsSync(checkpoint) && fs.existsSync(task.filename)) {
        result = JSON.parse(fs.readFileSync(checkpoint, 'utf8'))
      } else {
        result = await new Promise((resolve, reject) => {
          const worker = new Worker(__filename, { workerData: task })
          worker.on('message', msg => {
            if (msg.progress) console.log(JSON.stringify(msg.progress))
            else if (msg.fault) console.error(JSON.stringify({ key: task.key, ...msg.fault }))
            else resolve(msg)
          })
          worker.on('error', reject)
          worker.on('exit', code => { if (code) reject(new Error('统计线程退出 ' + code)) })
        })
        fs.writeFileSync(checkpoint, JSON.stringify(result))
      }
      results.push(result)
      console.log(task.key + ' 已归档 ' + results.filter(r => r.key === task.key).reduce((n, row) => n + row.sampled + row.drafted, 0))
    }
  }
  await Promise.all(Array.from({ length: workers }, doWork))
  if (fingerprint() !== metadata.fingerprint) throw new Error('试验期间规则或陪练权重已变动。')
  const archive = { ...metadata, elapsedSeconds: (Date.now() - started) / 1000, results }
  fs.writeFileSync(path.join(dir, 'complete.json'), JSON.stringify(archive, null, 2))
  console.log('已完成 ' + results.reduce((n, row) => n + row.sampled + row.drafted, 0) + ' 局')
}

if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1 })
else parentPort.postMessage(runShard(workerData))
