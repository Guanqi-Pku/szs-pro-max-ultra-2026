const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const root = path.join(__dirname, '..')
const output = path.join(root, 'runtime/large-study')
const trials = path.join(root, 'runtime/character-strength')
const tiers = ['easy', 'normal', 'hard', 'expert']
const modes = ['duel', 'teams', 'identity']
const outcome = (game, player) => game.result === 'draw' ? 0.5 : Number(player.won)
const rate = (a, b) => b ? a / b : null
const round = number => number == null ? null : Number(number.toFixed(5))

async function iterate(filename, consume) {
  const lines = readline.createInterface({ input: fs.createReadStream(filename), crlfDelay: Infinity })
  const seen = new Set()
  let metadata
  for await (const line of lines) {
    if (!line) continue
    const row = JSON.parse(line)
    if (!metadata) {
      metadata = row
      continue
    }
    const key = row.id + ':' + row.variant
    if (seen.has(key)) throw new Error('重复场次 ' + key)
    seen.add(key)
    consume(row)
  }
  if (seen.size !== metadata.planned) throw new Error('记录与计划场次数不符')
  return metadata
}

function heroRow() {
  return {
    offered: 0, picked: 0, games: 0, wins: 0, points: 0, dealt: 0, taken: 0, ownTurns: 0, tableTurns: 0,
    kills: 0, deaths: 0, skills: 0, randomOffered: 0, randomPicked: 0, weightedOffered: 0,
    weightedPicked: 0, positions: {},
  }
}

async function draftAnalysis(roster, matchup) {
  const results = Object.fromEntries(modes.map(mode => [mode, Object.fromEntries(tiers.map(tier => [tier, {
    counts: { scheduled: 0, completed: 0, actions: 0, turns: 0, byStatus: {} },
    heroes: roster.map(heroRow),
    baseline: {},
    policies: { random: { seats: 0, won: 0 }, weighted: { seats: 0, won: 0 } },
  }]))]))
  const metadata = await iterate(path.join(trials, 'draft-matches.ndjson'), game => {
    const tier = game.players[0].difficulty
    const cohort = results[game.mode][tier]
    const seatPolicies = new Map()
    const all = game.draft.flatMap(group => group.pool)
    const poolSize = game.mode === 'teams' ? 5 : 3
    const pickSize = game.mode === 'teams' ? 2 : 1
    if (new Set(all).size !== all.length || game.draft.length * pickSize !== game.players.length ||
      game.players.some(player => player.difficulty !== tier)) throw new Error('候选池或同档分组无效')
    for (const { pool, selected, policy } of game.draft) {
      if (pool.length !== poolSize || new Set(selected).size !== pickSize ||
        selected.some(hero => !pool.includes(hero))) throw new Error('选择不符合候选规则')
      for (const hero of pool) {
        const row = cohort.heroes[hero]
        row.offered++
        row[policy + 'Offered']++
      }
      for (const hero of selected) {
        cohort.heroes[hero].picked++
        cohort.heroes[hero][policy + 'Picked']++
        seatPolicies.set(hero, policy)
      }
    }
    if (game.players.some(player => !seatPolicies.has(player.hero))) throw new Error('入场角色与选将结果不符')
    cohort.counts.scheduled++
    cohort.counts.byStatus[game.status] = (cohort.counts.byStatus[game.status] || 0) + 1
    if (game.status !== 'ok') return
    cohort.counts.completed++
    cohort.counts.actions += game.actions
    cohort.counts.turns += game.turns
    for (const player of game.players) {
      const row = cohort.heroes[player.hero]
      const position = player.role + ':' + player.slot
      const place = row.positions[position] ||= { games: 0, points: 0 }
      const overall = cohort.baseline[position] ||= { games: 0, points: 0 }
      const score = outcome(game, player)
      row.games++
      row.wins += Number(player.won)
      row.points += score
      row.dealt += player.dealt
      row.taken += player.taken
      row.ownTurns += player.turns
      row.tableTurns += game.turns
      row.kills += player.kills
      row.deaths += player.deaths
      row.skills += player.activeSkillActions
      place.games++
      place.points += score
      overall.games++
      overall.points += score
      cohort.policies[seatPolicies.get(player.hero)].seats++
      cohort.policies[seatPolicies.get(player.hero)].won += Number(player.won)
    }
  })
  for (const mode of modes) {
    const seats = { duel: 2, teams: 4, identity: 5 }[mode]
    const baselineRanks = [...matchup.modes[mode].heroes].sort((a, b) => b.liftPp - a.liftPp)
    const strength = new Map(baselineRanks.map((row, rank) => [row.hero, Math.floor(rank * 5 / roster.length)]))
    for (const tier of tiers) {
      const cohort = results[mode][tier]
      const { scheduled, completed } = cohort.counts
      const distinctOffers = new Set(cohort.heroes.map(row => row.offered))
      if (distinctOffers.size !== 1 || !scheduled ||
        cohort.heroes.reduce((sum, row) => sum + row.games, 0) !== completed * seats) {
        throw new Error('候选机会或有效席位不平衡')
      }
      const bands = Array.from({ length: 5 }, () => ({ heroes: 0, offered: 0, picked: 0, games: 0, wins: 0 }))
      cohort.heroes = cohort.heroes.map((record, hero) => {
        const { positions, ...row } = record
        const band = strength.get(hero)
        bands[band].heroes++
        for (const key of ['offered', 'picked', 'games', 'wins']) bands[band][key] += row[key]
        const pointsExpected = Object.entries(positions).reduce((sum, [position, place]) => {
          const reference = cohort.baseline[position]
          return sum + place.games * reference.points / reference.games
        }, 0)
        return {
          hero, ...row, band, winRate: round(rate(row.wins, row.games)),
          liftPp: round(rate(100 * (row.points - pointsExpected), row.games)),
          pickRate: round(rate(row.picked, row.offered)), appearanceRate: round(rate(row.picked, scheduled)),
          dealtPerGame: round(rate(row.dealt, row.games)), takenPerGame: round(rate(row.taken, row.games)),
          dealtPerTurn: round(rate(row.dealt, row.ownTurns)), takenPerTurn: round(rate(row.taken, row.ownTurns)),
          killsPerGame: round(rate(row.kills, row.games)), skillsPerGame: round(rate(row.skills, row.games)),
        }
      })
      delete cohort.baseline
      cohort.bands = bands.map(row => ({
        ...row, share: round(rate(row.picked, scheduled * seats)), winRate: round(rate(row.wins, row.games)),
      }))
    }
  }
  return { metadata, modes: results }
}

function interval(blocks) {
  if (!blocks.length) return null
  const estimates = []
  let seed = 164389742
  for (let run = 0; run < 400; run++) {
    let net = 0
    let seats = 0
    for (let index = 0; index < blocks.length; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const row = blocks[Math.floor(seed * blocks.length / 4294967296)]
      net += row.net
      seats += row.seats
    }
    estimates.push(100 * net / seats)
  }
  estimates.sort((a, b) => a - b)
  return [estimates[9], estimates[390]].map(round)
}

async function reviewAnalysis() {
  const modeRows = Object.fromEntries(modes.map(mode => [mode, {
    scheduled: 0, completed: 0, pairs: 0, studiedSeats: 0, upstreamPoints: 0, revisedPoints: 0, byStatus: {},
  }]))
  const pairs = new Map()
  const blocks = { duel: new Map(), teams: new Map(), identity: new Map() }
  const metadata = await iterate(path.join(trials, 'review-matches.ndjson'), game => {
    const row = modeRows[game.mode]
    row.scheduled++
    row.completed += Number(game.status === 'ok')
    row.byStatus[game.status] = (row.byStatus[game.status] || 0) + 1
    const key = game.id + ':' + (game.variant % game.players.length)
    if (!pairs.has(key)) {
      pairs.set(key, game)
      return
    }
    const mirror = pairs.get(key)
    pairs.delete(key)
    if (mirror.seed !== game.seed || mirror.players.some((player, seat) => player.hero !== game.players[seat].hero ||
      player.role !== game.players[seat].role || player.policy === game.players[seat].policy)) throw new Error('前后对照配对错位')
    if (mirror.status !== 'ok' || game.status !== 'ok') return
    row.pairs++
    const blockMap = blocks[game.mode]
    const block = blockMap.get(game.id) || { net: 0, seats: 0 }
    blockMap.set(game.id, block)
    for (const match of [mirror, game]) {
      for (const player of match.players) {
        const points = outcome(match, player)
        if (player.policy === 'reviewed') {
          row.studiedSeats++
          row.revisedPoints += points
          block.seats++
          block.net += points
        } else {
          row.upstreamPoints += points
          block.net -= points
        }
      }
    }
  })
  if (pairs.size) throw new Error('前后对照配对未凑齐')
  for (const mode of modes) {
    const row = modeRows[mode]
    row.upstreamRate = round(rate(row.upstreamPoints, row.studiedSeats))
    row.revisedRate = round(rate(row.revisedPoints, row.studiedSeats))
    row.liftPp = round(rate(100 * (row.revisedPoints - row.upstreamPoints), row.studiedSeats))
    row.ci95Pp = interval([...blocks[mode].values()])
  }
  return { metadata, modes: modeRows }
}

async function build() {
  const matched = JSON.parse(fs.readFileSync(path.join(output, 'matchups.json'), 'utf8'))
  const { characters } = matched
  const [draft, review] = await Promise.all([draftAnalysis(characters, matched), reviewAnalysis()])
  if (Object.values(matched.modes).some(mode => mode.counts.completed < 100000)) throw new Error('均衡匹配未达每模式十万场')
  const draftComplete = Object.values(draft.modes).flatMap(Object.values)
    .reduce((sum, row) => sum + row.counts.completed, 0)
  if (draftComplete < 100000) throw new Error('实际选将未达十万场')
  const summary = { matched, draft, review, generatedAt: new Date().toISOString() }
  fs.writeFileSync(path.join(output, 'study-summary.json'), JSON.stringify(summary))
  const template = fs.readFileSync(path.join(__dirname, 'large-study-template.html'), 'utf8')
  const charts = fs.readFileSync(path.join(__dirname, 'large-study-charts.js'), 'utf8')
  const reports = path.join(root, 'reports')
  fs.mkdirSync(reports, { recursive: true })
  const result = path.join(reports, '三中杀深度对局与选将报告.html')
  fs.writeFileSync(result, template
    .replace('/* STUDY_CHARTS */', () => charts)
    .replace('<!-- STUDY_DATA -->', () => JSON.stringify(summary).replaceAll('<', '\\u003c')))
  console.log(result)
  for (const mode of modes) {
    console.log(mode, JSON.stringify({
      matched: matched.modes[mode].counts,
      draft: tiers.map(tier => [tier, draft.modes[mode][tier].counts]),
      review: review.modes[mode],
    }))
  }
}

build().catch(error => {
  console.error(error)
  process.exitCode = 1
})
