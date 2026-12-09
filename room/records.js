function createRecord(room, characterNames) {
  const game = room.game
  const result = game.result
  return {
    id: room.matchId,
    startedAt: game.startedAt,
    finishedAt: game.finishedAt,
    mode: game.mode,
    ...(game.landlordBid ? { bid: game.landlordBid, auction: room.auction?.calls || [] } : {}),
    packs: game.packs,
    rounds: game.turn.number,
    side: result.side,
    reason: result.reason,
    manualActions: room.manualActions,
    players: game.players.map(player => ({
      id: player.id,
      name: player.name,
      characterId: player.characterId,
      characterName: characterNames.get(player.characterId),
      role: player.role,
      ...(player.life ? { team: player.team, life: player.life, lineup: player.lineup,
        lineupNames: player.lineup.map(id => characterNames.get(id) || id) } : {}),
      won: result.winnerIds.includes(player.id),
      bot: Boolean(player.isBot),
      difficulty: player.difficulty || null,
    })),
  }
}

function csvCell(value) {
  let text = String(value ?? '')
  if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(text)) text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

function exportRecords(room, format) {
  if (format === 'json') {
    return {
      filename: '三中杀-' + room.code + '.json',
      mime: 'application/json;charset=utf-8',
      content: JSON.stringify({ room: room.code, matches: room.records }, null, 2),
    }
  }
  if (format !== 'csv') throw new Error('请选择 CSV 或 JSON。')

  const hasDouble = room.records.some(match => match.mode === 'doubleTeams')
  const rows = [[
    '对局编号', '开始时间', '结束时间', '模式', '卡包', '回合数',
    '胜方', '玩家', '角色', '身份', '获胜', '机器人难度', '手动裁定次数', '结束原因',
    ...(hasDouble ? ['阵营', '结束时命次'] : []),
  ]]
  for (const match of room.records) {
    for (const player of match.players) {
      rows.push([
        match.id, match.startedAt, match.finishedAt, match.mode, match.packs.join('、'),
        match.rounds, match.side, player.name, player.lineupNames?.join(' → ') || player.characterName || player.characterId,
        player.role, player.won ? '是' : '否', player.difficulty, match.manualActions,
        match.reason,
        ...(hasDouble ? [player.team, player.life] : []),
      ])
    }
  }
  return {
    filename: '三中杀-' + room.code + '.csv',
    mime: 'text/csv;charset=utf-8',
    content: '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
  }
}

module.exports = { createRecord, exportRecords }
