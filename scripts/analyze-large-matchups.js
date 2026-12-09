const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const contexts = {
  duel: { seats: 2, groups: 2, roles: ['fighter'] },
  teams: { seats: 4, groups: 2, roles: ['red', 'blue'] },
  identity: { seats: 5, groups: 3, roles: ['lord', 'guard', 'rebel', 'renegade'] },
}
const outcomeKeys = ['dealt', 'taken', 'turns', 'kills', 'deaths', 'healthLoss', 'unattributed', 'activeSkillActions']
const shrinkagePriorClusters = 20
const fitIterations = 100

function roleIndex(mode, player) {
  const index = contexts[mode].roles.indexOf(player.role)
  if (index < 0) throw new Error(`无效的 ${mode} 身份 ${player.role}。`)
  return index
}

function side(mode, role, slot) {
  if (mode === 'identity') return Math.max(0, role - 1)
  return slot % 2
}

function blankHero(hero) {
  return {
    hero, scheduled: 0, n: 0, wins: 0, draws: 0, tableTurns: 0, strata: {},
    ...Object.fromEntries(outcomeKeys.map(key => [key, 0])),
  }
}

function addStratum(strata, key, won) {
  const row = strata[key] ||= { n: 0, wins: 0 }
  row.n++
  row.wins += won
}

function setupMode(mode, heroCount) {
  const { seats, groups, roles } = contexts[mode]
  const nStrata = roles.length * seats
  const featureCodes = []
  for (let role = 0; role < roles.length; role++) {
    for (let slot = 0; slot < seats; slot++) {
      const stratum = role * seats + slot
      for (let hero = 0; hero < heroCount; hero++) {
        featureCodes.push({ hero, stratum, side: side(mode, role, slot), interaction: heroCount + stratum * heroCount + hero })
      }
    }
  }
  return {
    mode, groups, seats, heroCount, featureCodes, nStrata, interceptOffset: heroCount * (1 + nStrata),
    counts: { scheduled: 0, completed: 0, excluded: 0, draws: 0, byStatus: {}, byResult: {} },
    heroes: Array.from({ length: heroCount }, (_, hero) => blankHero(hero)),
    strata: {},
    features: [],
    outcomes: [],
    folds: [],
    next: [],
    clusterHead: new Map(),
    modelOmitted: 0,
  }
}

function foldOf(id) {
  let x = Number(id)
  if (!Number.isInteger(x)) {
    x = 0
    for (const character of String(id)) x = Math.imul(x, 31) + character.charCodeAt(0)
  }
  x ^= x >>> 16
  x = Math.imul(x, 0x21f0aaad)
  x ^= x >>> 15
  x = Math.imul(x, 0x735a2d97)
  return (x ^ (x >>> 15)) & 1
}

function collect(game, table) {
  const { counts, heroes, seats, featureCodes, heroCount, mode } = table
  if (!Array.isArray(game.players) || game.players.length !== seats) throw new Error(`错配的 ${mode} 对局席位数。`)
  if (new Set(game.players.map(player => player.hero)).size !== seats) throw new Error('同局角色重复，无法比较成对关系。')
  counts.scheduled++
  counts.byStatus[game.status] = (counts.byStatus[game.status] || 0) + 1
  for (const { hero } of game.players) heroes[hero].scheduled++
  if (game.status !== 'ok') {
    counts.excluded++
    return
  }
  counts.completed++
  counts.byResult[game.result] = (counts.byResult[game.result] || 0) + 1
  const draw = game.result === 'draw'
  if (draw) counts.draws++
  const codes = []
  const winnersBySide = Array(table.groups).fill(0)
  const playersBySide = Array(table.groups).fill(0)
  for (const player of game.players) {
    const row = heroes[player.hero]
    const role = roleIndex(mode, player)
    const slot = mode === 'identity' ? player.slot : player.seat
    if (!Number.isInteger(slot) || slot < 0 || slot >= seats) throw new Error('座位超出对局模式范围。')
    const stratum = role * seats + slot
    const code = heroCount * stratum + player.hero
    codes.push(code)
    const won = Number(Boolean(player.won))
    const group = featureCodes[code].side
    playersBySide[group]++
    winnersBySide[group] += won
    row.n++
    row.wins += won
    row.draws += Number(draw)
    row.tableTurns += game.turns || 0
    for (const key of outcomeKeys) row[key] += player[key] || 0
    addStratum(table.strata, stratum, won)
    addStratum(row.strata, stratum, won)
  }
  if (draw) return
  const winner = winnersBySide.findIndex(wins => wins > 0)
  if (winner < 0 || winnersBySide[winner] !== playersBySide[winner] ||
    winnersBySide.some((wins, group) => group !== winner && wins > 0)) {
    table.modelOmitted++
    return
  }
  const index = table.outcomes.length
  table.outcomes.push(winner)
  table.folds.push(foldOf(game.id))
  table.features.push(...codes)
  const seed = mode === 'duel' ? (game.seed || `${game.id}:${Math.floor(game.variant / 2)}`) : game.id
  table.next.push(table.clusterHead.get(seed) ?? -1)
  table.clusterHead.set(seed, index)
}

function classProbabilities(table, gameIndex, weights, probabilities) {
  probabilities.fill(0)
  const { featureCodes, features, seats, interceptOffset } = table
  const start = gameIndex * seats
  for (let seat = 0; seat < seats; seat++) {
    const { hero, stratum, side, interaction } = featureCodes[features[start + seat]]
    probabilities[side] += weights[hero] + weights[interaction] + weights[interceptOffset + stratum]
  }
  let maximum = -Infinity
  for (const value of probabilities) maximum = Math.max(maximum, value)
  let denominator = 0
  for (let group = 0; group < probabilities.length; group++) {
    probabilities[group] = Math.exp(probabilities[group] - maximum)
    denominator += probabilities[group]
  }
  for (let group = 0; group < probabilities.length; group++) probabilities[group] /= denominator
}

function fit(table, heldOut) {
  const dimensions = table.interceptOffset + table.nStrata
  const weights = new Float64Array(dimensions)
  const gradient = new Float64Array(dimensions)
  const firstMoment = new Float64Array(dimensions)
  const secondMoment = new Float64Array(dimensions)
  const probabilities = new Float64Array(table.groups)
  const train = []
  const prior = Array(table.groups).fill(0.5)
  for (let game = 0; game < table.outcomes.length; game++) {
    if (table.folds[game] === heldOut) continue
    train.push(game)
    prior[table.outcomes[game]]++
  }
  if (train.length === 0) throw new Error(`${table.mode} 缺少第 ${1 - heldOut} 折训练数据。`)
  const ridge = index => index < table.heroCount ? 2 : index < table.interceptOffset ? 12 : 0.2
  for (let iteration = 1; iteration <= fitIterations; iteration++) {
    gradient.fill(0)
    for (const game of train) {
      classProbabilities(table, game, weights, probabilities)
      const winner = table.outcomes[game]
      const start = game * table.seats
      for (let seat = 0; seat < table.seats; seat++) {
        const code = table.featureCodes[table.features[start + seat]]
        const error = Number(code.side === winner) - probabilities[code.side]
        gradient[code.hero] += error
        gradient[code.interaction] += error
        gradient[table.interceptOffset + code.stratum] += error
      }
    }
    const firstCorrection = 1 - Math.pow(0.9, iteration)
    const secondCorrection = 1 - Math.pow(0.99, iteration)
    for (let index = 0; index < dimensions; index++) {
      const delta = (gradient[index] - weights[index] * ridge(index)) / train.length
      firstMoment[index] = 0.9 * firstMoment[index] + 0.1 * delta
      secondMoment[index] = 0.99 * secondMoment[index] + 0.01 * delta * delta
      weights[index] += 0.09 * (firstMoment[index] / firstCorrection) /
        (Math.sqrt(secondMoment[index] / secondCorrection) + 1e-8)
    }
  }
  const sum = prior.reduce((a, b) => a + b, 0)
  return { weights, prior: prior.map(count => count / sum), trainingGames: train.length }
}

function aggregatePairs(table) {
  const { groups, seats, featureCodes, features, heroCount } = table
  const fits = [fit(table, 0), fit(table, 1)]
  const probabilities = new Float64Array(groups)
  const kindOffset = heroCount * heroCount
  const accumulators = Array(2 * kindOffset)
  let logLoss = 0
  let priorLogLoss = 0
  let brier = 0
  for (const first of table.clusterHead.values()) {
    const cluster = new Map()
    for (let game = first; game >= 0; game = table.next[game]) {
      const { weights, prior } = fits[table.folds[game]]
      classProbabilities(table, game, weights, probabilities)
      const winner = table.outcomes[game]
      logLoss -= Math.log(probabilities[winner])
      priorLogLoss -= Math.log(prior[winner])
      for (let group = 0; group < groups; group++) brier += (Number(group === winner) - probabilities[group]) ** 2
      const start = game * seats
      for (let i = 0; i < seats; i++) {
        const focus = featureCodes[features[start + i]]
        const predicted = probabilities[focus.side]
        const won = Number(focus.side === winner)
        for (let j = 0; j < seats; j++) {
          if (i === j) continue
          const other = featureCodes[features[start + j]]
          const key = focus.hero * heroCount + other.hero + (focus.side === other.side ? kindOffset : 0)
          let entry = cluster.get(key)
          if (!entry) {
            entry = { n: 0, wins: 0, expected: 0 }
            cluster.set(key, entry)
          }
          entry.n++
          entry.wins += won
          entry.expected += predicted
        }
      }
    }
    for (const [key, entry] of cluster) {
      const row = accumulators[key] ||= { n: 0, wins: 0, expected: 0, clusters: 0, rr: 0, rn: 0, nn: 0 }
      const res = entry.wins - entry.expected
      row.n += entry.n
      row.wins += entry.wins
      row.expected += entry.expected
      row.clusters++
      row.rr += res * res
      row.rn += res * entry.n
      row.nn += entry.n * entry.n
    }
  }
  const pairs = { opponent: [], ally: [] }
  accumulators.forEach((row, index) => {
    const { n, wins, expected, clusters, nn, rn, rr } = row
    const lift = (wins - expected) / n
    const effectiveClusters = n * n / nn
    const radius = clusters < 10 ? null :
      1.96 * Math.sqrt(Math.max(0, rr - 2 * lift * rn + lift * lift * nn) * clusters / (clusters - 1)) / n
    const kind = index >= kindOffset ? 'ally' : 'opponent'
    pairs[kind].push({
      hero: Math.floor((index % kindOffset) / heroCount), other: index % heroCount, n, wins,
      winRate: round(wins / n), expectedRate: round(expected / n),
      liftPp: round(lift * 100), shrunkPp: round(100 * lift * effectiveClusters / (effectiveClusters + shrinkagePriorClusters)),
      clusters, effectiveClusters: round(effectiveClusters),
      ci95Pp: radius === null ? null : [round((lift - radius) * 100), round((lift + radius) * 100)],
    })
  })
  const n = table.outcomes.length
  return {
    pairs,
    model: { games: n, drawsExcluded: table.counts.draws, initialAlignmentExcluded: table.modelOmitted,
      heldOutLogLoss: round(logLoss / n), priorLogLoss: round(priorLogLoss / n), brier: round(brier / n),
      trainingGames: fits.map(fit => fit.trainingGames) },
  }
}

function round(value) {
  return Math.round(value * 1e6) / 1e6
}

function divide(numerator, denominator) {
  return denominator ? round(numerator / denominator) : null
}

function heroResults(table) {
  return table.heroes.map(({ strata, ...row }) => {
    let expected = 0
    for (const [stratum, wins] of Object.entries(strata)) expected += wins.n * table.strata[stratum].wins / table.strata[stratum].n
    return {
      ...row, winRate: divide(row.wins, row.n), scoreRate: divide(row.wins + row.draws * 0.5, row.n),
      expectedRate: divide(expected, row.n), liftPp: divide((row.wins - expected) * 100, row.n),
      dealtPerGame: divide(row.dealt, row.n), takenPerGame: divide(row.taken, row.n),
      dealtPerTurn: divide(row.dealt, row.turns), takenPerTurn: divide(row.taken, row.turns),
      dealtPerTableTurn: divide(row.dealt, row.tableTurns), takenPerTableTurn: divide(row.taken, row.tableTurns),
      killsPerGame: divide(row.kills, row.n), deathsPerGame: divide(row.deaths, row.n),
      skillActionsPerGame: divide(row.activeSkillActions, row.n),
      byStratum: Object.entries(strata).map(([stratum, statistics]) => ({
        role: contexts[table.mode].roles[Math.floor(Number(stratum) / table.seats)],
        slot: Number(stratum) % table.seats,
        n: statistics.n, wins: statistics.wins,
        winRate: divide(statistics.wins, statistics.n),
        expectedRate: divide(table.strata[stratum].wins, table.strata[stratum].n),
      })),
    }
  })
}

async function readMatches(source, allowPartial) {
  const file = fs.createReadStream(source, { encoding: 'utf8', highWaterMark: 1024 * 1024 })
  const lines = readline.createInterface({ input: file, crlfDelay: Infinity })
  let metadata
  let tables
  let loaded = 0
  let possibleTailError
  for await (const line of lines) {
    if (!line.trim()) continue
    if (possibleTailError) throw possibleTailError
    let parsed
    try {
      parsed = JSON.parse(line)
    } catch (error) {
      if (!allowPartial) throw error
      possibleTailError = error
      continue
    }
    if (!metadata) {
      metadata = parsed
      if (!Array.isArray(metadata.characters) || !metadata.characters.length) throw new Error('首行缺少角色清单。')
      tables = Object.fromEntries(Object.keys(contexts).map(mode => [mode, setupMode(mode, metadata.characters.length)]))
      continue
    }
    if (!Object.hasOwn(tables, parsed.mode)) throw new Error('发现意外对局模式 ' + parsed.mode)
    collect(parsed, tables[parsed.mode])
    loaded++
  }
  if (!metadata || (!allowPartial && loaded !== metadata.planned)) throw new Error('对局记录缺失或总数与计划不一致。')
  return { metadata, tables, loaded }
}

async function main() {
  const base = path.join(__dirname, '..', 'runtime')
  const argumentsGiven = process.argv.slice(2)
  const partial = argumentsGiven.includes('--partial')
  const [source = path.join(base, 'character-strength', 'large-matches-expert.ndjson'),
    destination = path.join(base, 'large-study', 'matchups.json')] = argumentsGiven.filter(argument => argument !== '--partial')
  const { metadata: { characters, ...metadata }, tables, loaded } = await readMatches(source, partial)
  const modes = {}
  for (const [mode, table] of Object.entries(tables)) {
    const model = table.outcomes.length ? aggregatePairs(table) : { pairs: { opponent: [], ally: [] }, model: null }
    modes[mode] = { counts: table.counts, heroes: heroResults(table), ...model }
    console.log(mode, table.counts.completed, '局完成', model.model && JSON.stringify(model.model))
  }
  const method = {
    hero: '同一模式下按角色所在的初始身份与座位求全体平均基准，然后用该角色实际出场分布加权。原始胜率以结束对局为分母，平局只计入分母。',
    opponent: '角色对上的实测胜率减去逐局模型预测的胜率。正值表示该角色面对所选对手时高于完整阵容基准，方向会因身份和阵营而异。',
    ally: '以起始阵营定义队友。正值表示同队时的联合胜率高于完整阵容基准。身份局的主忠与双反可以同阵营，内奸独立成阵营。',
    model: '独立对各模式拟合胜方的岭正则化 softmax 加性模型，纳入全场角色、初始身份与座位、角色与身份座位的交互项。用相同阵容编号划分的两折交叉拟合，每局只使用未见该阵容这一编号的模型进行预测。平局和胜者与初始阵营划分不一致的对局只从配对模型中排除。',
    shrinkage: '按有效独立组数进行收缩，权重等于有效组数除以有效组数加 20。榜单的组数按单挑每副种子或多人每个初始阵容编号计算，同组变体归并。配对差用于探索角色组合，随卡包、机器人策略和其他同场角色变化。',
    intervals: '95% 近似区间以未收缩差值计算，按单挑共同随机种子或多人初始阵容编号聚类，少于 10 组不计算。区间固定已拟合的基准，未覆盖模型估计误差或多重比较。',
    turns: '每回合伤害采用该玩家本人实际开始的回合数为分母，每全场回合使用该玩家所处对局的全场回合数。总伤害还记录无来源伤害、体力流失。',
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const output = { schemaVersion: 1, characters, metadata: { ...metadata, loaded, partial }, method, modes }
  const temporary = destination + '.partial'
  fs.writeFileSync(temporary, JSON.stringify(output))
  fs.renameSync(temporary, destination)
  console.log(destination)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
