import { cardName, h } from './components.js';

const operations = {
  draw: { label: '摸牌', amount: ['张数', 1, 20, 1], target: true },
  damage: { label: '造成伤害', amount: ['伤害量', 1, 20, 1], target: true },
  heal: { label: '回复体力', amount: ['回复量', 1, 20, 1], target: true },
  setHp: { label: '设定体力', amount: ['调整后的体力', 0, 20, 1], target: true },
  adjustMaxHp: { label: '调整体力上限', amount: ['上限增减量', -20, 20, 1], target: true },
  discard: { label: '弃置卡牌', target: true },
  reveal: { label: '展示卡牌', target: true, deck: true },
  moveCard: { label: '转移卡牌' },
  print: { label: '印制卡牌', target: true },
  setMarker: { label: '设置标记', amount: ['数量（0 为移除）', 0, 100, 1], target: true },
  flip: { label: '切换翻面状态', target: true },
  link: { label: '切换横置状态', target: true },
  swapSeats: { label: '交换座位', target: true },
  endTurn: { label: '结束当前回合' },
  skip: { label: '跳过当前响应' },
  log: { label: '仅添加记录' },
};

const zones = {
  hand: '手牌', equipment: '装备区', judgment: '判定区', sideCards: '角色旁',
  deck: '牌堆', discard: '弃牌堆',
};

function option(value, label, selected) {
  return `<option value="${h(value)}"${value === selected ? ' selected' : ''}>${h(label)}</option>`;
}

function select(name, label, options, selected) {
  const required = !options.some(([value]) => value === '');
  return `<label class="field"><span>${label}</span><select name="${name}" id="manual-${name}"${required ? ' required' : ''}>${options.map(([value, title]) => option(value, title, selected)).join('')}</select></label>`;
}

function visibleCards(game, playerId, zone) {
  if (zone === 'discard') return game.lastDiscard ? [game.lastDiscard] : [];
  if (zone === 'deck') {
    const [force, reveal] = game.log.slice(-2);
    return force?.type === 'force' && force.operation === 'reveal' && !force.targetId && reveal?.type === 'reveal' && reveal.card ? [reveal.card] : [];
  }
  const player = game.players.find((entry) => entry.id === playerId);
  if (!player || !Array.isArray(player[zone])) return [];
  return player[zone].filter((card) => card?.id && card.name);
}

function forPlayer(game, playerId) {
  return ['hand', 'equipment', 'judgment', 'sideCards'].flatMap((zone) =>
    visibleCards(game, playerId, zone).map((card) => [card.id, `${cardName(card)} · ${zones[zone]}`]));
}

export function manualForm(game, catalog, draft, busy) {
  const availableOperations = Object.entries(operations).filter(([name]) => name !== (game.pending ? 'endTurn' : 'skip'));
  const operation = availableOperations.some(([name]) => name === draft.operation) ? draft.operation : 'draw';
  const settings = operations[operation];
  const seats = game.players.map((player) => [player.id, player.name]);
  const onlyAlive = ['draw', 'damage', 'heal', 'discard', 'print', 'flip', 'link', 'moveCard'].includes(operation);
  const targets = onlyAlive ? game.players.filter((player) => player.alive).map((player) => [player.id, player.name]) : seats;
  const target = draft.targetId ?? targets[0]?.[0];
  const source = draft.sourceId || seats[0]?.[0];
  const from = draft.fromZone || 'hand';
  const to = draft.toZone || 'discard';
  const fromGlobal = from === 'deck' || from === 'discard';
  const toGlobal = to === 'deck' || to === 'discard';
  const moving = operation === 'moveCard' ? visibleCards(game, source, from).map((card) => [card.id, cardName(card)]) : [];
  const rank = draft.rank || 'A';
  const printedCards = (catalog.cards || []).map((card) => [card.kind, card.name]);
  const suits = [['heart', '红桃 ♥'], ['diamond', '方块 ♦'], ['club', '梅花 ♣'], ['spade', '黑桃 ♠']];
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const [amountLabel, min, max, defaultValue] = settings.amount || [];
  return `<form id="manual-form" data-form="manual" class="dialog-form">
    <p class="dialog-intro">房主裁定会写入对局记录。</p>
    ${select('operation', '裁定操作', availableOperations.map(([id, setting]) => [id, setting.label]), operation)}
    ${settings.target ? select('targetId', '目标', settings.deck ? [['', '牌堆顶'], ...targets] : targets, target) : ''}
    ${operation === 'damage' || operation === 'heal' ? select('sourceId', '来源（可选）', [['', '不指定'], ...seats], draft.sourceId) : ''}
    ${settings.amount ? `<label class="field"><span>${amountLabel}</span><input name="amount" id="manual-amount" type="number" min="${min}" max="${max}" value="${h(draft.amount ?? defaultValue)}" required></label>` : ''}
    ${operation === 'swapSeats' ? select('otherId', '与谁交换', seats.filter(([id]) => id !== target), draft.otherId) : ''}
    ${operation === 'moveCard' ? `
      <div class="dialog-two-fields">${select('fromZone', '从牌区', Object.entries(zones), from)}${select('toZone', '到牌区', Object.entries(zones), to)}</div>
      ${fromGlobal ? '' : select('sourceId', '原持有者', seats, source)}
      ${toGlobal ? '' : select('targetId', '接收者', targets, target)}
      ${moving.length ? select('cardId', '选择卡牌', moving, draft.cardId) : `<p class="muted">${from === 'deck' ? '先用「展示卡牌」公开牌堆顶。' : '这个牌区没有可选的公开卡牌。'}</p>`}
    ` : ''}
    ${operation === 'discard' || (operation === 'reveal' && target) ? select('cardId', '选择卡牌', [[ '', '由系统随机选择' ], ...forPlayer(game, target)], draft.cardId) : ''}
    ${operation === 'setMarker' ? `<label class="field"><span>标记名称</span><input name="marker" id="manual-marker" maxlength="32" required value="${h(draft.marker)}"></label>` : ''}
    ${operation === 'print' ? `
      ${select('cardKind', '卡牌', printedCards, draft.cardKind)}
      <div class="dialog-two-fields">${select('suit', '花色', suits, draft.suit || 'heart')}${select('rank', '点数', ranks.map((item) => [item, item]), rank)}</div>
    ` : ''}
    <label class="field"><span>${operation === 'log' ? '记录内容' : '裁定原因（可选）'}</span><textarea name="reason" id="manual-reason" maxlength="200" rows="2"${operation === 'log' ? ' required' : ''}>${h(draft.reason)}</textarea></label>
    <div class="dialog-actions"><button class="button button--primary" type="submit"${busy || operation === 'moveCard' && !moving.length || operation === 'print' && !printedCards.length ? ' disabled' : ''}>执行裁定</button></div>
  </form>`;
}

export function forceAction(fields) {
  const action = { type: 'force', operation: fields.operation };
  for (const field of ['targetId', 'cardId', 'sourceId', 'fromZone', 'toZone', 'marker', 'cardKind', 'suit', 'rank', 'reason', 'otherId']) {
    const value = fields[field]?.trim();
    if (value) action[field] = value;
  }
  if (fields.amount !== undefined && fields.amount !== '') action.amount = Number(fields.amount);
  return action;
}
