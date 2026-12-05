import { boardModel, boardPage, cardDialog, chooseHand, chooseTarget, emptyBoardChoice, findCard, playerDialog } from './board.js';
import { button, emptyCatalog, h, skillKinds } from './components.js';
import { catalogDialog, header, helpDialog, homePage, inviteDialog, roomPage, selectionPage } from './lobby.js';
import { forceAction, manualForm } from './manual.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const feedback = document.querySelector('#feedback');
const preferences = { token: 'sanzhong-session-v2', name: 'sanzhong-nickname' };

function readPreference(key) {
  try {
    return localStorage.getItem(preferences[key]) || '';
  } catch {
    return '';
  }
}

function writePreference(key, value) {
  try {
    localStorage.setItem(preferences[key], value);
  } catch {
    // The live connection works when storage is unavailable.
  }
}

function getCode(value) {
  let code = String(value || '').trim();
  try {
    const link = new URL(code);
    if (['http:', 'https:'].includes(link.protocol)) code = link.searchParams.get('room') || '';
  } catch {
    // A room code can also be entered directly.
  }
  code = code.toUpperCase();
  return /^[A-Z0-9]{6}$/.test(code) ? code : '';
}

const draft = {
  name: readPreference('name'),
  code: '',
  invitedCode: getCode(new URL(location.href).searchParams.get('room')),
  difficulty: 'normal',
};

let catalog = emptyCatalog;
let room = null;
let game = null;
let session = {};
let connection = 'loading';
let busy = false;
let characterChoice = '';
let boardChoice = emptyBoardChoice();
let modal = null;
let modalReturnFocus = '';
let lastView = '';
let lastTable = '';
let tableChangedAt = 0;
let feedbackTimeout;

const socket = typeof window.io === 'function'
  ? window.io({ autoConnect: false, auth: { token: readPreference('token') } })
  : null;

function focusKey(element) {
  if (!element?.closest('#app, #dialog')) return '';
  if (element.id) return `#${CSS.escape(element.id)}`;
  for (const attribute of ['data-focus', 'data-setting', 'data-pack', 'data-action']) {
    if (element.hasAttribute(attribute)) {
      const value = element.getAttribute(attribute);
      const item = element.dataset.value ? `[data-value="${CSS.escape(element.dataset.value)}"]` : '';
      return `[${attribute}="${CSS.escape(value)}"]${attribute === 'data-action' ? item : ''}`;
    }
  }
  return '';
}

function restoreFocus(selector, scope) {
  if (selector) scope.querySelector(selector)?.focus({ preventScroll: true });
}

function render() {
  const active = document.activeElement;
  const focus = app.contains(active) ? focusKey(active) : '';
  const caret = active?.matches('input') && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  const handScroll = app.querySelector('#hand-row')?.scrollLeft || 0;
  const revealScroll = Array.from(app.querySelectorAll('.reveal-panel .hand-row'), (row) => [row.id, row.scrollLeft]);
  const logScroll = app.querySelector('#game-log')?.scrollTop || 0;
  const view = room ? `${room.code}:${room.stage}` : draft.invitedCode ? 'invite-home' : 'home';
  const isBusy = busy || connection !== 'online';

  let content;
  if (!room) content = homePage(draft, connection, busy);
  else if (room.stage === 'lobby') content = roomPage(room, session, catalog, draft, isBusy);
  else if (room.stage === 'select') content = selectionPage(room, session, catalog, characterChoice, isBusy);
  else if (game) content = boardPage(game, room, session, catalog, boardChoice, isBusy);
  else content = '<main id="main" class="shell loading" tabindex="-1"><p>正在同步牌桌…</p></main>';

  const switchRoom = room && draft.invitedCode && draft.invitedCode !== room.code
    ? `<div class="shell invite-banner"><span>你还收到房间 <strong class="monospace">${h(draft.invitedCode)}</strong> 的邀请。</span>${button('切换到受邀房间', 'switch-room', { variant: 'ghost' })}</div>`
    : '';
  app.innerHTML = header(room, connection) + switchRoom + content;
  const main = app.querySelector('#main');
  const table = stateSignature(game);
  if (table !== lastTable) tableChangedAt = performance.now();
  if (table && performance.now() - tableChangedAt < 380) {
    main.querySelector('.turn-banner')?.classList.add('turn-enter');
    if (game.result) main.querySelector('.result-panel')?.classList.add('view-enter');
  }
  lastTable = table;
  if (lastView === view) {
    main.classList.remove('view-enter');
    const hand = main.querySelector('#hand-row');
    if (hand) hand.scrollLeft = handScroll;
    for (const [id, scroll] of revealScroll) {
      const row = document.getElementById(id);
      if (row) row.scrollLeft = scroll;
    }
    const log = main.querySelector('#game-log');
    if (log) log.scrollTop = logScroll;
    restoreFocus(focus, app);
    if (caret && document.activeElement.matches('input') && typeof document.activeElement.selectionStart === 'number') {
      document.activeElement.setSelectionRange(...caret);
    }
  } else if (lastView && !dialog.open) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
  lastView = view;
}

function flash(message, kind = 'info') {
  window.clearTimeout(feedbackTimeout);
  const node = dialog.open ? dialog.querySelector('.dialog-feedback') || feedback : feedback;
  feedback.textContent = '';
  node.dataset.kind = kind;
  node.textContent = message;
  feedbackTimeout = window.setTimeout(() => { node.textContent = ''; }, kind === 'error' ? 6400 : 2700);
}

async function request(event, payload) {
  if (!socket?.connected) {
    flash('还没有连上服务器。重连后可以继续操作。', 'error');
    return;
  }
  if (busy) return;
  busy = true;
  render();
  for (const submit of dialog.querySelectorAll('button[type="submit"]')) {
    if (!submit.disabled) {
      submit.dataset.waiting = 'true';
      submit.disabled = true;
    }
  }
  const reply = await new Promise((resolve) => {
    socket.timeout(8500).emit(event, payload, (error, response) => {
      resolve(error ? { ok: false, error: '服务器未及时响应，请看一下房间状态后再试。' } : response);
    });
  });
  busy = false;
  render();
  for (const submit of dialog.querySelectorAll('[data-waiting]')) {
    delete submit.dataset.waiting;
    submit.disabled = false;
  }
  if (!reply?.ok) {
    flash(typeof reply?.error === 'string' ? reply.error : '这次操作未完成，请再试一次。', 'error');
    return;
  }
  return reply.data ?? true;
}

function stateSignature(board) {
  if (!board) return '';
  const { turn, pending, result } = board;
  return JSON.stringify([turn?.number, turn?.phase, turn?.playerId, pending?.kind, pending?.playerId, pending?.sourceId, pending?.targetId, pending?.skillId, pending?.prompt, Boolean(result)]);
}

function initialBoardChoice(board) {
  const choice = emptyBoardChoice();
  const pending = board?.pending;
  if (pending?.kind === 'skill' && pending.playerId === session.playerId && pending.skillId) choice.skill = pending.skillId;
  return choice;
}

if (socket) {
  socket.on('connect', () => {
    connection = 'online';
    render();
  });
  socket.on('session', (next) => {
    session = next;
    writePreference('token', next.token);
    socket.auth = { token: next.token };
    render();
  });
  socket.on('state', (next) => {
    if (room?.code !== next.room?.code || stateSignature(game) !== stateSignature(next.game)) {
      boardChoice = initialBoardChoice(next.game);
    }
    const previousRoom = room;
    room = next.room;
    game = next.game;
    if (room?.stage === 'select' && !room.choices.includes(characterChoice)) characterChoice = room.choices[0] || '';
    if (room?.stage !== 'select') characterChoice = '';
    if (previousRoom && !room) {
      if (draft.invitedCode === previousRoom.code) removeInvite();
      if (['invite', 'manual', 'player', 'card', 'undo'].includes(modal?.kind)) dialog.close();
    }
    if (modal?.kind === 'manual') {
      if (!game || game.result || room?.hostId !== session.playerId) dialog.close();
      else if (!busy && room.revision !== previousRoom?.revision) {
        modal.draft = fieldValues(dialog.querySelector('#manual-form'));
        renderDialog();
      }
    }
    if (modal?.kind === 'card' && dialog.open && (!game || !findCard(game, modal.value))) dialog.close();
    render();
  });
  socket.on('notice', (notice) => {
    if (notice?.message) flash(notice.message);
  });
  socket.on('disconnect', () => {
    connection = 'offline';
    render();
  });
  socket.on('connect_error', () => {
    connection = 'offline';
    render();
  });
  socket.connect();
} else {
  connection = 'unavailable';
}

async function loadCatalog() {
  try {
    const response = await fetch('/api/catalog');
    if (!response.ok) return;
    catalog = await response.json();
    render();
    if (modal && ['catalog', 'help'].includes(modal.kind)) renderDialog();
  } catch {
    // The lobby can still open while the catalog request is retried on demand.
  }
}

function removeInvite() {
  const url = new URL(location.href);
  url.searchParams.delete('room');
  history.replaceState(null, '', url);
  draft.invitedCode = '';
}

function fieldValues(form) {
  return Object.fromEntries(new FormData(form));
}

function dialogContent() {
  const { kind, value, draft: fields } = modal;
  switch (kind) {
    case 'create':
      return ['创建房间', `<p class="dialog-intro">填写昵称开房，再把邀请链接发给好友。</p>
        <form class="dialog-form" data-form="create">
          <label class="field"><span>你的昵称</span><input name="name" id="create-name" required maxlength="40" placeholder="输入昵称" autocomplete="nickname" value="${h(draft.name)}"></label>
          <div class="dialog-actions"><button type="submit" class="button button--primary">创建房间 <span aria-hidden="true">↗</span></button></div>
        </form>`];
    case 'invite': return room && ['邀请好友', inviteDialog(room)];
    case 'catalog': return ['牌册', catalogDialog(catalog)];
    case 'help': return ['怎么玩', helpDialog(catalog)];
    case 'manual': return game && ['房主裁定', manualForm(game, catalog, fields, busy)];
    case 'leave':
      return ['离开房间？', `<p class="dialog-intro">${room?.stage === 'playing' ? '离开后，你的席位会交给电脑陪练。' : '确定离开当前房间？'}${room?.hostId === session.playerId && room?.players.length > 1 ? '房主权限将转给其他在座玩家。' : ''}</p>
        <div class="dialog-actions">${button('继续留在房间', 'close-dialog', { variant: 'ghost' })}${button('确认离开', 'confirm-leave', { variant: 'danger' })}</div>`];
    case 'switch-room':
      return ['切换房间？', `<p class="dialog-intro">你将离开当前房间，前往 <strong class="monospace">${h(draft.invitedCode)}</strong> 的入座页面。${room?.stage === 'playing' ? '当前席位将交给电脑陪练。' : ''}</p>
        <div class="dialog-actions">${button('取消', 'close-dialog', { variant: 'ghost' })}${button('离开并前往', 'confirm-switch', { variant: 'primary' })}</div>`];
    case 'undo':
      return ['撤销上一步？', `<p class="dialog-intro">牌局将恢复到上一步操作之前。对局记录会注明此次裁定。</p>
        <div class="dialog-actions">${button('取消', 'close-dialog', { variant: 'ghost' })}${button('确认撤销', 'confirm-undo', { variant: 'primary' })}</div>`];
    case 'player': {
      const player = game?.players.find((item) => item.id === value);
      return player && ['席位详情', playerDialog(player, catalog)];
    }
    case 'card': {
      const card = game && findCard(game, value);
      return card && [card.name, cardDialog(card)];
    }
    case 'skill': {
      const skill = catalog.characters.flatMap((character) => character.skills).find((item) => item.id === value);
      return skill && [skill.name, `<span class="pill">${h(skillKinds[skill.kind] || '技能')}</span><p class="dialog-intro skill-dialog-copy">${h(skill.description)}</p>${skill.note ? `<p class="skill-note">${h(skill.note)}</p>` : ''}`];
    }
    default:
      return null;
  }
}

function renderDialog() {
  if (!modal) return;
  const content = dialogContent();
  if (!content) return;
  const [title, body] = content;
  const focus = dialog.contains(document.activeElement) ? focusKey(document.activeElement) : '';
  const scroll = dialog.scrollTop;
  dialog.className = 'dialog' + (modal.kind === 'catalog' ? ' dialog--wide' : '');
  dialog.innerHTML = `<div class="dialog-header"><h2 id="dialog-title">${h(title)}</h2><button class="dialog-close" type="button" data-action="close-dialog" aria-label="关闭">×</button></div>${body}<div class="dialog-feedback" role="status" aria-live="polite"></div>`;
  if (!dialog.open) {
    dialog.showModal();
    const target = modal.kind === 'create' ? dialog.querySelector('#create-name') : dialog.querySelector('.dialog-close');
    target?.focus();
  } else {
    dialog.scrollTop = scroll;
    restoreFocus(focus, dialog);
  }
}

function openDialog(kind, value) {
  if (kind === 'manual' && (!game || room?.hostId !== session.playerId || !room.settings.manual || game.result)) return;
  modalReturnFocus = focusKey(document.activeElement);
  modal = { kind, value, draft: {} };
  renderDialog();
  if (kind === 'catalog' && !catalog.characters.length) loadCatalog();
}

dialog.addEventListener('close', () => {
  modal = null;
  restoreFocus(modalReturnFocus, app);
  modalReturnFocus = '';
});

async function copyInvite(value) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      flash('已复制。');
      return;
    } catch {
      // Use the selected address when clipboard access is unavailable.
    }
  }
  const input = Array.from(dialog.querySelectorAll('input')).find((item) => item.value === value);
  if (!input) {
    flash(`房间码 ${value}`);
    return;
  }
  if (input.closest('details')) input.closest('details').open = true;
  input.focus();
  input.select();
  try {
    if (document.execCommand('copy')) {
      flash('已复制。');
      return;
    }
  } catch {
    // The selected text remains available for manual copy.
  }
  flash('链接或房间码已选中，可以直接复制。');
}

async function refreshInvite() {
  const code = room?.code;
  try {
    const response = await fetch('/api/share', { cache: 'no-store' });
    if (!response.ok) throw new Error('share unavailable');
    const info = await response.json();
    if (!room || room.code !== code) return;
    room = { ...room, shareOrigin: info.shareOrigin || room.shareOrigin, lanOrigin: info.lanOrigin || room.lanOrigin };
    if (modal?.kind === 'invite') renderDialog();
    flash(info.shareOrigin ? '邀请链接已更新。' : '当前只有本机或同一 Wi-Fi 内可用的地址。');
  } catch {
    flash('暂时无法重新获取链接。', 'error');
  }
}

async function act(action) {
  const result = await request('game:act', { action, revision: room?.revision });
  if (result) {
    boardChoice = initialBoardChoice(game);
    render();
  }
  return result;
}

async function exportResult(format) {
  const file = await request('game:export', { format });
  if (!file?.content) return;
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mime || 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleAction(action, value) {
  switch (action) {
    case 'home': window.scrollTo(0, 0); break;
    case 'clear-invite': removeInvite(); render(); break;
    case 'focus-join': {
      const input = app.querySelector('#join-name');
      input?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      (draft.name ? app.querySelector('#join-code') : input)?.focus({ preventScroll: true });
      break;
    }
    case 'create': case 'invite': case 'help': case 'catalog': case 'leave': case 'manual': case 'undo': case 'switch-room':
      openDialog(action);
      break;
    case 'close-dialog': dialog.close(); break;
    case 'copy-invite': await copyInvite(value); break;
    case 'refresh-invite': await refreshInvite(); break;
    case 'remove-bot': await request('room:removeBot', { playerId: value }); break;
    case 'kick-player': await request('room:kick', { playerId: value }); break;
    case 'start': await request('room:start', {}); break;
    case 'cancel-start': await request('room:cancelStart', {}); break;
    case 'select': await request('room:select', { characterId: value }); break;
    case 'reset-room': await request('room:reset', {}); break;
    case 'character-choice':
      characterChoice = value;
      render();
      break;
    case 'confirm-leave': case 'confirm-switch':
      if (await request('room:leave', {})) {
        if (dialog.open) dialog.close();
        if (action === 'confirm-leave') {
          removeInvite();
          render();
        } else app.querySelector('#join-name')?.focus();
      }
      break;
    case 'confirm-undo':
      if (room?.canUndo && await act({ type: 'force', operation: 'undo' }) && dialog.open) dialog.close();
      break;
    case 'hand-card':
      if (game) {
        boardChoice = chooseHand(game, session.playerId, boardChoice, value);
        render();
      }
      break;
    case 'target': case 'board-player':
      if (game) {
        const next = chooseTarget(game, session.playerId, boardChoice, value);
        if (next) {
          boardChoice = next;
          render();
        } else if (action === 'board-player') openDialog('player', value);
      }
      break;
    case 'game-skill': {
      const selected = boardChoice.skill === value;
      boardChoice = initialBoardChoice(game);
      if (!selected) boardChoice.skill = value;
      render();
      break;
    }
    case 'game-act':
      if (game?.legalActions[Number(value)]) await act(game.legalActions[Number(value)]);
      break;
    case 'discard-cards': {
      const model = game && boardModel(game, session.playerId, boardChoice);
      if (model?.discard && model.selectedCards.length === model.discardCount) await act({ type: 'discard', cardIds: model.selectedCards });
      break;
    }
    case 'clear-board':
      boardChoice = initialBoardChoice(game);
      render();
      break;
    case 'player-info': openDialog('player', value); break;
    case 'card-info': openDialog('card', value); break;
    case 'skill-info': openDialog('skill', value); break;
    case 'export': await exportResult(value); break;
  }
}

document.addEventListener('click', async (event) => {
  const control = event.target.closest('[data-action]');
  if (!control || control.disabled) return;
  await handleAction(control.dataset.action, control.dataset.value);
});

document.addEventListener('input', (event) => {
  const field = event.target;
  if (field.matches('input[name="name"]')) draft.name = field.value;
  if (field.id === 'join-code') draft.code = field.value;
  if (field.id === 'catalog-search') {
    const query = field.value.trim().toLowerCase();
    let count = 0;
    for (const item of dialog.querySelectorAll('.catalog-character')) {
      item.hidden = !item.dataset.search.includes(query);
      if (!item.hidden) count += 1;
    }
    dialog.querySelector('#catalog-empty').hidden = count > 0;
  }
});

document.addEventListener('change', async (event) => {
  const field = event.target;
  if (field.id === 'bot-difficulty') {
    draft.difficulty = field.value;
  } else if (field.dataset.setting && room?.stage === 'lobby') {
    const setting = field.dataset.setting;
    const value = setting === 'manual' ? field.checked : setting === 'offerCount' ? Number(field.value) : field.value;
    await request('room:configure', { [setting]: value });
  } else if (field.dataset.pack && room?.stage === 'lobby') {
    const packs = Array.from(app.querySelectorAll('[data-pack]:checked'), (item) => item.dataset.pack);
    await request('room:configure', { packs });
  } else if (modal?.kind === 'manual' && ['operation', 'targetId', 'sourceId', 'fromZone', 'toZone'].includes(field.name)) {
    modal.draft = fieldValues(field.form);
    if (field.name === 'operation') modal.draft = { operation: field.value, reason: modal.draft.reason };
    else if (field.name !== 'toZone') delete modal.draft.cardId;
    renderDialog();
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const values = fieldValues(form);
  if (form.dataset.form === 'bot') {
    await request('room:addBot', { difficulty: values.difficulty });
  } else if (form.dataset.form === 'manual') {
    if (await act(forceAction(values)) && dialog.open) dialog.close();
  } else {
    const name = values.name?.trim();
    if (!name || Array.from(name.normalize('NFC')).length > 20) {
      flash(name ? '昵称最多 20 个字符。' : '请输入昵称。', 'error');
      form.elements.name.focus();
      return;
    }
    draft.name = name;
    if (form.dataset.form === 'create') {
      if (await request('room:create', { name })) {
        writePreference('name', name);
        if (dialog.open) dialog.close();
      }
    } else if (form.dataset.form === 'join') {
      const code = getCode(values.code);
      if (!code) {
        flash('请输入六位房间码，或粘贴完整邀请链接。', 'error');
        form.elements.code.focus();
        return;
      }
      if (await request('room:join', { name, code })) writePreference('name', name);
    }
  }
});

render();
loadCatalog();
