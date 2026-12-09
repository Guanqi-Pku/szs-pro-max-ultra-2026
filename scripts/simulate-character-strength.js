const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const engineRoot = process.env.SZS_ANALYSIS_ENGINE_ROOT || path.join(__dirname, '..')
const { createGame, getCatalog, chooseBotAction, applyAction } = require(path.join(engineRoot, 'game'))
const { calibrateDraft, draftFixtures, draftLineup } = require('./study-draft')

const modeNames = { identity: '5 人身份', duel: '1v1', teams: '2v2 组队' }
const roleSlots = ['lord', 'guard', 'rebel', 'rebel', 'renegade']
const catalog = getCatalog()
const characters = catalog.characters.map(({ id, name, nation, initialHp, maxHp }) => ({ id, name, nation, initialHp, maxHp }))
const packs = catalog.packs.filter(pack => pack.default).map(pack => pack.id)
const tierNames = { hard: '进阶', expert: '大师', mixed: '大师与进阶混合' }

function rulesDigest(root = engineRoot) {
  const hash = createHash('sha256')
  for (const folder of ['game', 'data']) {
    const directory = path.join(root, folder)
    for (const file of fs.readdirSync(directory).sort()) {
      if (!/\.(js|csv)$/.test(file)) continue
      hash.update(folder + '/' + file + '\n').update(fs.readFileSync(path.join(directory, file))).update('\n')
    }
  }
  return hash.digest('hex')
}

function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function shuffle(items, random) {
  for (let index = items.length - 1; index > 0; index--) {
    const next = Math.floor(random() * (index + 1))
    ;[items[index], items[next]] = [items[next], items[index]]
  }
  return items
}

function generateSchedule(quick, comparison, difficulty, large, draft, validate) {
  const random = seededRandom(486521390)
  const indices = characters.map((_, index) => index)
  if (draft) return draftFixtures(indices, random, shuffle, quick).map((fixture, id) => ({ ...fixture, id }))
  const fixtures = []
  for (const first of indices) {
    for (let second = first + 1; second < indices.length; second++) {
      if (quick && second !== first + 1) continue
      if (validate && Math.min(second - first, indices.length - second + first) > 12) continue
      fixtures.push({ mode: 'duel', lineup: [first, second], copies: large ? 38 : quick && difficulty !== 'mixed' ? 2 : 4 })
    }
  }
  for (const [mode, seats, batches] of [['teams', 4, 40], ['identity', 5, 32]]) {
    const batchCount = large ? (mode === 'teams' ? 352 : 282) : validate ? 5
      : quick ? 2 : difficulty === 'mixed' ? 8 : comparison ? (mode === 'teams' ? 20 : 16) : batches
    for (let batch = 0; batch < batchCount; batch++) {
      const ring = shuffle([...indices], random)
      const offsets = shuffle([...indices], random).slice(0, seats)
      for (const start of indices) {
        const lineup = offsets.map(offset => ring[(start + offset) % ring.length])
        fixtures.push({
          mode, lineup, copies: seats * (difficulty === 'mixed' ? 2 : 1),
          ...(mode === 'identity' ? { order: shuffle([0, 1, 2, 3, 4], random) } : {}),
        })
      }
    }
  }
  return fixtures.map((fixture, id) => ({ id, ...fixture }))
}

function lineupFor(fixture, variant, difficulty) {
  const rotation = variant % fixture.lineup.length
  const polarity = Number(variant >= fixture.lineup.length)
  return fixture.lineup.map((_, seat) => {
    const character = fixture.mode === 'identity'
      ? fixture.lineup[seat] : fixture.lineup[(seat + rotation) % fixture.lineup.length]
    const role = fixture.mode === 'identity' ? roleSlots[(fixture.order[seat] + rotation) % roleSlots.length] : undefined
    const level = difficulty === 'mixed' ? (seat % 2 === polarity ? 'expert' : 'hard') : difficulty
    return { character, id: String(seat), name: String(seat + 1), characterId: characters[character].id,
      difficulty: level, isBot: true, role }
  })
}

function collectEvents(state, stats, lastImpact, cursor) {
  const count = state.lastLogId - cursor
  if (count > state.log.length) throw new Error('单步战报超过了保留长度，无法完整统计。')
  for (let index = state.log.length - count; index < state.log.length; index++) {
    const entry = state.log[index]
    const actor = entry.actorId == null ? null : stats[entry.actorId]
    const target = entry.targetId == null ? null : stats[entry.targetId]
    if (entry.type === 'turn' && entry.message.startsWith('轮到 ') && actor) actor.turns++
    if (entry.type === 'healthLoss' && entry.amount > 0 && target) {
      target.healthLoss += entry.amount
      lastImpact[entry.targetId] = entry.actorId
    }
    if (entry.type === 'damage' && entry.amount > 0 && target) {
      target.taken += entry.amount
      if (actor) actor.dealt += entry.amount
      else target.unattributed += entry.amount
      lastImpact[entry.targetId] = entry.actorId
    }
    if (entry.type === 'death' && target) {
      target.deaths++
      const sourceId = entry.actorId === entry.targetId && entry.message.includes('以大傻继续游戏')
        ? lastImpact[entry.targetId] : entry.actorId
      if (sourceId != null && sourceId !== entry.targetId && stats[sourceId]) stats[sourceId].kills++
    }
  }
  return state.lastLogId
}

function runGame(fixture, variant, maxActions, difficulty, draftProfile, alternateBot) {
  const { mode, id } = fixture
  const draft = fixture.draft ? draftLineup(fixture, variant, draftProfile,
    seededRandom(Math.imul(id + 1, 104729) ^ Math.imul(variant + 17, 12582917)), shuffle) : null
  const seed = draft ? `draft-v1:${mode}:${id}:${variant}`
    : `strength-v1:${mode}:${id}:${mode === 'duel' && difficulty !== 'mixed' ? Math.floor(variant / 2) : 0}`
  const lineup = draft ? draft.lineup.map((character, seat) => ({
    character, id: String(seat), name: String(seat + 1), characterId: characters[character].id,
    difficulty: fixture.tier, isBot: true,
  })) : lineupFor(fixture, variant, difficulty)
  if (alternateBot) {
    for (const player of lineup) {
      player.policy = player.difficulty === 'expert' ? 'reviewed' : 'upstream'
      player.difficulty = 'expert'
    }
  }
  const stats = lineup.map(() => ({
    dealt: 0, taken: 0, healthLoss: 0, unattributed: 0, kills: 0, deaths: 0, turns: 0, activeSkillActions: 0,
  }))
  const lastImpact = Array(lineup.length).fill(null)
  const drawInfo = { id, variant, mode, seed }
  let state
  let actions = 0
  let cursor = 0
  let status = 'ok'
  let message
  let initialRoles
  try {
    state = createGame({ players: lineup, mode, packs, seed })
    initialRoles = lineup.map(player => state.players.find(entry => entry.id === player.id).role)
    cursor = collectEvents(state, stats, lastImpact, cursor)
    while (!state.result && actions < maxActions) {
      const playerId = state.pending?.playerId ?? state.turn.playerId
      const actor = Number(playerId)
      const action = alternateBot && lineup[actor]?.policy === 'reviewed' ? alternateBot(state, playerId)
        : chooseBotAction(state, playerId)
      if (!action) {
        status = 'stalled'
        message = `无可用陪练操作：${state.pending?.kind || state.turn.phase}`
        break
      }
      applyAction(state, playerId, action)
      if (action.type === 'skill' || action.skillId) stats[playerId].activeSkillActions++
      actions++
      cursor = collectEvents(state, stats, lastImpact, cursor)
    }
    if (status === 'ok' && !state.result) status = 'limit'
    if (status === 'ok') {
      const ownTurns = stats.reduce((sum, player) => sum + player.turns, 0)
      const damageBalance = stats.reduce((sum, player) => sum + player.taken - player.dealt - player.unattributed, 0)
      if (ownTurns !== state.turn.number || damageBalance !== 0) throw new Error('回合或伤害事件统计不平衡。')
    }
  } catch (error) {
    status = 'error'
    message = error.stack?.split('\n').slice(0, 4).join('\n') || error.message
  }
  const lordSeat = initialRoles?.indexOf('lord') ?? lineup.findIndex(player => player.role === 'lord')
  return {
    ...drawInfo, status, message, actions, turns: state?.turn.number || 0, result: state?.result?.side || null,
    ...(draft ? { draft: draft.choices } : {}),
    players: lineup.map((player, seat) => ({
      hero: player.character, seat,
      slot: mode === 'identity' ? (seat - lordSeat + lineup.length) % lineup.length : seat,
      role: initialRoles?.[seat] || player.role ||
        (mode === 'duel' ? 'fighter' : seat % 2 === 0 ? 'red' : 'blue'),
      difficulty: player.difficulty,
      policy: player.policy,
      won: Boolean(state?.result?.winnerIds.includes(player.id)),
      ...stats[seat],
    })),
  }
}

function simulate() {
  const quick = process.argv.includes('--quick')
  const large = process.argv.includes('--large')
  const draft = process.argv.includes('--draft')
  const validate = process.argv.includes('--validate-review')
  const tierArg = process.argv.find(arg => arg.startsWith('--tier='))
  const difficulty = validate ? 'mixed' : tierArg ? tierArg.slice('--tier='.length) : 'hard'
  if (!Object.hasOwn(tierNames, difficulty)) throw new Error('档位须为 hard、expert 或 mixed。')
  if (large && (quick || difficulty === 'mixed')) throw new Error('大规模匹配使用单一陪练档位。')
  if ([large, draft, validate].filter(Boolean).length > 1) throw new Error('匹配、选将和陪练修订对照分别执行。')
  const comparison = Boolean(tierArg)
  const extend = process.argv.includes('--extend')
  const maxActions = Number(process.env.SZS_ANALYSIS_ACTION_LIMIT || (extend ? 8000 : 2500))
  const defaultWorkers = Math.min(os.availableParallelism() - 1, 24, Math.floor(os.freemem() / (256 * 1024 * 1024)))
  const workersCount = Math.max(1, Number(process.env.SZS_ANALYSIS_WORKERS || defaultWorkers))
  if (!Number.isInteger(workersCount) || !Number.isInteger(maxActions) || maxActions < 1) throw new Error('进程数和操作上限须为正整数。')
  const prefix = large ? 'large-' : quick ? 'quick-' : ''
  const filename = draft ? prefix + 'draft-matches' : validate ? prefix + 'review-matches'
    : prefix + 'matches' + (comparison ? '-' + difficulty : '')
  const output = path.join(__dirname, '../runtime/character-strength', filename + '.ndjson')
  fs.mkdirSync(path.dirname(output), { recursive: true })
  const temporary = output + '.partial'
  let fixtures = generateSchedule(quick, comparison, difficulty, large, draft, validate)
  const calibrationPath = draft ? process.env.SZS_ANALYSIS_CALIBRATION ||
    path.join(__dirname, '../runtime/large-study/matchups.json') : null
  const alternateRoot = validate ? process.env.SZS_ANALYSIS_REVIEW_ROOT || path.join(__dirname, '..') : null
  const sourceDigest = rulesDigest()
  let previous = []
  let priorHeader
  if (extend) {
    const records = fs.readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    priorHeader = records.shift()
    if (priorHeader.sourceDigest && priorHeader.sourceDigest !== sourceDigest) {
      throw new Error('陪练或规则版本已变化，需重跑整批对局。')
    }
    if (maxActions <= (priorHeader.retryMaxActions || priorHeader.maxActions)) {
      throw new Error('复跑上限须高于之前的操作上限。')
    }
    const variants = new Map()
    for (const record of records) {
      if (record.status === 'limit') {
        if (!variants.has(record.id)) variants.set(record.id, [])
        variants.get(record.id).push(record.variant)
      } else {
        previous.push(record)
      }
    }
    fixtures = fixtures.filter(fixture => variants.has(fixture.id))
      .map(fixture => ({ ...fixture, variants: variants.get(fixture.id) }))
  }
  const planned = fixtures.reduce((sum, fixture) => sum + (fixture.variants?.length ?? fixture.copies), 0)
  if (!planned) return Promise.resolve(output)
  const started = Date.now()
  console.log(`并行线程 ${workersCount}，计划 ${planned} 局，${draft ? '四档候选池选将' : validate ? '大师陪练前后对照' : tierNames[difficulty] + '陪练'}，单局最多 ${maxActions} 步。`)
  const header = priorHeader ? { ...priorHeader, retryMaxActions: maxActions, retried: planned }
    : { characters, modeNames, packs, packNames: catalog.packs.filter(p => packs.includes(p.id)).map(p => p.name),
    workersCount, planned, maxActions, quick, large, draft, validate, startedAt: new Date(started).toISOString(), difficulty, sourceDigest,
    ...(calibrationPath ? { calibrationDigest: createHash('sha256').update(fs.readFileSync(calibrationPath)).digest('hex') } : {}),
    ...(alternateRoot ? { alternateDigest: rulesDigest(alternateRoot) } : {}) }
  fs.writeFileSync(temporary, JSON.stringify(header) + '\n')
  if (previous.length) fs.appendFileSync(temporary, previous.map(row => JSON.stringify(row)).join('\n') + '\n')
  let next = 0
  let completed = 0
  let progressTime = 0
  const counts = {}
  return new Promise((resolve, reject) => {
    const workers = []
    let busy = workersCount
    function feed(worker) {
      if (next >= fixtures.length) {
        worker.postMessage(null)
        return
      }
      const batch = fixtures.slice(next, next + (draft ? 1 : 10))
      next += batch.length
      worker.postMessage(batch)
    }
    for (let index = 0; index < workersCount; index++) {
      const worker = new Worker(__filename, { workerData: { maxActions, difficulty, calibrationPath, alternateRoot } })
      workers.push(worker)
      worker.on('error', error => {
        for (const active of workers) active.terminate()
        reject(error)
      })
      worker.on('message', records => {
        fs.appendFileSync(temporary, records.map(record => JSON.stringify(record)).join('\n') + '\n')
        completed += records.length
        for (const row of records) {
          const mode = counts[row.mode] ||= {}
          mode[row.status] = (mode[row.status] || 0) + 1
        }
        if (Date.now() - progressTime > 15000 || completed === planned) {
          progressTime = Date.now()
          console.log(`${completed}/${planned} 局 · ${Math.round((Date.now() - started) / 1000)} 秒 · ${JSON.stringify(counts)}`)
        }
        feed(worker)
      })
      worker.on('exit', code => {
        if (code !== 0) return reject(new Error('模拟进程异常结束：' + code))
        if (--busy !== 0) return
        if (completed !== planned) return reject(new Error('批次缺失，保留临时结果。'))
        if (rulesDigest() !== sourceDigest) return reject(new Error('模拟期间陪练或规则文件发生了变化。'))
        fs.renameSync(temporary, output)
        resolve(output)
      })
      feed(worker)
    }
  })
}

if (isMainThread) {
  simulate().then(console.log).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
} else {
  const draftProfile = workerData.calibrationPath
    ? calibrateDraft(JSON.parse(fs.readFileSync(workerData.calibrationPath, 'utf8'))) : null
  const alternateBot = workerData.alternateRoot ? require(path.join(workerData.alternateRoot, 'game')).chooseBotAction : null
  parentPort.on('message', batch => {
    if (!batch) {
      parentPort.close()
      return
    }
    parentPort.postMessage(batch.flatMap(fixture => {
      const variants = fixture.variants || Array.from({ length: fixture.copies }, (_, variant) => variant)
      return variants.map(variant => runGame(fixture, variant, workerData.maxActions, workerData.difficulty, draftProfile, alternateBot))
    }))
  })
}
