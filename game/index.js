const { attachSkillModule } = require('./skills')

attachSkillModule(require('./skills-early'))
attachSkillModule(require('./skills-middle'))
attachSkillModule(require('./skills-mid-late'))
attachSkillModule(require('./skills-recent'))
attachSkillModule(require('./skills-late'))
attachSkillModule(require('./skills-missing'))

const { createGame, applyAction, getPlayerView, getLegalActions } = require('./engine')
const { getCatalog } = require('./catalog')
const { chooseBotAction, explainBotAction, chooseBotHero, chooseBotBid } = require('./bots')
const { chooseTrainedBotAction, chooseTrainedBotHero, chooseTrainedBotBid, chooseDoubleTeamLineup } = require('./trained-bots')
const { RuleError } = require('./state')

module.exports = { createGame, applyAction, getPlayerView, getLegalActions, chooseBotAction, explainBotAction, chooseBotHero, chooseBotBid, chooseTrainedBotAction, chooseTrainedBotHero, chooseTrainedBotBid, chooseDoubleTeamLineup, getCatalog, RuleError }
