const titles = [
  '月亮|玩乐', '化解|牌上限', '贴贴', '纠缠|原谅', '鸡汤|秃头|收大小本', '留作业|巧克力', '八卦|估分', '绝顶|背书',
  '共舞|摸鱼', '唤雷|御雷|降雷|伏雷', '战争践踏|粉碎', '晦气|贵妃', '孝道|卓越', '假压|抄词', '体能|警觉', '奇算|逻辑',
  '兽力|反咬', '统筹|秃头|放弃（限定技）|榜样的力量', '自律|纵欲', '秋成|复读', '热血|渐秃|勤学|成长|自学|领导', '原神|启动',
  '选拔|停课|独占', '偏科|补习', '贤助|护发|生发', '理财|书记', '双面|二阴', '头发护理系列|精工', '秃威|智顶|后起', '虫飞|鸡舞',
  '贴心|弃尊|求谅', '对骂|被吵|删除', '老大|消息|手眼通天', '住院|极限', '起舞|决斗|不倦', '严肃|金牌', '欻|熬夜', '白嫖',
  '白眼|狂暴', '扒垃圾|捡垃圾', '大个|大傻', '摔跤|胜利|愤怒', '葡萄|吃厌', '规矩|文明', '分贝|巡查', '任劳|任怨|报酬',
  '咆哮|愤怒', '英姿|名医', '夺旗|校长', '傲谦', '震慑|冷漠', '阴间|怒进', '苟|奶', '跑步|引诱', '火候|下毒', '蛰伏|隐忍|攻心',
  '爱信不信|连营', '舞王|僵尸', '出题|反向指定', '瘦身|锻炼|健康|踢球|围攻', '脊梁|杰青', '干扰|锻炼', '药理|基金', '生发|变换',
  '礼贤|书记|禅让', '得权|权力|校长', '蝴蝶|优秀', '教务|四杰', '宴请|赋卡|秃头', '造秃|求援', '升迁|执教|师道|铁腕治校', '贪赃|落马',
  'Phys|Bio', '文数|杨明轩小盆友', '神观|神取|神望', '营养|消毒|美食|新食堂', 'Vibe Research|群师|宗师',
]

const registry = new Map()

function characterId(number) {
  return `hero_${String(number).padStart(3, '0')}`
}

function register(number, title, definition) {
  const id = `${characterId(number)}:${title}`
  registry.set(id, { id, title, ...definition })
  return id
}

function skillInfo(id, text) {
  const index = Number(id.slice(5)) - 1
  const list = titles[index]?.split('|') || []
  const normalized = text.replace('【升迁•', '【升迁】•').replaceAll('\u200b', '')
  const manualSplit = {
    hero_002: ['你的手牌上限'],
    hero_059: ['若场上角色大于2'],
  }[id]
  if (manualSplit) {
    const boundary = normalized.indexOf(manualSplit[0])
    return list.map((name, i) => getSkillInfo(id, name, (i === 0 ? normalized.slice(0, boundary) : normalized.slice(boundary)).trim()))
  }
  let offset = 0
  const sections = list.map((name) => {
    const marker = `【${name}】`
    const at = normalized.indexOf(marker, offset)
    if (at >= 0) offset = at + marker.length
    return { name, at, length: marker.length }
  })
  return sections.map(({ name, at, length }, i) => {
    const end = sections.slice(i + 1).find((section) => section.at > at)?.at
    const description = at >= 0 ? normalized.slice(at + length, end).trim() : normalized
    return getSkillInfo(id, name, description)
  })
}

function getSkillInfo(id, name, description) {
  const definition = registry.get(`${id}:${name}`)
  return {
    id: `${id}:${name}`,
    name,
    description: description || '原角色表只列出技能名，具体效果由房主裁定。',
    kind: definition?.kind || 'manual',
    ...(definition?.note ? { note: definition.note } : {}),
  }
}

function enabled(context) {
  const { state, player } = context
  const number = state.turn?.number || 0
  if (!player?.alive || (player.flags.silencedUntil >= number && number > 0)) return []
  const names = titles[Number(player.characterId.slice(5)) - 1]?.split('|') || []
  return [...names.map((name) => `${player.characterId}:${name}`), ...player.extraSkills]
    .filter((id) => !player.disabledSkills.includes(id))
    .map((id) => registry.get(id))
    .filter(Boolean)
}

function modify(name, context, value) {
  return enabled(context).reduce((result, definition) => definition.hooks?.[name]?.(context, result) ?? result, value)
}

function modifyGlobal(name, context, value) {
  let result = value
  for (const owner of context.api.living(context.state)) {
    const globalContext = { ...context, owner, subject: context.player, player: owner }
    for (const definition of enabled(globalContext)) {
      result = definition.globalHooks?.[name]?.(globalContext, result) ?? result
    }
  }
  return result
}

function getEvents(name, context) {
  const results = enabled(context).flatMap((definition) => definition.events?.[name]?.(context, definition.id) || [])
  for (const owner of context.api.living(context.state)) {
    const globalContext = { ...context, owner, subject: context.player, player: owner }
    results.push(...enabled(globalContext).flatMap((definition) => definition.globalEvents?.[name]?.(globalContext, definition.id) || []))
  }
  return results
}

function getSkillActions(context, response = false) {
  return enabled(context).flatMap((definition) => {
    const describe = response ? definition.responses : definition.actions
    return (describe?.(context, definition.id) || [])
      .map((details) => ({ type: 'skill', skillId: definition.id, ...details }))
  })
}

function getTransforms(context, card) {
  return enabled(context).flatMap((definition) =>
    (definition.transforms?.(context, card) || []).map((as) => ({ as, skillId: definition.id })))
}

function onConversion(context, action, card) {
  const definition = registry.get(action.skillId)
  if (definition) {
    definition.onConversion?.(context, action, card)
    notifyBorrowedSkill(context, action.skillId)
  }
}

function resolveSkill(context, action) {
  const definition = registry.get(action.skillId)
  if (!definition?.resolve) return
  const result = definition.resolve(context, action)
  if (!context.data || context.pending?.kind === 'skill') {
    if (!context.pending || context.pending.kind === 'skill' || result) notifyBorrowedSkill(context, action.skillId)
  }
  return result
}

function notifyBorrowedSkill({ state, player, api }, skillId) {
  if (player.flags.recruits?.some((relation) => relation.skillId === skillId)) {
    api.queue(state, { type: 'skillEvent', name: 'skillActivated', playerId: player.id, skillId })
  }
}

function offer(player, skillId, options, prompt, data = {}) {
  if (!options.length) return null
  return { type: 'skillOffer', playerId: player.id, skillId, options, prompt, data }
}

function skillEffect(player, skillId, action = {}, data = {}) {
  return { type: 'skillEffect', playerId: player.id, skillId, action, data }
}

function attachSkillModule(configure) {
  configure({ register, characterId, offer, skillEffect })
}

module.exports = {
  skillInfo, modify, modifyGlobal, getEvents, getSkillActions, getTransforms, onConversion,
  resolveSkill, attachSkillModule, offer, skillEffect,
}
