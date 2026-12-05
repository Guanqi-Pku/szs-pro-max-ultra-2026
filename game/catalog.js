const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const csv = require('csv-parser')
const { packs, cardDefinitions } = require('./cards')
const { skillInfo } = require('./skills')

const modes = [
  { id: 'identity', name: '身份局', minPlayers: 3, maxPlayers: 10 },
  { id: 'duel', name: '一对一', minPlayers: 2, maxPlayers: 2 },
  { id: 'teams', name: '组队对抗', minPlayers: 4, maxPlayers: 6, playerCounts: [4, 6] },
  { id: 'free', name: '自由混战', minPlayers: 2, maxPlayers: 10 },
]

// Use the original data file as the source of truth for names and skill text.
const characters = {}
const parser = csv({ mapHeaders: ({ header }) => header.replace(/^\ufeff/, '').trim() })
parser.on('data', (row) => {
  if (!row.id) return
  const description = row.skills.trim()
  characters[row.id] = {
    id: row.id,
    name: row.name,
    hp: Number(row.max_hp),
    maxHp: Number(row.max_hp),
    initialHp: Number(row.init_hp),
    nation: row.nation,
    description,
    skills: skillInfo(row.id, description),
  }
})
parser.write(readFileSync(join(__dirname, '../data/characters.csv')))
parser.end()

function getCatalog() {
  return JSON.parse(JSON.stringify({
    characters: Object.values(characters),
    packs,
    modes,
    cards: Object.values(cardDefinitions),
  }))
}

module.exports = { getCatalog, modes, characters }
