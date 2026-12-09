const tiers = ['easy', 'normal', 'hard', 'expert']

function calibrateDraft(study) {
  const profiles = {}
  for (const [mode, details] of Object.entries(study.modes)) {
    const heroes = [...details.heroes].sort((first, second) => first.hero - second.hero)
    const meanOutput = heroes.reduce((sum, hero) => sum + hero.dealtPerGame, 0) / heroes.length
    const pair = new Map(details.pairs.ally.map(row => [row.hero + ':' + row.other, row.shrunkPp]))
    profiles[mode] = {
      strengths: heroes.map(hero => ({
        lift: Math.max(-25, Math.min(25, hero.liftPp)),
        output: Math.max(-8, Math.min(8, 5 * (hero.dealtPerGame / (meanOutput || 1) - 1))),
      })),
      pair,
    }
  }
  return profiles
}

function draftFixtures(indices, random, shuffle, quick) {
  const fixtures = []
  const batches = quick ? 4 : 480
  for (const [mode, poolSize, groups] of [['duel', 3, 2], ['teams', 5, 2], ['identity', 3, 5]]) {
    for (let batch = 0; batch < batches; batch++) {
      fixtures.push({
        mode, draft: true, poolSize, groups, copies: indices.length, tier: tiers[batch % tiers.length],
        ring: shuffle([...indices], random),
        positions: shuffle([...indices], random).slice(0, poolSize * groups),
      })
    }
  }
  return fixtures
}

function sample(options, random, temperature) {
  const peak = Math.max(...options.map(option => option.value))
  const weights = options.map(option => Math.exp((option.value - peak) / temperature))
  let cursor = random() * weights.reduce((sum, weight) => sum + weight, 0)
  for (let index = 0; index < weights.length; index++) {
    cursor -= weights[index]
    if (cursor <= 0) return [...options[index].heroes]
  }
  return [...options.at(-1).heroes]
}

function draftLineup(fixture, variant, profiles, random, shuffle) {
  const { mode, ring, positions, poolSize, groups } = fixture
  const { strengths, pair } = profiles[mode]
  const choices = []
  for (let group = 0; group < groups; group++) {
    const pool = positions.slice(group * poolSize, (group + 1) * poolSize)
      .map(offset => ring[(variant + offset) % ring.length])
    const exploratory = random() < 0.24
    const style = 0.65 + 0.65 * random()
    const score = hero => strengths[hero].lift + style * strengths[hero].output
    const options = []
    for (const [index, hero] of pool.entries()) {
      if (mode !== 'teams') {
        options.push({ heroes: [hero], value: score(hero) })
        continue
      }
      for (const other of pool.slice(index + 1)) {
        const first = pair.get(hero + ':' + other) ?? 0
        const second = pair.get(other + ':' + hero) ?? 0
        options.push({ heroes: [hero, other], value: (score(hero) + score(other)) / 2 + 0.35 * (first + second) })
      }
    }
    const temperature = fixture.tier === 'easy' ? 19 : fixture.tier === 'normal' ? 17 : fixture.tier === 'hard' ? 15 : 13
    const selected = exploratory ? [...options[Math.floor(random() * options.length)].heroes] :
      sample(options, random, temperature)
    choices.push({ pool, selected: shuffle(selected, random), policy: exploratory ? 'random' : 'weighted' })
  }
  const lineup = mode === 'teams'
    ? [choices[0].selected[0], choices[1].selected[0], choices[0].selected[1], choices[1].selected[1]]
    : choices.flatMap(choice => choice.selected)
  return { lineup, choices }
}

module.exports = { calibrateDraft, draftFixtures, draftLineup }
