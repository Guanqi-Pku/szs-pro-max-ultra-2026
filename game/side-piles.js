const piles = [
  ['entangledPile', '纠缠'], ['guard', '警'], ['urge', '冲'], ['study', '渐秃'],
  ['original', '原神'], ['student', '选拔'], ['funds', '理财'], ['piao', '白嫖'],
  ['arrogance', '傲谦'], ['poison', '毒'], ['pledgeTurn', '弃尊'], ['returnToHandAtTurnClose', '造秃'],
  ['aidFrom', '援助'], ['hiddenEndurance', '隐忍'], ['dancer', '舞'], ['hair', '发型'],
  ['authority', '权'], ['physicallyRemoved', '移出游戏'], ['campusAgent', 'Agent 技能'], ['divineWatch', '神望'],
]

function identify(card) {
  if (card.physicallyRemoved && ['Phys', 'Bio'].includes(card.sidePileOrigin)) {
    return ['removed-' + card.sidePileOrigin, card.sidePileOrigin + ' · 移出游戏']
  }
  return piles.find(([key]) => Boolean(card[key]))
}

function isEntanglement(card) {
  // 未标记的旧版纠缠牌没有技能字段。
  return Boolean(card.entangledPile || !identify(card))
}

function sidePilesForViewer(entry, self) {
  const groups = new Map()
  for (const card of entry.sideCards) {
    const [id, label] = identify(card) || (entry.characterId === 'hero_004' ? piles[0] : ['other', '角色旁'])
    if (!groups.has(id)) groups.set(id, { id, label, members: [] })
    groups.get(id).members.push(card)
  }
  return [...groups.values()].map(({ id, label, members }) => {
    const topOnly = id === 'funds' || id === 'hair'
    const top = topOnly ? members.at(-1) : null
    const isPublic = card => topOnly ? card === top : !card.hidden && (card.public || card.physicallyRemoved)
    const faceUp = members.filter(isPublic).length
    const cards = members.filter(card => isPublic(card) || (self && !topOnly && !card.hidden))
    return { id, label, count: members.length, faceUp, faceDown: members.length - faceUp, cards }
  })
}

function clearSidePile(card) {
  for (const [id] of piles) delete card[id]
  delete card.sidePileOrigin
  delete card.hidden
  delete card.public
  delete card.playableSide
}

module.exports = { sidePilesForViewer, isEntanglement, clearSidePile }
