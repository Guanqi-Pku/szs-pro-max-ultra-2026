
import { button, h } from './components.js';

const agentNames = { master: '本机大师', openai: 'OpenAI', jev: '外部 Jev', 'jev-local': '内建 Jev', external: '外部 Agent' };
const chatModes = { off: '关闭', read: '只读', reply: '被点名时回复', proactive: '可主动发言' };

function chatModeOptions(selected) {
  return Object.entries(chatModes).map(([id, label]) =>
    '<option value="' + id + '"' + (id === selected ? ' selected' : '') + '>' + label + '</option>').join('');
}

export function agentRoster(room) {
  const agents = room.players.filter(player => player.isAgent);
  if (!agents.length) return '';
  return `<ul class="agent-seats">${agents.map(player => {
    const status = player.agentStatus === 'fallback' ? '大师托管' : player.connected ? '已入座' : '待连接';
    return `<li><div><strong>${h(player.name)}</strong><small>${h(agentNames[player.agentKind] || '外部 Agent')} · ${status}</small></div>
      <div class="agent-seat-actions">
        ${player.canManageAgent ? `<label class="agent-chat-mode-label">聊天
          <select data-agent-chat="${h(player.id)}" aria-label="${h(player.name)} 的聊天权限">
            ${chatModeOptions(player.agentChatMode)}
          </select></label>` : `<small>聊天 · ${h(chatModes[player.agentChatMode])}</small>`}
        ${player.canManageAgent && player.agentKind === 'jev' ? button('生成 Jev 邀请', 'agent-invite-jev', { value: player.id, variant: 'quiet' }) : ''}
        ${player.canManageAgent && player.agentKind === 'openai' ? button('更新 Key', 'agent-edit', { value: player.id, variant: 'quiet' }) : ''}
        ${player.canManageAgent ? button('撤销席位', 'revoke-agent', { value: player.id, variant: 'quiet' }) : ''}
      </div></li>`;
  }).join('')}</ul>`;
}

function serverChoices(room) {
  return [
    room.shareOrigin && { value: room.shareOrigin, label: '公网 HTTPS' },
    { value: location.origin, label: '当前打开的地址' },
    room.lanOrigin && { value: room.lanOrigin, label: '同一局域网' },
  ].filter(Boolean).filter((entry, index, list) => list.findIndex(item => item.value === entry.value) === index);
}

export function agentConfig(credential, room, preferred) {
  const available = serverChoices(room);
  const server = available.find(item => item.value === preferred)?.value || available[0].value;
  const base = server + '/api/agent';
  return { server, room: credential.room, agentToken: credential.agentToken, playerId: credential.playerId,
    invite: credential.invite, connect: base + '/connect', rules: base + '/rules',
    state: base + '/' + credential.room + '/state', action: base + '/' + credential.room + '/action' };
}

export function jevInstructions(config) {
  const methods = config.invite ? [
    '如果工具列表里有 sanzhong_join，调用一次并传 invite：' + config.invite + '。之后使用 sanzhong_state、sanzhong_choose、sanzhong_chat。',
    '否则用 HTTP 或终端 POST ' + config.connect + '，Content-Type: application/json，正文 ' + JSON.stringify({ invite: config.invite }) + '。只领取一次。记住返回的 connection.agentToken，后续请求用 Authorization: Bearer <agentToken>。',
  ] : ['用 Authorization: Bearer ' + config.agentToken + ' 访问下列状态与操作接口。'];
  return [
    '请接入三中杀并控制房间 ' + config.room + ' 里的这个席位。先完成连接并告诉我已入座，然后继续根据对局状态操作。',
    ...methods,
    '状态：GET ' + config.state + '。guide.heroes 有相关角色技能。等待时可每秒查询一次，轮到你时用 next.choices 选编号。',
    '操作：POST ' + config.action + '，Content-Type: application/json，正文 {"choice":编号,"revision":next.revision}。收到版本过期时重新读取状态。next.choices 为空时继续等待或处理聊天。',
    '聊天：按 room.agentChat.mode 执行。off 不读不发，read 只看 room.chat。reply 可对 room.agentChat.unanswered 中的消息回复，POST 同一操作地址，正文 {"text":"你的回复","replyTo":"消息ID"}。proactive 还能以 {"text":"消息"} 主动发言。请勿披露本席私有牌局信息，也不要重复回应同一条消息。',
    '这局结束、席位撤销或我让你停下时停止轮询。用 MCP 接入时可调用 sanzhong_pause 停止在线心跳。',
  ].join('\n');
}

function keyForm(playerId) {
  return `<form class="dialog-form agent-key-form" data-form="${playerId ? 'agent-key' : 'agent-openai'}">
    ${playerId ? `<input type="hidden" name="playerId" value="${h(playerId)}">` : ''}
    <label class="field"><span>OpenAI API Key</span><input name="apiKey" id="agent-api-key" type="password" maxlength="512" placeholder="sk-…" autocomplete="off" spellcheck="false" required></label>
    ${!playerId ? `<label class="field"><span>聊天权限</span><select name="chatMode" aria-label="OpenAI Agent 聊天权限">
      ${chatModeOptions('reply')}</select></label>` : ''}
    <p class="muted">Key 仅用于本次服务运行。允许读取聊天时，模型也会收到近期公共聊天。</p>
    <button class="button button--primary" type="submit">${playerId ? '更新连接' : '加入 OpenAI Agent'}</button>
  </form>`;
}

export function agentPanel(room, modal) {
  const config = modal.credential && agentConfig(modal.credential, room, modal.agentOrigin);
  const editing = room.players.find(player => player.id === modal.editing && player.canManageAgent && player.agentKind === 'openai');
  return `
    ${config?.invite ? `<section class="jev-quick">
      <ol><li>把下面的入座指令复制给 Jev，发送后让它调用工具。</li><li>席位显示「已入座」后开始选将。</li></ol>
      <label class="field"><span>Jev 要访问的服务器地址</span><select id="jev-origin">${serverChoices(room).map(item =>
        `<option value="${h(item.value)}"${config.server === item.value ? ' selected' : ''}>${h(item.label + ' · ' + item.value)}</option>`).join('')}</select></label>
      <label class="field"><span>入座指令</span><textarea class="agent-credential" id="agent-credential" rows="5" readonly spellcheck="false">${h(jevInstructions(config))}</textarea></label>
      <div class="dialog-actions">${button('复制给 Jev', 'copy-jev', { variant: 'primary' })}</div>
      <p class="muted">邀请可领取一次，15 分钟有效。云端 Jev 请选择其能访问的公网 HTTPS 地址。</p>
    </section>` : config?.agentToken ? `<label class="field"><span>外部 Agent 接入配置</span>
      <textarea class="agent-credential" id="agent-credential" rows="7" readonly spellcheck="false">${h(JSON.stringify(config, null, 2))}</textarea></label>
      <div class="dialog-actions">${button('复制连接配置', 'copy-agent', { variant: 'ghost' })}
       ${button('复制接入指令', 'copy-jev', { variant: 'primary' })}</div>` : ''}
    ${editing ? keyForm(editing.id) : ''}
    ${room.canAddAgent && !config && !editing ? `<div class="agent-choices">
      <section><h3>内建 Jev</h3><p>使用本机大师策略自动选将、叫分和打牌，也能在房间里回复和发起话题。</p>
        ${button('一键加入 Jev', 'agent-add-jev', { variant: 'primary' })}</section>
      <section><h3>OpenAI Agent</h3><p>使用模型打牌和聊天。和 Jev 一样，可以设置只读、回复或主动发言。</p>${keyForm()}</section>
      <details class="agent-external"><summary>外部 Agent 接入</summary>
        <div class="agent-seat-actions">${button('创建外部 Jev 席位', 'agent-add-external-jev', { variant: 'ghost' })}
          ${button('创建通用席位', 'agent-add-external', { variant: 'quiet' })}</div></details>
    </div>` : ''}
    <div id="agent-roster">${agentRoster(room)}</div>
    <p class="muted"><a href="/jev-help.html" target="_blank" rel="noopener">Jev 入座教程</a> · <a href="/agent-protocol.html" target="_blank" rel="noopener">API 协议</a></p>`;
}
