const MODES = ['off', 'read', 'reply', 'proactive']

function modeFor(seat) {
  return seat?.agentChatMode || (seat?.agentManaged ? 'read' : 'proactive')
}

function canReply(mode) {
  return mode === 'reply' || mode === 'proactive'
}

function unanswered(room, seat) {
  if (!canReply(modeFor(seat))) return []
  const chat = room.chat || []
  const answered = new Set(chat.filter(entry => entry.playerId === seat.id).map(entry => entry.replyTo))
  return chat.filter(entry => entry.agentTargetId === seat.id && !entry.isAgent &&
    (!seat.agentChatSince || entry.time >= seat.agentChatSince) && !answered.has(entry.id))
}

function chatTopic(room) {
  if (room.matchId && ['playing', 'finished'].includes(room.stage)) return room.stage + ':' + room.matchId
  return null
}

function localChatReply(room, mention) {
  const mode = room.settings.mode
  const goals = {
    identity: '身份局按自己的身份取胜。主忠消灭反贼和内奸，反贼击杀主公，内奸要成为唯一存活者。',
    doubleTeams: '双命对抗的目标是击败对方主将两条命。第一命阵亡后公开阵营和身份，并换上第二名角色。',
    landlord: '斗地主的地主对两名农民。地主先行动，农民共享胜负。',
    teams: '组队对抗中，消灭敌方阵营即可获胜。',
    duel: '一对一的目标是击败对手。',
    free: '自由混战的目标是成为最后一名存活者。',
  }
  if (!mention) {
    if (room.stage === 'finished') return '这局结束了。想复盘哪一步，可以在聊天里点我的名字。'
    return '开局了。对模式、选将或结算有疑问，可以在聊天里点我的名字。'
  }
  const text = mention.text
  if (/怎么赢|获胜|胜利|玩法|规则|目标|模式/.test(text)) return goals[mode] || '按本桌模式的胜利条件行动。'
  if (/轮到|谁出牌|什么阶段|谁叫分/.test(text)) {
    const id = room.stage === 'bid' ? room.auction.order[room.auction.calls.length] :
      room.game?.pending?.playerId || room.game?.turn.playerId
    const name = room.players.find(player => player.id === id)?.name
    return name ? '当前由 ' + name + ' 操作。' : '暂时没有出牌或叫分窗口，可以先看房间当前阶段。'
  }
  if (/濒死|救援|桃/.test(text)) return '扣除体力后先结算伤害及失去体力触发的技能，再检查濒死。救援阶段可用桃，自己也可用酒自救。'
  if (/杀|闪|无懈/.test(text)) return '杀通常受次数和距离限制，被杀时可以出闪。无懈可击可抵消锦囊的效果。'
  if (/你好|嗨|在吗|hello/i.test(text)) return '我在。可以问我这局怎么赢、轮到谁，或者常见牌怎么结算。'
  return '我可以解释本局的胜利条件、当前操作窗口和常用牌的规则。你想问哪一项？'
}

module.exports = { MODES, modeFor, canReply, unanswered, chatTopic, localChatReply }
