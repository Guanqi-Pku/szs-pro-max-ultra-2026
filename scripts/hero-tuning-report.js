'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { getCatalog } = require('../game')

const root = path.resolve(__dirname, '..')
const runtime = path.join(root, 'runtime', 'ai')
const report = path.join(root, 'reports', 'ai')
const { characters, modes } = getCatalog()
const names = new Map(characters.map(hero => [hero.id, hero.name]))
const modeNames = new Map(modes.map(mode => [mode.id, mode.name]))
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const pilot = read(path.join(runtime, 'hero-calibration-v1.json'))

function qualifyingConfigurations() {
  const eligible = {}
  for (const [hero, rows] of Object.entries(pilot.results)) {
    const byMode = Object.entries(rows).map(([mode, variants]) => {
      const best = Object.entries(variants).filter(([, stats]) => stats.pairs >= .95 * pilot.pairs)
        .sort((left, right) => (right[1].gain - right[1].se) - (left[1].gain - left[1].se))[0]
      return best && { mode, blend: Number(best[0]), ...best[1] }
    }).filter(Boolean).sort((a, b) => (b.gain - b.se) - (a.gain - a.se))
    const selected = byMode.slice(0, 1)
    const alternate = byMode.slice(1).find(row => row.gain >= .03 && row.interval[0] > 0)
    if (alternate) selected.push(alternate)
    if (selected.length) eligible[hero] = Object.fromEntries(selected.map(row => [row.mode, row.blend]))
  }
  return eligible
}

const selectionFile = path.join(runtime, 'hero-qualification-plan.json')
if (process.argv.includes('--prepare')) {
  const plan = qualifyingConfigurations()
  write(selectionFile, plan)
  console.log(JSON.stringify(plan))
  process.exit(0)
}

const qualification = read(path.join(runtime, 'hero-qualification-v1.json'))
const plan = read(selectionFile)
const previous = read(path.join(root, 'reports', 'strength-study.json'))
const pct = number => (100 * number).toFixed(2) + '%'
const pp = number => (number > 0 ? '+' : '') + (100 * number).toFixed(2)
const count = number => number.toLocaleString('zh-CN')
const criterion = { minimumGain: .015, minimumZ: 3.3 }
const published = {}
const rows = []
const confirmations = []
const physRuns = {}

function oldLift(hero, mode) {
  const { roles, byHeroRole } = previous.modes[mode]
  let n = 0
  let total = 0
  for (const [role, baseline] of Object.entries(roles)) {
    const observed = byHeroRole[hero + ':' + role]
    if (!observed) continue
    n += observed.n
    total += observed.wins - observed.n * baseline.wins / baseline.n
  }
  return total / n
}

function skillChanges(stats, hero) {
  const baseline = stats.baselineSkills
  const tuned = stats.tunedSkills
  return [...new Set([...Object.keys(baseline), ...Object.keys(tuned)])].map(id => {
    const earlier = baseline[id] || { uses: 0, windows: 0 }
    const later = tuned[id] || { uses: 0, windows: 0 }
    return { name: id.slice(hero.length + 1), countChange: (later.uses - earlier.uses) / stats.pairs, earlier, later }
  }).sort((a, b) => Math.abs(b.countChange) - Math.abs(a.countChange))
}

const clearsThreshold = stats => stats.gain >= criterion.minimumGain && stats.gain >= criterion.minimumZ * stats.se

for (const hero of Object.keys(plan).sort()) {
  for (const [mode, blend] of Object.entries(plan[hero])) {
    const stats = qualification.results[hero][mode][blend]
    const promote = clearsThreshold(stats)
    if (promote) (published[hero] ||= {})[mode] = blend
    rows.push({
      ...stats,
      hero, name: names.get(hero), mode, modeName: modeNames.get(mode), blend, priorLift: oldLift(hero, mode),
      baseline: stats.base / stats.pairs, tuned: stats.tuned / stats.pairs,
      promote, skills: skillChanges(stats, hero),
    })
  }
}

fs.mkdirSync(report, { recursive: true })
write(path.join(report, 'hero-calibration-v1.json'), pilot)
write(path.join(report, 'hero-qualification-v1.json'), qualification)
const borderlinePath = path.join(runtime, 'hero-borderline-confirmation.json')
if (fs.existsSync(borderlinePath)) {
  const borderline = read(borderlinePath)
  write(path.join(report, 'hero-borderline-confirmation.json'), borderline)
  for (const spec of borderline.schedule) {
    const { hero, mode, alternatives: [blend] } = spec
    const stats = borderline.results[hero][mode][blend]
    const promote = clearsThreshold(stats)
    if (promote) (published[hero] ||= {})[mode] = blend
    confirmations.push({ ...stats, hero, name: names.get(hero), mode, modeName: modeNames.get(mode), blend, promote,
      skills: skillChanges(stats, hero) })
  }
}

for (const key of ['normal', 'companions', 'confirmation']) {
  const source = path.join(runtime, 'hero-phys-' + key + '.json')
  if (!fs.existsSync(source)) continue
  const cohort = read(source)
  write(path.join(report, 'hero-phys-' + key + '.json'), cohort)
  physRuns[key] = Object.fromEntries(Object.entries(cohort.results.hero_073).map(([mode, variants]) => {
    const stats = variants['1']
    const promote = key === 'confirmation' && clearsThreshold(stats)
    if (promote) (published.hero_073 ||= {})[mode] = {
      blend: 1, recipe: 'phys-cycle', requiresCharacters: ['hero_060', 'hero_072'], seats: mode === 'free' ? 4 : 3,
    }
    return [mode, { ...stats, promote, skills: skillChanges(stats, 'hero_073') }]
  }))
}
const promotion = { criterion, published, rows, confirmations, physRuns,
  pairedGames: [...rows, ...confirmations, ...Object.values(physRuns).flatMap(Object.values)].reduce((sum, row) => sum + 2 * row.pairs, 0) }
write(path.join(report, 'hero-specialization.json'), promotion)
const contents = [
  '# 三中杀复杂角色专项调参', '',
  '以原五模式强度报告筛选持续偏弱的复杂角色。每场只有焦点角色的策略变化。固定该角色的座位、身份、其余角色、牌包和牌序，同一份初始牌局分别用原大师和专项大师打一遍。其他座位始终使用原大师。表中的胜负只统计焦点角色。', '',
  '先在五种模式中比较 65% 和 100% 专项评分。对每个角色选择一个最有希望的模式。如果另一模式的校准差值至少为 3 个百分点，且区间整体高于零，也安排独立复测。正式复测完全换种子。上线门槛为至少 +1.5 个百分点且差值达到 3.3 个标准误。', '',
  '| 角色 | 模式 | 原联赛同身份差值 | 完成对数 | 原大师 | 专项大师 | 差值与 95% 区间 | 决策变化对数 | 上线 |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
]
for (const row of rows) contents.push(
  '| ' + [row.name, row.modeName, pp(row.priorLift), count(row.pairs), pct(row.baseline), pct(row.tuned),
    pp(row.gain) + ' [' + row.interval.map(pp).join(', ') + ']', count(row.changed), row.promote ? '启用' : '—'].join(' | ') + ' |',
)
contents.push('', '差值单位为百分点，原联赛列以同模式、同身份的全角色平均值为参照。组队、斗地主和身份局按游戏结算的阵营胜负记分。', '',
  '## 候选动作和技能使用', '',
  '| 角色及模式 | 变化最大的技能选择 | 原大师选择 / 可选窗口 | 专项大师选择 / 可选窗口 |',
  '| --- | --- | ---: | ---: |')
for (const row of rows) {
  for (const skill of row.skills.slice(0, 2)) {
    contents.push('| ' + [row.name + ' · ' + row.modeName, skill.name, count(skill.earlier.uses) + ' / ' + count(skill.earlier.windows),
      count(skill.later.uses) + ' / ' + count(skill.later.windows)].join(' | ') + ' |')
  }
}
contents.push('', '可选窗口按引擎给出的本角色技能候选计数。对局轨迹和长度可能随策略变化，两列使用量同时包含直接决策改变和后续对局变化。', '',
  '[五模式校准](ai/hero-calibration-v1.json) · [独立复测](ai/hero-qualification-v1.json) · [角色、身份与技能指标](ai/hero-specialization.json)', '')
if (confirmations.length) {
  contents.push('## 临界候选再复测', '',
    '首次独立样本中，四个组合差值超过两个百分点且 95% 区间高于零。另换种子复测后，仍以相同的上线门槛判断。', '',
    '| 角色 | 模式 | 完成对数 | 差值与 95% 区间 | 上线 |', '| --- | --- | ---: | ---: | --- |')
  for (const row of confirmations) contents.push('| ' + [row.name, row.modeName, count(row.pairs),
    pp(row.gain) + ' [' + row.interval.map(pp).join(', ') + ']', row.promote ? '启用' : '—'].join(' | ') + ' |')
  contents.push('', '[临界候选再复测数据](ai/hero-borderline-confirmation.json)', '')
}
if (Object.keys(physRuns).length) {
  contents.push('## 巨佬的机制暴露复测', '',
    '第一套 Phys／Bio 调整在身份局只改变了 37 对的行动，整体胜率点估计为零。第二套依据公开牌区、可支付标记、下一名摸牌者与备用手牌，用低代价的移除和回牌触发轮换收益。分别测试随机阵容，以及运动员 qyc 和李义国固定同桌的阵容。两名角色会自然触发印牌或新增实体牌，测试沿用真实结算。固定阵容的复测更换种子并调换两名陪测角色的入座顺序。', '',
    '| 阵容 | 模式 | 完成对数 | 原大师 | 专项大师 | 差值与 95% 区间 | 原 Phys 次数 | 调整后 Phys 次数 | 上线 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |')
  const cohorts = { normal: '随机阵容', companions: '固定阵容', confirmation: '固定阵容独立复测' }
  for (const [key, byMode] of Object.entries(physRuns)) {
    for (const [mode, stats] of Object.entries(byMode)) contents.push('| ' + [
      cohorts[key], modeNames.get(mode), count(stats.pairs), pct(stats.base / stats.pairs), pct(stats.tuned / stats.pairs),
      pp(stats.gain) + ' [' + stats.interval.map(pp).join(', ') + ']',
      count(stats.baselineSkills['hero_073:Phys']?.uses || 0), count(stats.tunedSkills['hero_073:Phys']?.uses || 0),
      stats.promote ? '限该阵容及人数' : '—',
    ].join(' | ') + ' |')
  }
  contents.push('', '固定阵容的结果反映印牌密集环境，适用范围以表中的玩法及阵容为准。', '',
    '[随机阵容](ai/hero-phys-normal.json) · [固定阵容校准](ai/hero-phys-companions.json) · [固定阵容确认](ai/hero-phys-confirmation.json)', '')
}
if (process.argv.includes('--publish')) {
  const deploymentFile = path.join(root, 'models', 'decision-tree', 'deployment.json')
  const deployment = read(deploymentFile)
  write(deploymentFile, { ...deployment, heroes: published })
}
fs.writeFileSync(path.join(root, 'reports', '三中杀复杂角色专项调参.md'), contents.join('\n'))
console.log(JSON.stringify({ published, pairs: promotion.pairedGames / 2, combinations: rows.length }))
