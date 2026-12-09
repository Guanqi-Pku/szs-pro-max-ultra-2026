'use strict'

const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const arg = (name, fallback) => process.argv.find(value => value.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback
const input = path.resolve(arg('dir', path.join(root, 'runtime/six-mode-study/double-life-six-v3')))
const output = path.resolve(arg('out', path.join(root, 'reports')))
const archive = JSON.parse(fs.readFileSync(path.join(input, 'complete.json'), 'utf8'))
const nHero = archive.heroes.length
const round = (number, places = 5) => Number(number.toFixed(places))
const logit = value => Math.log(Math.max(.012, value) / Math.max(.012, 1 - value))
const logistic = value => 1 / (1 + Math.exp(-value))
const zeros = length => Array(length).fill(0)
const shrink = (wins, n, prior, strength) => (wins + strength * prior) / (n + strength)

function eachMatch(key, visit) {
  for (let shard = 0; shard < archive.shards; shard++) {
    const data = fs.readFileSync(path.join(input, key + '-' + shard + '.ndjson'), 'utf8')
    for (const line of data.split('\n')) if (line) visit(JSON.parse(line))
  }
}

function tableOf(context, key, rowSize = 8) {
  return context.get(key) || context.set(key, { totals: zeros(rowSize),
    heroes: Array.from({ length: nHero }, () => zeros(rowSize)) }).get(key)
}

function add(row, values) {
  for (let i = 0; i < values.length; i++) row[i] += values[i]
}

function contextKey(role, seat, order) { return role + ':' + seat + ':' + order }

function sideOf(entry, index) {
  const [role, team] = entry
  if (team) return team
  if (role === 'lord' || role === 'guard') return 'lord'
  if (role === 'rebel') return 'rebel'
  return 'solo' + index
}

function matchStats(folds, key, positions, drafted) {
  const draft = Array.from({ length: nHero }, () => zeros(7))
  const seen = [new Set(), new Set()]
  let sampledGames = 0
  let draftedGames = 0
  let setCount = 0
  let startedCount = 0
  eachMatch(key, ([index, players, , , , offers]) => {
    const checked = seen[offers ? 1 : 0]
    const nominated = players.flatMap(player => player[6])
    if (checked.has(index) || players.length !== archive.modes[key].seats || new Set(nominated).size !== nominated.length ||
        nominated.length !== players.length * (archive.modes[key].double ? 2 : 1) ||
        nominated.some(hero => !Number.isInteger(hero) || hero < 0 || hero >= nHero)) {
      throw new Error('重复或无效阵容 ' + key + ':' + index)
    }
    checked.add(index)
    if (offers) {
      draftedGames++
      for (const [i, pool] of offers.entries()) {
        const [, , , win, life, , lineup] = players[i]
        for (const hero of pool) draft[hero][0]++
        for (const [order, hero] of lineup.entries()) {
          add(draft[hero], [0, 1, win, Number(order === 0), Number(order === 1), Number(life > order), Number(life > order) * win])
        }
      }
      return
    }
    sampledGames++
    const fold = folds[index % 2]
    for (const player of players) {
      const [role, , seat, win, life, alive, lineup, damage, actions, skills] = player
      for (const [order, hero] of lineup.entries()) {
        const isActive = Number(life > order)
        const values = [1, win, isActive, isActive * win, damage[order], actions[order], skills[order], alive && life === order + 1 ? 1 : 0]
        const context = tableOf(positions, contextKey(role, seat, order))
        add(context.totals, values)
        add(context.heroes[hero], values)
        const exact = tableOf(fold.exact, contextKey(role, seat, order), 2)
        add(exact.totals, values.slice(0, 2))
        add(exact.heroes[hero], values.slice(0, 2))
        const band = tableOf(fold.bands, role + ':' + order, 2)
        add(band.totals, values.slice(0, 2))
        add(band.heroes[hero], values.slice(0, 2))
        if (order) {
          setCount++
          startedCount += isActive
        }
      }
    }
  })
  drafted.push(...draft)
  return { sampledGames, draftedGames, setCount, startedCount }
}

function heroEffect(fold, role, seat, order, hero) {
  const group = fold.bands.get(role + ':' + order)
  const context = fold.exact.get(contextKey(role, seat, order))
  if (!group || !context) return { base: .5, difference: 0 }
  const prior = group.totals[1] / group.totals[0]
  const base = shrink(context.totals[1], context.totals[0], prior, 60)
  const heroBand = shrink(group.heroes[hero][1], group.heroes[hero][0], prior, 60)
  const center = logistic(logit(base) + logit(heroBand) - logit(prior))
  const local = shrink(context.heroes[hero][1], context.heroes[hero][0], center, 90)
  return { base, difference: logit(local) - logit(base) }
}

function addPair(table, first, second, win, prediction) {
  const start = (first * nHero + second) * 5
  table[start]++
  table[start + 1] += win
  table[start + 2] += prediction
  table[start + 3] += (win - prediction) ** 2
}

function estimatePairs(key, folds, rule) {
  const types = ['enemy', 'ally', ...(rule.double ? ['relay', 'enemyEntered', 'allyEntered'] : [])]
  const counters = Object.fromEntries(types.map(type => [type, new Float64Array(nHero * nHero * 5)]))
  const validation = { seats: 0, brier: 0, priorBrier: 0 }
  eachMatch(key, ([index, players, , , , offers]) => {
    if (offers) return
    const training = folds[1 - index % 2]
    const seats = players.map((entry, i) => {
      const [role, , seat, win, life, , heroes] = entry
      const effects = heroes.map((hero, order) => heroEffect(training, role, seat, order, hero))
      return { side: sideOf(entry, i), win, life, heroes, base: effects[0].base,
        strength: effects.length > 1 ? .6 * effects[0].difference + .4 * effects[1].difference : effects[0].difference }
    })
    for (const self of seats) {
      let same = 0, opposing = 0, partners = 0, enemies = 0
      for (const other of seats) {
        if (self === other) continue
        if (self.side === other.side) { same += other.strength; partners++ }
        else { opposing += other.strength; enemies++ }
      }
      const matchup = (key === 'duel' ? 1 : .72) *
        (same / Math.max(1, partners) - opposing / Math.max(1, enemies))
      const expected = logistic(logit(self.base) + self.strength + matchup)
      validation.seats++
      validation.brier += (self.win - expected) ** 2
      validation.priorBrier += (self.win - self.base) ** 2
      for (const other of seats) {
        if (self === other) continue
        const type = self.side === other.side ? 'ally' : 'enemy'
        const table = counters[type]
        const entered = counters[type + 'Entered']
        for (const [firstLife, first] of self.heroes.entries()) {
          for (const [secondLife, second] of other.heroes.entries()) {
            addPair(table, first, second, self.win, expected)
            if (entered && firstLife < self.life && secondLife < other.life) addPair(entered, first, second, self.win, expected)
          }
        }
      }
      if (self.heroes.length > 1) {
        const [first, second] = self.heroes
        const table = counters.relay
        addPair(table, first, second, self.win, expected)
        const slot = (first * nHero + second) * 5
        table[slot + 4] += Number(self.life === 2)
      }
    }
  })
  const result = Object.fromEntries(types.map(type => {
    const table = counters[type]
    const out = Array.from({ length: nHero }, () => [])
    for (let i = 0; i < nHero * nHero; i++) {
      const [samples, wins, expected, square, entered] = table.subarray(i * 5, i * 5 + 5)
      if (!samples) continue
      const difference = (wins - expected) / samples
      const radius = 1.96 * Math.sqrt(Math.max(0, square - samples * difference ** 2) / Math.max(1, samples - 1) / samples)
      const regularized = (wins - expected) / (samples + 80)
      out[Math.floor(i / nHero)].push([i % nHero, samples, round(wins / samples), round(expected / samples),
        round(difference), round(regularized), round(radius), entered])
    }
    return [type, out]
  }))
  for (const field of ['brier', 'priorBrier']) validation[field] = round(validation[field] / validation.seats)
  return { result, validation }
}

function buildMode(key, rule) {
  const folds = Array.from({ length: 2 }, () => ({ bands: new Map(), exact: new Map() }))
  const positions = new Map()
  const drafted = []
  const counts = matchStats(folds, key, positions, drafted)
  if (counts.sampledGames !== archive.games || counts.draftedGames !== archive.drafts) throw new Error('场次与配额不一致 ' + key)
  const shards = archive.results.filter(item => item.key === key)
  const totals = { actions: 0, turns: 0, attempts: 0, failures: {}, sides: {} }
  for (const shard of shards) {
    for (const name of ['actions', 'turns', 'attempts']) totals[name] += shard[name]
    for (const [source, target] of [[shard.failureCounts, totals.failures], [shard.sides, totals.sides]]) {
      for (const [name, value] of Object.entries(source)) target[name] = (target[name] || 0) + value
    }
  }
  const { result, validation } = estimatePairs(key, folds, rule)
  const contexts = [...positions.entries()].map(([name, stats]) => {
    const [role, seat, order] = name.split(':')
    return { role, seat: Number(seat), order: Number(order), ...stats }
  })
  console.log(rule.name, counts.sampledGames, counts.draftedGames, validation.brier)
  return { ...rule, ...counts, ...totals, contexts, drafted, pairs: result, modelCheck: validation }
}

const modes = Object.fromEntries(Object.entries(archive.modes).map(([key, rule]) => [key, buildMode(key, rule)]))
const complete = archive.games >= 100000 && Object.keys(modes).length === 6
const report = { study: archive.series, fingerprint: archive.fingerprint, heroes: archive.heroes, elapsedSeconds: archive.elapsedSeconds,
  complete, minimum: archive.games, draftsPerMode: archive.drafts, packs: archive.packs, modes }
const template = fs.readFileSync(path.join(__dirname, 'six-mode-template.html'), 'utf8')
const raw = JSON.stringify(report)
const name = complete ? '三中杀六模式强度与克制搭配' : '三中杀六模式预览'
fs.mkdirSync(output, { recursive: true })
fs.writeFileSync(path.join(output, name + '.html'), template.replace('<!-- SIX_MODE_DATA -->', () => raw.replaceAll('<', '\\u003c')))
fs.writeFileSync(path.join(output, complete ? 'six-mode-strength.json' : 'six-mode-preview.json'), raw)
if (complete) {
  const capReplay = path.join(input, 'limit-diagnostic.json')
  const guardReplay = path.join(input, 'guard-diagnostic.json')
  const audit = {
    study: archive.series, fingerprint: archive.fingerprint, cap: archive.cap, packs: archive.packs, shards: archive.shards,
    elapsedSeconds: archive.elapsedSeconds, storage: path.relative(root, input).split(path.sep).join('/'),
    ...(fs.existsSync(capReplay) ? { illustratedCapReplays: JSON.parse(fs.readFileSync(capReplay, 'utf8')) } : {}),
    ...(fs.existsSync(guardReplay) ? { engineGuardReplays: JSON.parse(fs.readFileSync(guardReplay, 'utf8')) } : {}),
    modes: Object.fromEntries(Object.entries(modes).map(([key, mode]) => [key, {
      sampled: mode.sampledGames, drafted: mode.draftedGames, attempts: mode.attempts, actions: mode.actions,
      turns: mode.turns, failures: mode.failures, outcomes: mode.sides, assignedBackups: mode.setCount,
      enteredBackups: mode.startedCount, modelCheck: mode.modelCheck,
      failureExamples: archive.results.filter(shard => shard.key === key).flatMap(shard => shard.failures).slice(0, 10),
    }])),
  }
  fs.writeFileSync(path.join(output, 'six-mode-audit.json'), JSON.stringify(audit, null, 2) + '\n')
}
console.log('报告已生成 ' + output)
