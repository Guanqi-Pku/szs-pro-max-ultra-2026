const fs = require('node:fs')
const path = require('node:path')

const scopesByMode = {
  identity: [['all', '全部身份'], ['lord', '主公'], ['guard', '忠臣'], ['rebel', '反贼'], ['renegade', '内奸']],
  duel: [['all', '全部座位'], ['0', '先手'], ['1', '后手']],
  teams: [['all', '全部座位'], ['0', '红队 · 1 号位'], ['1', '蓝队 · 2 号位'], ['2', '红队 · 3 号位'], ['3', '蓝队 · 4 号位']],
}
const tierLabels = { hard: '进阶', expert: '大师' }
const values = ['dealt', 'taken', 'turns', 'kills', 'deaths', 'healthLoss', 'unattributed', 'activeSkillActions']
const bootstrapRuns = 400

function buildCounts() {
  return { scheduled: 0, complete: 0, draws: 0, wins: 0, turnsAtTable: 0, expected: 0, deltaSum: 0,
    ...Object.fromEntries(values.map(key => [key, 0])) }
}

function outcome(game, player) {
  return game.result === 'draw' ? 0.5 : Number(player.won)
}

function stratum(player) {
  return player.role + ':' + player.slot
}

function fixtureIntervals(fixtures, rowCount) {
  const samples = Array.from({ length: rowCount }, () => [])
  let seed = 151621977
  for (let run = 0; run < bootstrapRuns; run++) {
    const denominators = new Uint32Array(rowCount)
    const numerators = new Float64Array(rowCount)
    for (let draw = 0; draw < fixtures.length; draw++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const choice = Math.floor(seed * fixtures.length / 4294967296)
      for (const [index, games, difference] of fixtures[choice]) {
        denominators[index] += games
        numerators[index] += difference
      }
    }
    for (let index = 0; index < rowCount; index++) {
      if (denominators[index]) samples[index].push(numerators[index] / denominators[index] * 100)
    }
  }
  return samples.map(row => {
    if (!row.length) return null
    row.sort((first, second) => first - second)
    return [row[Math.floor((row.length - 1) * 0.025)], row[Math.ceil((row.length - 1) * 0.975)]].map(round)
  })
}

function round(n) {
  return Math.round(n * 10000) / 10000
}

function countMode(mode, games, heroCount) {
  const scopes = scopesByMode[mode]
  const rowCount = heroCount * scopes.length
  const rows = Array.from({ length: rowCount }, buildCounts)
  const summary = { scheduled: games.length, complete: 0, draws: 0, limit: 0, stalled: 0, error: 0, actions: 0,
    turns: 0, winners: {} }
  const baseline = new Map()
  for (const game of games) {
    summary.actions += game.actions
    if (game.status !== 'ok') {
      summary[game.status]++
      continue
    }
    summary.complete++
    summary.turns += game.turns
    if (game.result === 'draw') summary.draws++
    summary.winners[game.result] = (summary.winners[game.result] || 0) + 1
    for (const player of game.players) {
      const key = stratum(player)
      const cell = baseline.get(key) || { count: 0, points: 0 }
      cell.count++
      cell.points += outcome(game, player)
      baseline.set(key, cell)
    }
  }
  const fixtures = new Map()
  for (const game of games) {
    const cluster = fixtures.get(game.id) || new Map()
    fixtures.set(game.id, cluster)
    for (const player of game.players) {
      const scope = mode === 'identity' ? player.role : String(player.seat)
      const scopeIndex = scopes.findIndex(tuple => tuple[0] === scope)
      if (scopeIndex < 1) throw new Error('无法识别的身份或座位：' + scope)
      const indices = [player.hero, scopeIndex * heroCount + player.hero]
      for (const index of indices) {
        const row = rows[index]
        row.scheduled++
        if (game.status !== 'ok') continue
        const cell = baseline.get(stratum(player))
        const average = cell.points / cell.count
        const difference = outcome(game, player) - average
        row.complete++
        row.wins += Number(player.won)
        row.draws += Number(game.result === 'draw')
        row.expected += average
        row.deltaSum += difference
        row.turnsAtTable += game.turns
        for (const key of values) row[key] += player[key] ?? 0
        const entry = cluster.get(index) || [index, 0, 0]
        entry[1]++
        entry[2] += difference
        cluster.set(index, entry)
      }
    }
  }
  const intervals = fixtureIntervals([...fixtures.values()].map(cluster => [...cluster.values()]), rowCount)
  const formatted = rows.map((row, index) => {
    const { expected, deltaSum, ...totals } = row
    return { ...totals, expected: round(expected), strength: row.complete ? round(100 * deltaSum / row.complete) : null,
      ci: intervals[index] }
  })
  return {
    summary, scopes: scopes.map(([id, label], index) => ({ id, label,
      rows: formatted.slice(index * heroCount, (index + 1) * heroCount) })),
    baseline: [...baseline.entries()].map(([label, cell]) => ({ label, count: cell.count, score: round(cell.points / cell.count) })),
  }
}

function readRecords(input) {
  const records = fs.readFileSync(input, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const metadata = records.shift()
  if (records.length !== metadata.planned) throw new Error('对局记录总数与计划不一致。')
  const ids = new Set(records.map(game => game.id + ':' + game.variant))
  if (ids.size !== records.length) throw new Error('对局记录含重复场次。')
  return { records: records.sort((first, second) => first.id - second.id || first.variant - second.variant), metadata }
}

function analyzeLeague(input) {
  const { records, metadata } = readRecords(input)
  const modes = {}
  for (const mode of Object.keys(scopesByMode)) {
    const games = records.filter(record => record.mode === mode)
    modes[mode] = countMode(mode, games, metadata.characters.length)
    const allRows = modes[mode].scopes[0].rows
    if (allRows.some(row => row.complete === 0)) throw new Error('缺少角色的已完成对局。')
    const sumDelta = allRows.reduce((sum, row) => sum + row.expected - row.wins - row.draws / 2, 0)
    if (Math.abs(sumDelta) > 0.01) throw new Error('强度基线与实际胜场数不一致。')
  }
  return { ...metadata, modes }
}

function compareTiers(games) {
  const candidatePairs = new Map()
  for (const game of games) {
    const key = game.id + ':' + (game.variant % game.players.length)
    const pair = candidatePairs.get(key) || []
    pair.push(game)
    candidatePairs.set(key, pair)
  }
  const fixtures = new Map()
  const summary = { planned: games.length, finished: games.filter(game => game.status === 'ok').length,
    pairs: 0, expert: buildCounts(), hard: buildCounts() }
  for (const pair of candidatePairs.values()) {
    if (pair.length !== 2) throw new Error('档位对换局缺少对应场次。')
    const [first, second] = pair
    first.players.forEach((player, index) => {
      const opponent = second.players[index]
      if (first.seed !== second.seed || player.hero !== opponent.hero || player.role !== opponent.role ||
        player.difficulty === opponent.difficulty) throw new Error('档位对换局的条件未对齐。')
    })
    if (pair.some(game => game.status !== 'ok')) continue
    summary.pairs++
    const cluster = fixtures.get(first.id) || [0, 0, 0]
    for (const game of pair) {
      for (const player of game.players) {
        const points = outcome(game, player)
        const tier = summary[player.difficulty]
        tier.complete++
        tier.wins += player.won ? 1 : 0
        tier.draws += game.result === 'draw' ? 1 : 0
        tier.expected += points
        for (const key of values) tier[key] += player[key] ?? 0
        if (player.difficulty === 'expert') cluster[1]++
        cluster[2] += player.difficulty === 'expert' ? points : -points
      }
    }
    fixtures.set(first.id, cluster)
  }
  if (!summary.pairs || summary.expert.complete !== summary.hard.complete) throw new Error('档位对换局的有效席位不平衡。')
  summary.strength = round(100 * (summary.expert.expected - summary.hard.expected) / summary.expert.complete)
  summary.ci = fixtureIntervals([...fixtures.values()].map(cluster => [cluster]), 1)[0]
  return summary
}

function comparisonReport(inputDirectory, prefix) {
  const tiers = Object.fromEntries(Object.keys(tierLabels).map(tier => [tier,
    analyzeLeague(path.join(inputDirectory, prefix + 'matches-' + tier + '.ndjson'))]))
  if (JSON.stringify(tiers.hard.characters) !== JSON.stringify(tiers.expert.characters) ||
    JSON.stringify(tiers.hard.packs) !== JSON.stringify(tiers.expert.packs)) throw new Error('两档使用的角色或卡包不一致。')
  const mixed = readRecords(path.join(inputDirectory, prefix + 'matches-mixed.ndjson'))
  if (new Set([tiers.hard.sourceDigest, tiers.expert.sourceDigest, mixed.metadata.sourceDigest]).size !== 1) {
    throw new Error('三个批次使用了不同版本的陪练或规则。')
  }
  if (JSON.stringify(mixed.metadata.characters) !== JSON.stringify(tiers.expert.characters) ||
    JSON.stringify(mixed.metadata.packs) !== JSON.stringify(tiers.expert.packs)) throw new Error('档位对换局的角色或卡包不一致。')
  const versus = Object.fromEntries(Object.keys(scopesByMode).map(mode =>
    [mode, compareTiers(mixed.records.filter(record => record.mode === mode))]))
  const { modes, ...metadata } = tiers.expert
  return { ...metadata, tierLabels, tiers: { expert: { ...metadata, modes }, hard: tiers.hard }, versus,
    mixedMaxActions: mixed.metadata.retryMaxActions || mixed.metadata.maxActions }
}

function main() {
  const directory = path.join(__dirname, '../runtime/character-strength')
  const quick = process.argv.includes('--quick')
  const comparison = process.argv.includes('--comparison')
  const prefix = quick ? 'quick-' : ''
  const data = comparison ? comparisonReport(directory, prefix)
    : analyzeLeague(path.join(directory, prefix + 'matches.ndjson'))
  const report = { ...data, bootstrapRuns, generatedAt: new Date().toISOString() }
  const template = fs.readFileSync(path.join(__dirname, 'character-strength-template.html'), 'utf8')
  if (!template.includes('<!-- ANALYSIS_DATA -->')) throw new Error('报告模板缺少数据位置。')
  const filename = comparison ? '三中杀陪练强度复测.html' : '三中杀角色强度分析.html'
  const destination = path.join(__dirname, quick ? '../runtime/character-strength/' + filename : '../reports/' + filename)
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.writeFileSync(destination, template.replace('<!-- ANALYSIS_DATA -->',
    () => JSON.stringify(report).replaceAll('<', '\\u003c')))
  fs.writeFileSync(path.join(directory, prefix + (comparison ? 'comparison-summary.json' : 'summary.json')), JSON.stringify(report))
  console.log(destination)
  for (const [tier, analysis] of Object.entries(report.tiers || { [report.difficulty]: report })) {
    console.log(tier, JSON.stringify(Object.fromEntries(Object.entries(analysis.modes).map(([mode, value]) => [mode, value.summary]))))
  }
  if (comparison) console.log('mixed', JSON.stringify(Object.fromEntries(Object.entries(report.versus).map(
    ([mode, { planned, finished, pairs, strength, ci }]) => [mode, { planned, finished, pairs, strength, ci }]))))
}

main()
