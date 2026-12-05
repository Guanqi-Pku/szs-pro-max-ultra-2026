const SUITS = ['heart', 'spade', 'diamond', 'club']
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']

const packs = [
  { id: 'core', name: '校园基础', description: '进攻、应答、急救、普通计策和身份局用牌。', default: true, required: true },
  { id: 'storm', name: '风雷实验室', description: '火与雷属性、横置传导和回合判定。', default: true },
  { id: 'equipment', name: '器材室', description: '武器、防具和改变距离的器材。', default: true },
  { id: 'campus', name: '社团活动', description: '三中校园故事衍生的合作、夺牌与场上效果。', default: false },
]

function definition(name, type, count, target, description, extra = {}) {
  return { name, type, count, target, description, ...extra }
}

const cardsByPack = {
  core: {
    attack: definition('突袭', 'basic', 28, 'attack', '对攻击范围内一名角色出击。对方可打出闪身，否则受到 1 点伤害。'),
    dodge: definition('闪身', 'basic', 19, 'response', '应答突袭或需要闪身的效果。'),
    heal: definition('急救', 'basic', 11, 'selfHeal', '为自己回复 1 点体力，也可在有角色濒死时帮助其回复体力。'),
    focus: definition('振奋', 'basic', 5, 'focus', '每回合限用一次。下一次突袭命中额外造成 1 点伤害，或在自己濒死时用于自救。'),
    counter: definition('反制', 'trick', 6, 'response', '抵消一次计策结算，也可反制另一张反制。'),
    drawTwo: definition('藏书', 'trick', 6, 'self', '你摸两张牌。'),
    duel: definition('辩论', 'trick', 5, 'other', '目标从自己开始与你轮流打出突袭，先放弃的一方受到对手造成的 1 点伤害。'),
    strip: definition('清点', 'trick', 6, 'otherCards', '弃置一名其他角色的一张牌。'),
    steal: definition('借阅', 'trick', 5, 'adjacentCards', '获得距离不超过 1 的其他角色的一张牌。'),
    raid: definition('突击检查', 'trick', 3, 'allOthers', '其他角色依次打出突袭，否则受到 1 点伤害。'),
    volley: definition('纸飞机雨', 'trick', 3, 'allOthers', '其他角色依次打出闪身，否则受到 1 点伤害。'),
    groupHeal: definition('集体休整', 'trick', 2, 'all', '每名存活角色回复 1 点体力。'),
    supplyDraft: definition('失物招领', 'trick', 2, 'all', '亮出与存活人数等量的牌，由使用者开始按座次各选一张。'),
  },
  storm: {
    fireAttack: definition('炽袭', 'basic', 5, 'attack', '与突袭相同，造成火焰伤害。', { element: 'fire' }),
    thunderAttack: definition('霆袭', 'basic', 6, 'attack', '与突袭相同，造成雷电伤害。', { element: 'thunder' }),
    link: definition('串联', 'trick', 6, 'link', '横置或重置一至两名角色。重铸：将此牌置入弃牌堆，然后摸一张牌。已横置角色间传导属性伤害。'),
    skipPlay: definition('留堂', 'delayed', 4, 'delayOther', '放入一名其他角色的判定区，判定结果非红桃时跳过出牌阶段。'),
    skipDraw: definition('断供', 'delayed', 3, 'delayAdjacent', '放入距离不超过 1 的其他角色的判定区，判定结果非梅花时跳过摸牌阶段。'),
    lightning: definition('雷暴警报', 'delayed', 3, 'delaySelf', '判定为黑桃 2–9 时受到 3 点雷电伤害，否则将此牌传给下家。'),
    fireProbe: definition('火线试探', 'trick', 4, 'otherHand', '目标展示一张手牌。你可弃一张同花色手牌，对其造成 1 点火焰伤害。'),
  },
  equipment: {
    repeater: definition('快发器', 'equipment', 3, 'self', '武器，攻击范围 1。突袭次数不限。', { slot: 'weapon', range: 1 }),
    longbow: definition('远距投射器', 'equipment', 3, 'self', '武器，攻击范围 3。你的突袭无视防具。', { slot: 'weapon', range: 3 }),
    extended: definition('长杆', 'equipment', 3, 'self', '武器，攻击范围 4。', { slot: 'weapon', range: 4 }),
    warAxe: definition('破障锤', 'equipment', 2, 'self', '武器，攻击范围 2。突袭被闪身应答后，可弃两张牌令其命中。', { slot: 'weapon', range: 2 }),
    shield: definition('折射盾', 'equipment', 3, 'self', '防具，需要闪身时可判定，红色视为打出闪身。', { slot: 'armor' }),
    vest: definition('隔热服', 'equipment', 2, 'self', '防具，抵消普通突袭与集体攻击效果，受到的火焰伤害加一。', { slot: 'armor' }),
    barrier: definition('训练护具', 'equipment', 2, 'self', '防具，每次伤害最多为 1，失去此装备时回复 1 点体力。', { slot: 'armor' }),
    boots: definition('疾行鞋', 'equipment', 3, 'self', '你至其他角色的距离减一。', { slot: 'offense' }),
    buffer: definition('隔离带', 'equipment', 3, 'self', '其他角色至你的距离加一。', { slot: 'defense' }),
    badge: definition('社团徽章', 'equipment', 2, 'self', '饰品，手牌上限加一。', { slot: 'accessory' }),
  },
  campus: {
    lab: definition('开放实验', 'trick', 5, 'other', '你与目标各摸一张牌，目标另得一层护盾。'),
    tutoring: definition('课后补习', 'trick', 4, 'other', '给一名角色一层作业标记，其下个摸牌阶段少摸一张。'),
    challenge: definition('社团挑战', 'trick', 4, 'otherHand', '双方各展示点数最高的一张手牌，点数较大的一方摸两张牌。'),
    swap: definition('交换笔记', 'trick', 4, 'otherHand', '你和目标随机互换一张手牌。'),
    firstAidKit: definition('校医箱', 'equipment', 3, 'self', '饰品，你使用急救时额外摸一张牌。', { slot: 'accessory' }),
  },
}

const cardDefinitions = Object.fromEntries(Object.entries(cardsByPack).flatMap(([packId, definitions]) =>
  Object.entries(definitions).map(([kind, card]) => [kind, { ...card, kind, packId }])))

function makeCard(kind, id, suit, rank) {
  const { name, type, description, packId, slot, range, element } = cardDefinitions[kind]
  return { id, kind, name, suit, rank, type, description, packId, slot, range, element }
}

function buildDeck(packIds) {
  return packIds.flatMap((packId, packIndex) =>
    Object.entries(cardsByPack[packId]).flatMap(([kind, card], cardIndex) =>
      Array.from({ length: card.count }, (_, copy) => {
        const suit = SUITS[(copy + cardIndex * 3 + packIndex) % SUITS.length]
        const rank = RANKS[(copy * 7 + cardIndex * 3 + packIndex) % RANKS.length]
        return makeCard(kind, `${kind}-${copy + 1}`, suit, rank)
      })))
}

function isAttack(kind) {
  return ['attack', 'fireAttack', 'thunderAttack'].includes(kind)
}

function isRed(card) {
  return card.suit === 'heart' || card.suit === 'diamond'
}

function rankValue(card) {
  return RANKS.indexOf(card.rank) + 1
}

module.exports = { SUITS, RANKS, packs, cardDefinitions, buildDeck, makeCard, isAttack, isRed, rankValue }
