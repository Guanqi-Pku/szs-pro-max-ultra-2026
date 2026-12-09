import {
  avatar, button, cardFace, cardLogName, cardName, cardText, cardTitle, cardType, characterOf, h, modeName, phases, playerName, roleName, skillList, suitName, vitality,
} from './components.js';

const namesByKind = {
  attack: '突袭', fireAttack: '炽袭', thunderAttack: '霆袭', dodge: '闪身',
  heal: '急救', focus: '振奋', counter: '反制', shield: '折射盾',
};

const choiceLabels = {
  ask: '请求代打', awaken: '觉醒', black: '黑色', capture: '截取', charge: '蓄力', continue: '继续', damage: '伤害',
  basic: '基础牌', challenge: '质疑', deck: '置于牌堆顶', delayed: '延时锦囊', discard: '弃置', draw: '摸牌',
  end: '结束', equal: '相同', equipment: '装备牌', fill: '补满', fire: '火属性', friend: '对方优先', gain: '获得', grow: '成长',
  hand: '选择手牌', larger: '更多', smaller: '更少', poison: '置为毒牌', protect: '令进攻者增加体力上限',
  punish: '令进攻者失去体力', self: '自己优先', trick: '锦囊牌',
  immune: '免疫', increase: '增加', join: '加入', judge: '判定', keep: '保留', kill: '去除', link: '横置',
  lose: '失去体力', mark: '添加标记', modesty: '谦逊', normal: '普通', one: '一项', penalty: '惩罚',
  play: '出牌', prepare: '准备', pride: '骄傲', red: '红色', reduce: '减少', replace: '替换', return: '交还', reveal: '展示',
  school: '校方', share: '分享', skip: '跳过', start: '开始', stop: '停止', store: '储存', take: '取得',
  thunder: '雷属性', two: '两项', use: '使用',
};

export const emptyBoardChoice = () => ({ cards: [], targets: [], skill: '' });

const subset = (selected, available = []) => selected.every((id) => available.includes(id));

function identityLabel(player) {
  if (!player.life) return roleName(player.role);
  const duty = player.role ? ((player.team === 'red' ? '红方' : '蓝方') + roleName(player.role)) : '阵营与身份暗置';
  return duty + ' · 第 ' + player.life + ' 命';
}

function actionCards(action) {
  if (action.cardIds) return action.cardIds;
  return action.cardId ? [action.cardId] : [];
}

function pendingCards(pending) {
  if (!pending) return [];
  const cards = [[pending.card], pending.cards, pending.revealedCards]
    .filter(Array.isArray)
    .flat()
    .map((item) => item?.card || item)
    .filter((item) => item?.id && item?.name);
  return Array.from(new Map(cards.map((card) => [card.id, card])).values());
}

export function findCard(game, id) {
  const visible = game.players.flatMap((player) => [...(player.hand || []), ...player.equipment, ...player.judgment, ...(player.sideCards || [])]);
  return [...visible, ...pendingCards(game.pending), game.lastDiscard].find((card) => card?.id === id);
}

function nameForKind(kind, catalog) {
  return cardTitle(catalog.cards?.find((card) => card.kind === kind)) || namesByKind[kind];
}

function nameForSkill(catalog, id) {
  for (const character of catalog.characters) {
    const skill = character.skills.find((entry) => entry.id === id);
    if (skill) return skill.name;
  }
  return id?.split(':').at(-1) || '角色技能';
}

export function boardModel(game, playerId, choice) {
  const self = game.players.find((player) => player.id === playerId);
  const hand = self?.hand || [];
  const actions = (game.legalActions || []).map((action, index) => ({ action, index }));
  const discard = actions.find(({ action }) => action.type === 'discard');
  const discardCount = discard ? (game.turn?.discardCount ?? discard.action.cardIds.length) : 0;
  const waitingOnSelf = game.pending?.playerId === playerId;
  const forcedTarget = ['collateral', 'greenDragon'].includes(game.pending?.selection);
  const targetsOf = action => forcedTarget && action.type === 'respond' ? [] : action.targetIds || [];
  const selectableCards = discard ? hand : [
    ...hand, ...game.players.flatMap(player => [...player.equipment, ...player.judgment, ...(player.sideCards || [])]),
    ...(waitingOnSelf ? pendingCards(game.pending) : []),
  ];
  const selectableIds = new Set(selectableCards.map((card) => card.id));
  const selectableActionCards = (action) => actionCards(action).filter((id) => selectableIds.has(id));
  const availableSkills = Array.from(new Set(actions.filter(({ action }) => action.type === 'skill').map(({ action }) => action.skillId)));
  const selectedCards = choice.cards.filter((id) => selectableIds.has(id));
  const pendingSkill = waitingOnSelf && game.pending.kind === 'skill' ? game.pending.skillId : '';
  const skill = pendingSkill || (availableSkills.includes(choice.skill) ? choice.skill : '');
  const cardActions = actions.filter(({ action }) => action.type === 'play' || action.type === 'respond' || action.type === 'choose' || action.type === 'choice');
  const relevant = skill
    ? actions.filter(({ action }) => action.type === 'skill' && action.skillId === skill)
    : selectedCards.length
      ? cardActions.filter(({ action }) => actionCards(action).includes(selectedCards[0]))
      : [];
  const forCards = relevant.filter(({ action }) => subset(selectedCards, selectableActionCards(action)));
  const targetIds = new Set(forCards.flatMap(({ action }) => action.orderedTargets
    ? action.targetIds.slice(0, choice.targets.length + 1) : targetsOf(action)));
  const selectedTargets = choice.targets.filter((id) => targetIds.has(id));
  const exact = forCards.filter(({ action }) =>
    selectedCards.length === selectableActionCards(action).length &&
    selectedTargets.length === targetsOf(action).length &&
    (action.orderedTargets ? selectedTargets.every((id, index) => id === action.targetIds[index]) : subset(selectedTargets, targetsOf(action))));
  const availableCards = new Set((skill ? relevant : cardActions).flatMap(({ action }) => actionCards(action)));
  const direct = actions.filter(({ action }) =>
    !['end', 'pass', 'discard', 'force', 'skill', 'play'].includes(action.type) &&
    (!action.cardId || !selectableIds.has(action.cardId)) &&
    !(action.cardIds || []).some((id) => selectableIds.has(id)));
  return {
    self, hand, actions, discardCount, discard, selectedCards, selectedTargets, targetIds, availableCards, availableSkills,
    forCards, exact, skill, direct, cardActions, selectableCards,
  };
}

export function chooseHand(game, playerId, choice, cardId) {
  const model = boardModel(game, playerId, choice);
  if (!model.selectableCards.some((card) => card.id === cardId)) return choice;
  if (model.selectedCards.includes(cardId)) return { ...choice, cards: model.selectedCards.filter((id) => id !== cardId), targets: [] };
  if (model.discard) {
    if (model.selectedCards.length >= model.discardCount) return choice;
    return { ...choice, cards: [...model.selectedCards, cardId] };
  }
  if (model.availableCards.has(cardId) && (model.skill || model.cardActions.some(({ action }) => action.cardIds?.length > 1))) {
    const multiple = [...model.selectedCards, cardId];
    const candidates = model.skill
      ? model.actions.filter(({ action }) => action.type === 'skill' && action.skillId === model.skill)
      : model.cardActions;
    const fits = candidates.some(({ action }) => subset(multiple, actionCards(action)));
    return { ...choice, cards: fits ? multiple : [cardId], targets: [] };
  }
  return { cards: [cardId], targets: [], skill: '' };
}

export function chooseTarget(game, playerId, choice, targetId) {
  const model = boardModel(game, playerId, choice);
  if (!model.targetIds.has(targetId)) return null;
  if (model.selectedTargets.includes(targetId)) {
    const targets = model.forCards.some(({ action }) => action.orderedTargets) ? model.selectedTargets.slice(0, model.selectedTargets.indexOf(targetId))
      : model.selectedTargets.filter(id => id !== targetId);
    return { ...choice, targets };
  }
  const multiple = [...model.selectedTargets, targetId];
  const fits = model.forCards.some(({ action }) => action.orderedTargets
    ? multiple.every((id, index) => id === action.targetIds[index]) : subset(multiple, action.targetIds));
  return { ...choice, targets: fits ? multiple : [targetId] };
}

function targetNames(game, targetIds = []) {
  return targetIds.map((id) => playerName(game.players, id)).join('、');
}

function valueName({ value, skillId }, game, catalog) {
  if (typeof value !== 'string') return value;
  const player = game.players.find(({ id }) => id === value);
  if (player) return player.name;
  if (value.startsWith('suit:')) return '染发 · ' + suitName(value.slice(5));
  if (value.startsWith('rank:')) return '烫发 · ' + value.slice(5);
  if (value.includes('|')) {
    const [skill, variant] = value.split('|');
    const [kind, suit] = variant.split('.');
    return nameForSkill(catalog, skill) + ' · ' + (nameForKind(kind, catalog) || kind) + (suit ? ' ' + suitName(suit) : '');
  }
  if (value.startsWith('bonus:')) return `${playerName(game.players, value.slice(6))}（伤害强化）`;
  const [kind, suit] = value.split('.');
  const card = nameForKind(kind, catalog);
  if (card && suitName(suit)) return `${suitName(suit)}【${card}】`;
  if (skillId === 'hero_057:爱信不信' && !game.pending && card) return `声明【${card}】`;
  return suitName(value) || choiceLabels[value] || card || value;
}

function actLabel(action, game, catalog) {
  if (action.label || action.description) return h(cardText(action.label || action.description));
  const card = action.cardId ? findCard(game, action.cardId) : null;
  const target = targetNames(game, action.targetIds);
  const asLabel = action.as ? nameForKind(action.as, catalog) || '指定牌' : '';
  const valueLabel = valueName(action, game, catalog);
  switch (action.type) {
    case 'pass': return game.pending?.autoOnPass ? '按默认执行' : game.pending?.kind === 'rescue' ? '不救援' : '跳过响应';
    case 'end': return '结束出牌';
    case 'respond':
      if (game.pending?.selection === 'landlordFeiyang') return '弃置所选三张牌';
      if (game.pending?.selection === 'landlordCompensate') return action.value === 'heal' ? '回复一点体力' : '摸两张牌';
      if (game.pending?.selection === 'teacherSwordInvoke') return '发动师生双股剑';
      if (game.pending?.selection === 'teacherSwordPay') return card ? '弃置所选手牌' : '令出杀者摸一张牌';
      if (action.equipment === 'spear') return '发动丈八蛇矛打出【杀】';
      if (action.equipment === 'shield') return '发动八卦阵判定';
      if (['collateral', 'greenDragon'].includes(game.pending?.selection)) return '对 ' + h(target) + ' 使用【' + h(asLabel || '杀') + '】';
      if (action.value === 'hand') return '随机选择一张手牌';
      if (action.value !== undefined) return `选择 ${h(valueLabel)}`;
      if (action.cardIds?.length) return `确认选择 ${action.cardIds.length} 张牌`;
      if (card && game.pending?.kind === 'choice') return `选择 ${h(cardName(card))}`;
      return asLabel ? `当作【${h(asLabel)}】响应` : `打出【${h(cardTitle(card) || '响应牌')}】`;
    case 'play': {
      if (action.equipment === 'spear') return '发动丈八蛇矛使用【杀】';
      if (action.orderedTargets) {
        const [holder, victim] = action.targetIds.map(id => h(playerName(game.players, id)));
        return '令 ' + holder + ' 对 ' + victim + ' 使用【杀】';
      }
      if (action.value === 'roleModel') return '使用【' + h(asLabel || cardTitle(card)) + '】攻击榜样';
      if ((action.as || card?.kind) === 'link' && !target) return `弃置【${h(asLabel || cardTitle(card))}】并摸牌`;
      return asLabel ? `当作【${h(asLabel)}】使用` : `使用【${h(cardTitle(card) || '所选牌')}】`;
    }
    case 'skill': {
      const skill = nameForSkill(catalog, action.skillId);
      if (asLabel && action.value === 'play') return `当作【${h(asLabel)}】打出`;
      if (action.targetIds?.length === 2 && ['统筹', '背书'].includes(skill)) {
        const [first, second] = action.targetIds.map((id) => h(playerName(game.players, id)));
        return skill === '统筹' ? `令 ${first} 对 ${second} 使用【${h(nameForKind('attack', catalog))}】` : `由 ${first} 展示，与 ${second} 比对`;
      }
      const title = `发动「${h(skill)}」`;
      return action.value !== undefined ? `${title} · ${h(valueLabel)}` : title;
    }
    default:
      if (card) return `选择 ${h(cardName(card))}`;
      if (action.equipment) return `选择${h(nameForKind(action.equipment, catalog) || '指定牌')}`;
      if (target) return `选择 ${h(target)}`;
      return action.value !== undefined ? `选择 ${h(valueLabel)}` : '确认选择';
  }
}

function actButton(item, game, catalog, busy, secondary = false) {
  return button(actLabel(item.action, game, catalog), 'game-act', {
    value: item.index, variant: secondary ? 'ghost' : 'primary', disabled: busy, focus: `game-act-${item.index}`,
  });
}

function renderSeat(player, game, catalog, room, model, current) {
  const character = characterOf(catalog, player.characterId);
  const name = character?.name || player.name;
  const member = room.players.find((seat) => seat.id === player.id);
  const selectable = model.targetIds.has(player.id);
  const selected = model.selectedTargets.includes(player.id);
  const flags = [
    !player.alive && '出局',
    player.alive && (game.pending?.playerId === player.id ? '响应中' : current && '当前回合'),
    player.isBot && '陪练',
    member?.isAgent && (member.agentKind === 'jev-local' ? '内建 Jev' : 'Agent'),
    !player.isBot && member?.connected === false && '暂时离线',
  ].filter(Boolean);
  const statuses = [player.flipped && '翻面', player.linked && '横置'].filter(Boolean);
  return `<article class="table-seat${current ? ' is-turn' : ''}${selectable ? ' is-target' : ''}${selected ? ' is-targeted' : ''}${player.alive ? '' : ' is-out'}"
    data-seat="${h(player.id)}"><button type="button" class="seat-control" data-action="board-player" data-value="${h(player.id)}" data-focus="seat-${h(player.id)}"${selectable ? ` aria-pressed="${selected}"` : ''}>
    <span class="table-seat-top">${avatar(name, player.characterId || player.id)}
      <span class="table-seat-name"><strong>${h(name)}</strong><small>${h(player.name)}${flags.length ? ` · ${h(flags.join(' · '))}` : ''}</small></span>
    </span>
    <span class="table-seat-meta">${vitality(player.hp, player.maxHp)}<span class="hand-count" aria-label="${player.handCount} 张手牌">${player.handCount} 牌</span></span>
    <span class="seat-identity">${h(identityLabel(player))}${selected ? ' · 已选目标' : selectable ? ' · 可选目标' : ''}</span>
    ${statuses.length ? `<span class="opponent-zones">${h(statuses.join(' · '))}</span>` : ''}
  </button>${seatZones(player, model)}</article>`;
}

function turnBanner(game, self) {
  if (game.result) return { title: '本局已结束', detail: game.result.reason };
  if (game.pending) {
    const mine = game.pending.playerId === self?.id;
    return {
      title: mine ? '请你响应' : game.pending.playerId ? `等待 ${playerName(game.players, game.pending.playerId)} 响应` : '等待牌面结算',
      detail: game.pending.prompt,
      active: mine,
    };
  }
  const mine = game.turn?.playerId === self?.id;
  return {
    title: mine ? '轮到你了' : `轮到 ${playerName(game.players, game.turn?.playerId)}`,
    detail: phases[game.turn?.phase] || '回合进行中',
    active: mine,
  };
}

function cardPiles(game) {
  const discard = game.lastDiscard;
  return `<div class="card-piles" aria-label="牌堆与弃牌堆">
    <div class="pile"><span class="card-back" aria-hidden="true"></span><span>牌堆 <strong>${game.deckCount}</strong></span></div>
    <div class="pile">${discard ? `<button type="button" class="pile-top" data-action="card-info" data-value="${h(discard.id)}" aria-label="查看弃牌堆顶的${h(cardName(discard))}">${cardFace(discard)}</button>` : '<span class="empty-pile" aria-hidden="true">◇</span>'}<span>弃牌堆 <strong>${game.discardCount}</strong></span></div>
  </div>`;
}

function logTime(value) {
  const date = new Date(typeof value === 'number' ? value : String(value ?? ''));
  if (Number.isNaN(date.getTime())) return value || '';
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
}

function logCards(entry) {
  const printed = entry.operation === 'print' && entry.cardKind
    ? { kind: entry.cardKind, suit: entry.suit, rank: entry.rank } : null;
  const cards = [...(entry.card || printed ? [entry.card || printed] : []), ...(entry.cards || [])]
    .filter(card => card?.kind && (card.name || card.suit || entry.kind));
  const rendered = [];
  const seen = new Set();
  for (const card of cards) {
    if (seen.has(card.id || card.kind)) continue;
    seen.add(card.id || card.kind);
    const kind = cards.length === 1 && ['play', 'respond'].includes(entry.type) ? entry.kind : null;
    const declared = kind && kind !== card.kind ? cardTitle({ kind }) : '';
    const title = cardLogName(declared ? { ...card, kind, name: declared, standardName: undefined } : card);
    rendered.push(`<span class="log-card" data-suit="${h(card.suit)}">${h(title)}${declared && card.id ? `<span class="log-material">（原牌 ${h(cardLogName(card))}）</span>` : ''}</span>`);
  }
  return rendered.length ? `<div class="log-cards" aria-label="相关卡牌">${rendered.join('')}</div>` : '';
}

function boardLog(game) {
  const records = (game.log || []).slice().reverse();
  return `<aside class="panel board-log" aria-labelledby="log-title">
    <div class="panel-title"><h2 id="log-title">对局记录</h2><span class="pill pill-subtle">${records.length} 条</span></div>
    ${records.length ? `<ol id="game-log" class="log-list" tabindex="0" aria-label="对局记录，最新在前">
      ${records.map((entry) => `<li><span class="log-dot" data-log="${h(entry.type)}" aria-hidden="true"></span><div class="log-content"><p>${h(cardText(entry.message))}</p>${logCards(entry)}</div><time>${h(logTime(entry.time))}</time></li>`).join('')}
    </ol>` : '<p class="muted">对局记录将显示在这里。</p>'}
  </aside>`;
}

function targetPicker(game, model) {
  if (!model.targetIds.size) return '';
  return `<div class="target-picker" aria-label="可选目标"><span>目标</span>${game.players.filter((player) => model.targetIds.has(player.id)).map((player) =>
    button(h(player.id === model.self?.id ? '自己' : player.name), 'target', {
      value: player.id, variant: 'chip', pressed: model.selectedTargets.includes(player.id), focus: `target-${player.id}`,
    })).join('')}</div>`;
}

function pendingPrompt(game, model) {
  if (game.result) return '对局已结束。可下载结果或查看记录。';
  if (game.pending?.playerId === model.self?.id && game.pending.prompt) return game.pending.prompt;
  if (model.discard) return `请选择 ${model.discardCount} 张手牌弃置（已选 ${model.selectedCards.length} 张）。`;
  if (model.targetIds.size && !model.exact.length) return '选择牌桌上的目标，再确认操作。';
  if (model.targetIds.size && !model.selectedTargets.length) return '可选择牌桌上的目标，也可以直接确认下方操作。';
  if (model.skill && !model.exact.length) return '按技能要求选择手牌或目标。';
  if (model.selectedCards.length && model.forCards.some(({ action }) => action.cardIds?.length > model.selectedCards.length)) return '继续选择所需的手牌。';
  if (model.exact.length) return model.selectedTargets.length ? `已选目标 ${targetNames(game, model.selectedTargets)}。` : '确认所选操作。';
  if (game.pending?.playerId === model.self?.id) {
    return game.pending.prompt || '请选择响应方式，或跳过响应。';
  }
  if (model.selectedCards.length && !model.forCards.length && game.turn?.playerId === model.self?.id) return '当前无法使用这张牌。';
  if (game.turn?.playerId === model.self?.id && model.actions.length) return '选择手牌或技能，也可以结束出牌。';
  return '等待其他玩家操作。你可以查看自己的手牌。';
}

function seatZones(player, model) {
  const zones = [
    { id: 'equipment', label: '装备区', cards: player.equipment, count: player.equipment.length, faceUp: player.equipment.length },
    { id: 'judgment', label: '判定区', cards: player.judgment, count: player.judgment.length, faceUp: player.judgment.length },
    ...(player.sidePiles || []),
  ];
  return `<div class="seat-zones" aria-label="${h(player.name)} 的场上卡牌">
    ${zones.map(pile => {
      const visibility = pile.count ? [pile.faceUp ? pile.faceUp + ' 明' : '', pile.faceDown ? pile.faceDown + ' 暗' : ''].filter(Boolean).join(' · ') : '空';
      const backs = pile.count - pile.cards.length;
      return `<div class="seat-zone" data-zone="${h(pile.id)}">
        <span class="zone-label"><strong>${h(pile.label)}</strong><span>${pile.count} 张 · ${h(visibility)}</span></span>
        ${pile.cards.length || backs ? `<div class="zone-cards">${pile.cards.map(card => {
          const available = !model.discard && model.availableCards.has(card.id);
          const name = card.effectiveKind && card.effectiveKind !== card.kind ? cardTitle({ kind: card.effectiveKind }) + ' · ' + cardName(card) : cardName(card);
          return button(h(name), available ? 'hand-card' : 'card-info', {
            value: card.id, variant: 'chip', pressed: available ? model.selectedCards.includes(card.id) : undefined,
            title: name, focus: 'zone-' + card.id, className: available ? 'skill-available' : '',
          });
        }).join('')}${backs ? `<span class="zone-back" title="${backs} 张暗置牌">▧ ${backs}</span>` : ''}</div>` : ''}
      </div>`;
    }).join('')}
  </div>`;
}

function revealPanel(game, model) {
  const pending = game.pending;
  if (!pending) return '';
  const mine = pending.playerId === model.self.id;
  const owned = new Set([...model.hand, ...model.self.equipment, ...model.self.judgment, ...(model.self.sideCards || [])].map((card) => card.id));
  const shownRole = mine ? pending.revealedRole : null;
  const isSkill = pending.kind === 'skill';
  const privateCards = mine ? pendingCards({
    cards: isSkill ? pending.cards : null, revealedCards: pending.revealedCards,
  }).filter((card) => !owned.has(card.id)) : [];
  const privateIds = new Set(privateCards.map((card) => card.id));
  const publicCards = isSkill ? [] : pendingCards({ cards: pending.cards }).filter((card) =>
    !owned.has(card.id) && !privateIds.has(card.id));
  if (!publicCards.length && !privateCards.length && !shownRole) return '';
  const knownPlayer = shownRole && game.players.find((player) => player.id === (shownRole.playerId || shownRole.targetId || pending.targetId));
  return `<section class="reveal-panel" aria-label="当前看到的牌或身份">
    ${shownRole ? `<p class="revealed-role"><span class="pill">仅你可见</span><strong>${h(knownPlayer?.name || '目标角色')} · ${h(roleName(shownRole.role || shownRole))}</strong></p>` : ''}
    ${revealRow(publicCards, model, 'public')}
    ${revealRow(privateCards, model, 'private')}
  </section>`;
}

function revealRow(cards, model, visibility) {
  if (!cards.length) return '';
  const privateRow = visibility === 'private';
  const label = privateRow ? '查看到的牌' : '公开候选牌';
  return `<p class="revealed-role"><strong>${label}</strong>${privateRow ? '<span class="pill">仅你可见</span>' : ''}</p>
    <div class="hand-row" id="reveal-${visibility}-row" aria-label="${label}">
      ${cards.map((card) => boardCard(card, model.availableCards.has(card.id), model.selectedCards.includes(card.id), visibility)).join('')}
    </div>`;
}

function boardCard(card, available, selected, row) {
  return `<button type="button" class="hand-card${available ? ' is-available' : ''}${selected ? ' is-selected' : ''}"
    data-action="${available ? 'hand-card' : 'card-info'}" data-value="${h(card.id)}" data-focus="${row}-${h(card.id)}"
    ${available ? `aria-pressed="${selected}"` : ''} aria-label="${h(cardName(card))}${available ? '，可以选择' : '，查看说明'}">${cardFace(card)}</button>`;
}

function deckArrangementPanel(game, selected, busy) {
  const action = game.legalActions.find(item => item.value === 'arrange');
  if (!game.pending?.arrangeDeck || !action) return '';
  const order = selected || action;
  const deckCards = new Map((game.pending.cards || []).map(card => [card.id, card]));
  function column(key, title, other, transferLabel) {
    const items = order[key].map((id, index) => {
      const card = deckCards.get(id);
      const name = cardName(card);
      const move = (direction, label, disabled = false) => button(label, 'arrange-move', {
        value: JSON.stringify([id, direction]), variant: 'quiet', title: name + label,
        disabled: busy || disabled, focus: id + '-' + direction,
      });
      return '<li><strong>' + h(name) + '</strong><span>' + h(suitName(card?.suit)) + ' ' + h(card?.rank || '') +
        '</span><div>' + move('up', '上移', index === 0) + move('down', '下移', index + 1 === order[key].length) +
        move(other, transferLabel) + '</div></li>';
    }).join('');
    return '<div class="deck-sort-column"><h3>' + title + '</h3>' +
      (items ? '<ol>' + items + '</ol>' : '<p class="muted">这一侧还没有牌</p>') + '</div>';
  }
  return '<section class="reveal-panel deck-sort" aria-label="排列牌堆"><p class="revealed-role"><strong>排列牌堆</strong>' +
    '<span class="pill">仅你可见</span></p><p class="muted">两列都把最先摸到的牌排在第一位。</p><div class="deck-sort-columns">' +
    column('topIds', '牌堆顶', 'bottomIds', '移到堆底') + column('bottomIds', '牌堆底', 'topIds', '移到堆顶') +
    '</div>' + button('确认牌序', 'arrange-confirm', { variant: 'primary', disabled: busy }) + '</section>';
}

function handPanel(game, catalog, model, busy, choice) {
  const { self, hand, selectedCards, selectedTargets, skill, actions } = model;
  if (!self) return '';
  const character = characterOf(catalog, self.characterId);
  const knownSkills = [...new Set([...(character?.skills || []).map((entry) => entry.id), ...(self.extraSkills || []), ...model.availableSkills])];
  const selectedCard = selectedCards.length === 1 ? model.selectableCards.find((card) => card.id === selectedCards[0]) : null;
  const currentSkill = skill ? catalog.characters.flatMap((entry) => entry.skills).find((item) => item.id === skill) : null;
  const extras = actions.filter(({ action }) => action.type === 'pass' || action.type === 'end');
  const readyDiscard = selectedCards.length === model.discardCount;
  const reveals = game.pending?.arrangeDeck && game.pending.playerId === self.id ? deckArrangementPanel(game, choice.arrangement, busy) : revealPanel(game, model);
  const decisions = `<div class="decision">
    ${targetPicker(game, model)}
    <p class="decision-prompt" role="status">${h(cardText(pendingPrompt(game, model)))}</p>
    <div class="decision-actions">
      ${model.discard ? button(`弃置 ${selectedCards.length} 张牌`, 'discard-cards', { variant: 'primary', disabled: busy || !readyDiscard, focus: 'discard-cards' }) : ''}
      ${model.exact.filter(({ action }) => action.value !== 'arrange').map((item) => actButton(item, game, catalog, busy)).join('')}
      ${model.direct.map((item) => actButton(item, game, catalog, busy)).join('')}
      ${extras.map((item) => actButton(item, game, catalog, busy, true)).join('')}
      ${selectedCards.length || selectedTargets.length || (skill && game.pending?.skillId !== skill) ? button('清除选择', 'clear-board', { variant: 'quiet' }) : ''}
    </div>
    ${selectedCard && !model.discard ? `<div class="decision-card"><strong>${h(cardTitle(selectedCard))}</strong><span>${h(cardText(selectedCard.description))}</span></div>` : ''}
    ${currentSkill ? `<div class="decision-card"><strong>${h(currentSkill.name)}</strong><span>${h(cardText(currentSkill.description))}</span></div>` : ''}
  </div>`;
  return `<section class="panel hand-panel" aria-labelledby="hand-title">
    <div class="hand-header" data-seat="${h(self.id)}"><div class="hand-identity">
      ${avatar(character?.name || self.name, self.characterId || self.id)}
      <div><h2 id="hand-title">${h(character?.name || self.name)} <span>我的席位</span></h2><div class="hand-identity-meta"><span class="pill">${h(identityLabel(self))}</span>${vitality(self.hp, self.maxHp)}${self.alive ? '' : '<span class="pill pill-subtle">已出局</span>'}</div>
      ${self.life === 1 && self.lineup ? `<p class="muted">接替角色 ${h(characterOf(catalog, self.lineup[1])?.name)}</p>` : ''}</div>
    </div>${button('角色详情', 'player-info', { value: self.id, variant: 'quiet' })}</div>
    ${knownSkills.length ? `<div class="skill-bar" aria-label="角色技能">${knownSkills.map((id) => {
      const enabled = model.availableSkills.includes(id);
      const unavailable = self.disabledSkills?.includes(id);
      const acquired = self.extraSkills?.includes(id);
      return button(h(nameForSkill(catalog, id)) + (acquired ? ' <small class="skill-acquired">获得</small>' : ''), enabled ? 'game-skill' : 'skill-info', {
        value: id, variant: 'chip', pressed: enabled ? skill === id : undefined, className: enabled ? 'skill-available' : unavailable ? 'skill-unavailable' : '',
        title: unavailable ? '技能已失效，点击查看说明' : acquired ? '本局获得的技能' : '', focus: `skill-${id}`,
      });
    }).join('')}</div>` : ''}
    ${seatZones(self, model)}
    ${reveals ? reveals + decisions : ''}
    <div class="hand-label"><strong>我的手牌</strong><span>${hand.length} 张${typeof self.handLimit === 'number' ? ` / 上限 ${self.handLimit}` : ''}</span></div>
    <div id="hand-row" class="hand-row${hand.length ? '' : ' hand-row--empty'}" aria-label="你的手牌">
      ${hand.length ? hand.map((card) =>
        boardCard(card, Boolean(model.discard || model.availableCards.has(card.id)), selectedCards.includes(card.id), 'hand')).join('') : '<span>手里没有牌</span>'}
    </div>
    ${reveals ? '' : decisions}
  </section>`;
}

function resultPanel(game, room, owner, busy) {
  if (!game.result) return '';
  const winners = targetNames(game, game.result.winnerIds);
  return `<section class="result-panel panel" aria-labelledby="result-title">
    <div><p class="kicker"><i aria-hidden="true"></i> 结算</p><h2 id="result-title">${winners ? `${h(winners)} 获胜` : '对局结束'}</h2><p>${h(game.result.reason)}</p></div>
    <div class="result-actions">
      ${button('下载 JSON', 'export', { value: 'json', variant: 'primary', disabled: busy })}
      ${button('下载 CSV', 'export', { value: 'csv', variant: 'ghost', disabled: busy })}
      ${owner && room.stage === 'finished' ? button('返回房间准备下一局', 'reset-room', { variant: 'quiet', disabled: busy }) : ''}
    </div>
    <ul class="result-roles" aria-label="玩家身份">${game.players.map((player) => `<li><strong>${h(player.name)}</strong><span>${h(identityLabel(player))}</span></li>`).join('')}</ul>
  </section>`;
}

export function boardPage(game, room, session, catalog, choice, busy) {
  const model = boardModel(game, session.playerId, choice);
  const current = game.turn?.playerId;
  const banner = turnBanner(game, model.self);
  const owner = session.playerId === room.hostId;
  return `<main id="main" class="shell board-view" tabindex="-1">
    <section class="board-heading">
      <div><p class="kicker"><i aria-hidden="true"></i> ${h(modeName(catalog, game.mode))} <span class="monospace">${h(room.code)}</span>${game.landlordBid ? ` · ${game.landlordBid} 分` : ''}</p><h1>好友牌桌</h1></div>
      <div class="board-heading-actions">
        ${room.players.some(player => player.isAgent) ? button('Agent 席位', 'agent', { variant: 'quiet' }) : ''}
        ${room.canReferee && !game.result ? button('印牌', 'print-card', { variant: 'ghost', disabled: busy }) : ''}
        ${room.canReferee && !game.result ? button('手动裁定', 'manual', { variant: 'ghost' }) : ''}
        ${room.canUndo ? button('撤销上一步', 'undo', { variant: 'quiet', disabled: busy }) : ''}
        ${button('离开房间', 'leave', { variant: 'quiet' })}
      </div>
    </section>
    ${resultPanel(game, room, owner, busy)}
    <div class="board-grid">
      <div class="board-workspace">
        <section class="table-panel" aria-label="牌桌">
          <div class="table-top"><span>${game.turn?.number ? `第 ${game.turn.number} 回合` : '对局'}<span class="middle-dot">·</span>${h(phases[game.turn?.phase] || '牌桌')}</span><span class="table-mode">${h(modeName(catalog, game.mode))}</span></div>
          <div class="table-seats">${game.players.filter((player) => player.id !== model.self?.id).map((player) => renderSeat(player, game, catalog, room, model, current === player.id)).join('')}</div>
          <div class="table-center">
            <div class="turn-banner${banner.active ? ' is-mine' : ''}">
              <span class="table-diamond" aria-hidden="true"></span><strong>${h(banner.title)}</strong><p>${h(cardText(banner.detail))}</p>
              ${game.pending?.card ? button(h(cardName(game.pending.card)), 'card-info', { value: game.pending.card.id, variant: 'chip', title: '查看当前结算的牌' }) : ''}
            </div>
            ${cardPiles(game)}
          </div>
        </section>
        ${handPanel(game, catalog, model, busy, choice)}
      </div>
      ${boardLog(game)}
    </div>
  </main>`;
}

export function playerDialog(player, catalog) {
  const character = characterOf(catalog, player.characterId);
  const zones = [{ name: '装备区', cards: player.equipment }, { name: '判定区', cards: player.judgment }];
  const condition = [player.flipped && '翻面', player.linked && '横置', player.roleModel && '榜样 ' + (characterOf(catalog, player.roleModel.characterId)?.name || '') + ' · 1 体力', !player.alive && '出局'].filter(Boolean);
  if (player.sideCards?.some((card) => card.id && card.name)) zones.push({ name: '角色旁', cards: player.sideCards.filter((card) => card.id && card.name) });
  const markers = Object.entries(player.markers || {});
  const acquired = catalog.characters.flatMap(hero => hero.skills).filter(skill => player.extraSkills?.includes(skill.id));
  return `<div class="player-intro">${avatar(character?.name || player.name, player.characterId || player.id, 'avatar--dialog')}
    <div><strong>${h(character?.name || player.name)}</strong><span>${h(player.name)} · ${h(identityLabel(player))}</span>${vitality(player.hp, player.maxHp)}</div>
  </div>
  <div class="player-status"><span class="pill pill-subtle">${player.handCount} 张手牌</span>${condition.map((item) => `<span class="pill">${item}</span>`).join('')}${markers.map(([key, value]) => `<span class="pill">${h(key)} ${h(value)}</span>`).join('')}</div>
  ${zones.map((zone) => `<section class="player-zone"><h3>${zone.name}</h3>${zone.cards.length ? `<ul>${zone.cards.map((card) => `<li><strong>${h(cardName(card))}</strong><p>${h(cardText(card.description))}</p></li>`).join('')}</ul>` : '<p class="muted">空</p>'}</section>`).join('')}
  ${character?.skills?.length ? `<section class="player-zone"><h3>技能</h3>${skillList(character.skills)}</section>` : ''}
  ${acquired.length ? `<section class="player-zone"><h3>获得的技能</h3>${skillList(acquired)}</section>` : ''}`;
}

export function cardDialog(card) {
  return `<div class="card-detail">${cardFace(card)}<div><span class="pill">${cardType(card).label}</span><p>${h(cardText(card.description || '暂无牌面说明。'))}</p></div></div>`;
}
