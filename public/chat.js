const dock = document.querySelector('#room-chat');
const toggle = dock.querySelector('summary');
const log = dock.querySelector('#chat-log');
const input = dock.querySelector('#chat-text');
const submit = dock.querySelector('button[type="submit"]');
const controls = dock.querySelector('#chat-agent-controls');
const target = dock.querySelector('#chat-target');
const agentSettings = dock.querySelector('#chat-agent-settings');
let targetSignature = '';
const status = dock.querySelector('#chat-status');
let roomCode = null;
let newest = '';
let unread = 0;
let connected = false;
let sending = false;

function updateControls() {
  toggle.textContent = unread && !dock.open ? '房间聊天 · ' + unread : '房间聊天';
  input.disabled = !connected;
  submit.disabled = !connected || sending;
  target.disabled = !connected;
}

export function updateChat(room, online) {
  connected = online;
  dock.hidden = !room;
  if ((room?.code || null) !== roomCode) {
    roomCode = room?.code || null;
    dock.open = false;
    unread = 0;
    newest = '';
    input.value = '';
    targetSignature = '';
    log.replaceChildren();
    status.textContent = '';
  }
  const agents = room?.players.filter(player => player.isAgent) || [];
  controls.hidden = !agents.length;
  agentSettings.hidden = !agents.some(player => player.canManageAgent);
  const callable = agents.filter(player => ['reply', 'proactive'].includes(player.agentChatMode));
  const signature = JSON.stringify(callable.map(({ id, name }) => [id, name]));
  if (signature !== targetSignature) {
    const selected = target.value;
    target.replaceChildren(new Option('全桌', ''), ...callable.map(player => new Option('@' + player.name, player.id)));
    if (callable.some(player => player.id === selected)) target.value = selected;
    targetSignature = signature;
  }
  if (room) {
    const history = room.chat || [];
    const start = newest ? history.findIndex(message => message.id === newest) : -1;
    if (start < 0) log.replaceChildren();
    for (const message of history.slice(start + 1)) addChatMessage(message, false);
  }
  updateControls();
}

export function addChatMessage(message, notify = true) {
  if (!message || newest === message.id || log.querySelector('[data-chat-id="' + CSS.escape(message.id) + '"]')) return;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 36;
  const row = document.createElement('li');
  row.dataset.chatId = message.id;
  const author = document.createElement('strong');
  author.textContent = message.name;
  const time = document.createElement('time');
  const date = new Date(message.time);
  time.dateTime = message.time;
  time.textContent = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const body = document.createElement('p');
  body.textContent = message.text;
  row.append(author, time);
  if (message.isAgent || message.agentTargetName || message.replyTo) {
    const tag = document.createElement('span');
    tag.className = 'chat-message-tag';
    if (message.isAgent) tag.textContent = message.replyTo ? 'Agent 回复' : 'Agent 发言';
    else tag.textContent = '@' + message.agentTargetName;
    row.append(tag);
  }
  row.append(body);
  log.append(row);
  if (log.childElementCount > 100) log.firstElementChild.remove();
  if (atBottom) log.scrollTop = log.scrollHeight;
  newest = message.id;
  if (notify && !dock.open) unread++;
  updateControls();
}

dock.addEventListener('toggle', () => {
  if (dock.open) {
    unread = 0;
    log.scrollTop = log.scrollHeight;
  }
  updateControls();
});

export function bindChat(socket) {
  dock.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || sending || !socket?.connected) return;
    const submittedRoom = roomCode;
    sending = true;
    updateControls();
    socket.timeout(8500).emit('room:chat', { text, ...(target.value ? { agentTargetId: target.value } : {}) }, (error, result) => {
      sending = false;
      updateControls();
      if (roomCode !== submittedRoom) return;
      if (error || !result?.ok) {
        status.textContent = result?.error || '消息发送超时，请稍后重试。';
      } else {
        if (input.value.trim() === text) input.value = '';
        status.textContent = '';
      }
    });
  });
}
