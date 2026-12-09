import { boardModel, boardPage, cardDialog, chooseHand, chooseTarget, emptyBoardChoice, findCard, playerDialog } from './board.js';
import { button, cardText, cardTitle, emptyCatalog, h, setCardNames, skillKinds } from './components.js';
import { bidPage, catalogDialog, header, helpDialog, homePage, inviteDialog, roomPage, selectionPage } from './lobby.js';
import { captureTable, animateTable, animateControl, clearMotion } from './motion.js';
import { updateChat, addChatMessage, bindChat } from './chat.js';
import { agentPanel, agentRoster, agentConfig, jevInstructions } from './agent-panel.js';
import { filterPrintCards, forceAction, manualForm } from './manual.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const feedback = document.querySelector('#feedback');
const preferences = { token: 'sanzhong-session-v2', name: 'sanzhong-nickname', cardTheme: 'sanzhong-card-names' };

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
  cardTheme: readPreference('cardTheme') || 'standard',
};

let catalog = emptyCatalog;
let room = null;
let game = null;
let session = {};
let connection = 'loading';
let busy = false;
let characterChoice = '';
let characterLineup = [null, null];
let boardChoice = emptyBoardChoice();
let modal = null;
let modalReturnFocus = '';
let lastView = '';
let lastTable = '';
let tableChangedAt = 0;
let feedbackTimeout;
let synchronizing = true;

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
  updateChat(room, connection === 'online');

  let content;
  if (!room) content = homePage(draft, connection, busy);
  else if (room.stage === 'lobby') content = roomPage(room, session, catalog, draft, isBusy);
  else if (room.stage === 'bid') content = bidPage(room, session, catalog, isBusy);
  else if (room.stage === 'select') content = selectionPage(room, session, catalog, characterChoice, isBusy, characterLineup);
  else if (game) content = boardPage(game, room, session, catalog, boardChoice, isBusy);
  else content = '<main id="main" class="shell loading" tabindex="-1"><p>正在同步牌桌…</p></main>';

  const switchRoom = room && draft.invitedCode && draft.invitedCode !== room.code
    ? `<div class="shell invite-banner"><span>你还收到房间 <strong class="monospace">${h(draft.invitedCode)}</strong> 的邀请。</span>${button('切换到受邀房间', 'switch-room', { variant: 'ghost' })}</div>`
    : '';
  app.innerHTML = header(room, connection, draft.cardTheme) + switchRoom + content;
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
  dialog.setAttribute('aria-busy', 'true');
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
  dialog.removeAttribute('aria-busy');
  render();
  for (const submit of dialog.querySelectorAll('[data-waiting]')) {
    delete submit.dataset.waiting;
    submit.disabled = false;
  }
  if (!reply?.ok) {
    flash(typeof reply?.error === 'string' ? reply.error : '这次操作未完成，请再试一次。', 'error');
    return;
  }
  if (event === 'game:act' && payload.action?.type !== 'force' && !game?.result) {
    animateControl(app.querySelector('.turn-banner'));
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

bindChat(socket);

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
  socket.on('chat:message', ({ code, message }) => {
    if (room?.code !== code || room.chat?.some(item => item.id === message.id)) return;
    room.chat = [...(room.chat || []), message].slice(-100);
    addChatMessage(message);
  });
  socket.on('state', (next) => {
    const sameMatch = !synchronizing && game && next.game && room?.matchId && room.matchId === next.room?.matchId;
    const previousGame = sameMatch ? game : null;
    const geometry = previousGame && captureTable();
    synchronizing = false;
    if (!sameMatch) clearMotion();
    if (room?.code !== next.room?.code || stateSignature(game) !== stateSignature(next.game) ||
        (next.game?.pending?.arrangeDeck && room?.revision !== next.room?.revision)) {
      boardChoice = initialBoardChoice(next.game);
    }
    const previousRoom = room;
    room = next.room;
    game = next.game;
    if (room?.stage === 'select' && !room.choices.includes(characterChoice)) characterChoice = room.choices[0] || '';
    if (room?.stage !== 'select' || previousRoom?.stage !== 'select' || previousRoom?.code !== room.code) characterLineup = [null, null];
    if (room?.stage !== 'select') characterChoice = '';
    if (previousRoom && !room) {
      if (draft.invitedCode === previousRoom.code) removeInvite();
      if (['invite', 'manual', 'player', 'card', 'undo', 'agent'].includes(modal?.kind)) dialog.close();
    }
    if (modal?.kind === 'manual') {
      if (!game || game.result || !room?.canReferee) dialog.close();
      else if (!busy && room.revision !== previousRoom?.revision) {
        modal.draft = fieldValues(dialog.querySelector('#manual-form'));
        renderDialog();
      }
    }
    if (modal?.kind === 'agent' && dialog.open && room) {
      const managedId = modal.credential?.playerId || modal.editing;
      if (managedId && !room.players.some(player => player.id === managedId && player.isAgent)) {
        delete modal.credential;
        delete modal.editing;
        renderDialog();
      } else {
        const roster = dialog.querySelector('#agent-roster');
        const next = agentRoster(room);
        if (roster && roster.innerHTML !== next) roster.innerHTML = next;
      }
    }
    if (modal?.kind === 'card' && dialog.open && (!game || !findCard(game, modal.value))) dialog.close();
    render();
    if (geometry && previousRoom.revision !== room.revision) animateTable(previousGame, game, geometry, captureTable());
  });
  socket.on('notice', (notice) => {
    if (notice?.message) flash(notice.message);
  });
  socket.on('disconnect', () => {
    synchronizing = true;
    clearMotion();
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
    setCardNames(catalog.cards || [], draft.cardTheme);
    render();
    if (modal && ['catalog', 'help', 'manual'].includes(modal.kind)) renderDialog();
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
    case 'agent': return room && ['接入 Agent', agentPanel(room, modal)];
    case 'invite': return room && ['邀请好友', inviteDialog(room)];
    case 'catalog': return ['牌册', catalogDialog(catalog)];
    case 'help': return ['怎么玩', helpDialog(catalog)];
    case 'manual': return game && [modal.value === 'print' ? '印牌' : '手动裁定', manualForm(game, catalog, fields, busy, modal.value === 'print')];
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
      return card && [cardTitle(card), cardDialog(card)];
    }
    case 'skill': {
      const skill = catalog.characters.flatMap((character) => character.skills).find((item) => item.id === value);
      return skill && [skill.name, `<span class="pill">${h(skillKinds[skill.kind] || '技能')}</span><p class="dialog-intro skill-dialog-copy">${h(cardText(skill.description))}</p>${skill.note ? `<p class="skill-note">${h(cardText(skill.note))}</p>` : ''}`];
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
  const manual = dialog.querySelector('#manual-form');
  if (manual?.elements.cardKind) filterPrintCards(manual);
  if (!dialog.open) {
    dialog.showModal();
    const target = dialog.querySelector(modal.kind === 'create' ? '#create-name' : modal.value === 'print' ? '#manual-card-search' : '.dialog-close');
    target?.focus();
  } else {
    dialog.scrollTop = scroll;
    restoreFocus(focus, dialog);
  }
}

function openDialog(kind, value) {
  if (kind === 'manual' && (!game || !room?.canReferee || game.result)) return;
  modalReturnFocus = focusKey(document.activeElement);
  modal = { kind, value, draft: value === 'print' && kind === 'manual' ? { operation: 'print', targetId: session.playerId } : {} };
  renderDialog();
  if (['catalog', 'manual'].includes(kind) && !catalog.characters.length) loadCatalog();
}

dialog.addEventListener('close', () => {
  if (dialog.open) return;
  modal = null;
  restoreFocus(modalReturnFocus, app);
  modalReturnFocus = '';
});

async function copyInvite(value, fallbackSelector) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      flash('已复制。');
      return;
    } catch {
      // Use the selected address when clipboard access is unavailable.
    }
  }
  const input = fallbackSelector ? dialog.querySelector(fallbackSelector) : Array.from(dialog.querySelectorAll('input, textarea')).find((item) => item.value === value);
  if (input && fallbackSelector) input.value = value;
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
    case 'print-card': openDialog('manual', 'print'); break;
    case 'create': case 'agent': case 'invite': case 'help': case 'catalog': case 'leave': case 'manual': case 'undo': case 'switch-room':
      openDialog(action);
      break;
    case 'close-dialog': dialog.close(); break;
    case 'copy-invite': await copyInvite(value); break;
    case 'refresh-invite': await refreshInvite(); break;
    case 'agent-add-jev': case 'agent-add-master': {
      const jev = action === 'agent-add-jev';
      const added = await request('room:addAgent', { kind: jev ? 'jev-local' : 'master' });
      if (added) {
        if (modal?.kind === 'agent') renderDialog();
        const seat = room?.players.find(player => player.id === added.playerId);
        flash(jev ? (seat?.name || 'Jev') + ' 已入座，可以在房间聊天里点名提问。' : '大师 Agent 已加入。');
      }
      break;
    }
    case 'agent-add-external-jev': case 'agent-add-external': case 'agent-invite-jev': {
      if (modal?.kind !== 'agent') openDialog('agent');
      const credential = action === 'agent-invite-jev' ? await request('room:jevInvite', { playerId: value }) :
        await request('room:addAgent', { kind: action === 'agent-add-external-jev' ? 'jev' : 'external' });
      if (credential && modal?.kind === 'agent') { modal.credential = credential; delete modal.agentOrigin; renderDialog(); }
      break;
    }
    case 'agent-edit':
      if (modal?.kind === 'agent') { delete modal.credential; modal.editing = value; renderDialog(); dialog.querySelector('#agent-api-key')?.focus(); }
      break;
    case 'copy-jev':
      if (modal?.credential) {
        await copyInvite(jevInstructions(agentConfig(modal.credential, room, modal.agentOrigin)), '#agent-credential');
        if (!(document.activeElement?.id === 'agent-credential')) renderDialog();
      }
      break;
    case 'copy-agent': if (modal?.credential) await copyInvite(JSON.stringify(agentConfig(modal.credential, room), null, 2), '#agent-credential'); break;
    case 'revoke-agent':
      if (await request('room:revokeAgent', { playerId: value }) && modal?.kind === 'agent') {
        if (modal.credential?.playerId === value) delete modal.credential;
        if (modal.editing === value) delete modal.editing;
        renderDialog();
      }
      break;
    case 'remove-bot': await request('room:removeBot', { playerId: value }); break;
    case 'kick-player': await request('room:kick', { playerId: value }); break;
    case 'bid': await request('room:bid', { points: Number(value), revision: room.revision }); break;
    case 'start': await request('room:start', {}); break;
    case 'cancel-start': await request('room:cancelStart', {}); break;
    case 'select': await request('room:select', room.settings.mode === 'doubleTeams'
      ? { lineup: characterLineup } : { characterId: value }); break;
    case 'lineup-first': case 'lineup-second': {
      const slot = action === 'lineup-first' ? 0 : 1;
      if (characterLineup[1 - slot] === value) characterLineup[1 - slot] = characterLineup[slot];
      characterLineup[slot] = value;
      render();
      break;
    }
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
    case 'arrange-move':
    case 'arrange-confirm': {
      const candidate = game?.legalActions.find(item => item.value === 'arrange');
      if (!candidate || !game.pending?.arrangeDeck) break;
      const current = boardChoice.arrangement || candidate;
      if (action === 'arrange-confirm') {
        await act({ ...candidate, topIds: current.topIds, bottomIds: current.bottomIds });
        break;
      }
      const [id, direction] = JSON.parse(value);
      const order = { topIds: [...current.topIds], bottomIds: [...current.bottomIds] };
      const group = order.topIds.includes(id) ? 'topIds' : 'bottomIds';
      const cards = order[group];
      const index = cards.indexOf(id);
      if (index < 0) break;
      const neighbor = index + (direction === 'up' ? -1 : 1);
      if (direction === 'up' || direction === 'down') {
        if (neighbor < 0 || neighbor >= cards.length) break;
        [cards[index], cards[neighbor]] = [cards[neighbor], cards[index]];
      } else if (direction === 'topIds' || direction === 'bottomIds') {
        cards.splice(index, 1);
        order[direction].push(id);
      }
      boardChoice.arrangement = order;
      render();
      break;
    }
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
  animateControl(control);
  await handleAction(control.dataset.action, control.dataset.value);
});

document.addEventListener('input', (event) => {
  const field = event.target;
  if (field.matches('input[name="name"]')) draft.name = field.value;
  if (field.id === 'join-code') draft.code = field.value;
  if (field.id === 'manual-card-search') filterPrintCards(field.form);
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
  if (field.id === 'card-name-theme') {
    draft.cardTheme = field.value;
    writePreference('cardTheme', field.value);
    setCardNames(catalog.cards || [], field.value);
    render();
  } else if (field.id === 'jev-origin' && modal?.kind === 'agent') {
    modal.agentOrigin = field.value;
    dialog.querySelector('#agent-credential').value = jevInstructions(agentConfig(modal.credential, room, modal.agentOrigin));
  } else if (field.dataset.agentChat) {
    await request('room:agentChat', { playerId: field.dataset.agentChat, mode: field.value });
    if (modal?.kind === 'agent' && room) dialog.querySelector('#agent-roster').innerHTML = agentRoster(room);
  } else if (field.id === 'bot-difficulty') {
    draft.difficulty = field.value;
  } else if (field.dataset.setting && room?.stage === 'lobby') {
    const setting = field.dataset.setting;
    const value = setting === 'manual' ? field.checked : ['offerCount', 'doubleOfferCount'].includes(setting) ? Number(field.value) : field.value;
    await request('room:configure', { [setting]: value });
  } else if (field.dataset.pack && room?.stage === 'lobby') {
    const packs = Array.from(app.querySelectorAll('[data-pack]:checked'), (item) => item.dataset.pack);
    await request('room:configure', { packs });
  } else if (modal?.kind === 'manual' && ['operation', 'targetId', 'sourceId', 'fromZone', 'toZone', 'destination'].includes(field.name)) {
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
  if (form.dataset.form === 'agent-openai' || form.dataset.form === 'agent-key') {
    const update = form.dataset.form === 'agent-key';
    const result = await request(update ? 'room:updateAgentKey' : 'room:addAgent',
      update ? { playerId: values.playerId, apiKey: values.apiKey } : { kind: 'openai', apiKey: values.apiKey, chatMode: values.chatMode });
    if (result && modal?.kind === 'agent') {
      delete modal.editing;
      renderDialog();
      flash(update ? 'Agent 连接已更新。' : 'OpenAI Agent 已加入。');
    }
  } else if (form.dataset.form === 'bot') {
    await request('room:addBot', { difficulty: values.difficulty });
  } else if (form.dataset.form === 'manual') {
    if (await act(forceAction(values)) && dialog.open) {
      if (modal?.value === 'print') {
        modal.draft = values;
        renderDialog();
        flash(`已印制 ${values.amount || 1} 张牌。`);
      } else dialog.close();
    }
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
