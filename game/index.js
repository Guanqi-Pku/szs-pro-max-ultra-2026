const { attachSkillModule } = require('./skills')

attachSkillModule(require('./skills-early'))
attachSkillModule(require('./skills-middle'))
attachSkillModule(require('./skills-mid-late'))
attachSkillModule(require('./skills-recent'))
attachSkillModule(require('./skills-late'))
attachSkillModule(require('./skills-missing'))

const { createGame, applyAction, getPlayerView, getLegalActions } = require('./engine')
const { getCatalog } = require('./catalog')
const { chooseBotAction } = require('./bots')
const { RuleError } = require('./state')

module.exports = { createGame, applyAction, getPlayerView, getLegalActions, chooseBotAction, getCatalog, RuleError }
