const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const h = (value) => String(value ?? '').replace(/[&<>"']/g, (symbol) => htmlEntities[symbol]);

export const emptyCatalog = { characters: [], modes: [], packs: [] };

export const difficulties = { easy: '轻松', normal: '标准', hard: '进阶', expert: '大师' };

export const roles = {
  lord: '主公', guard: '忠臣', loyalist: '忠臣', rebel: '反贼', renegade: '内奸', fighter: '参战者',
  spy: '内奸', red: '红队', blue: '蓝队',
  teamA: '青队', teamB: '赤队', 'team-a': '青队', 'team-b': '赤队', free: '自由', duelist: '对手',
};

export const phases = {
  start: '回合开始', preparation: '准备阶段', judge: '判定阶段', draw: '摸牌阶段',
  play: '出牌阶段', discard: '弃牌阶段', end: '回合结束', finish: '结束阶段',
};

export const skillKinds = { active: '主动', passive: '锁定 / 被动', reactive: '触发', manual: '手动裁定' };

const cardTypes = {
  basic: { label: '基础', theme: 'basic', emblem: '基' },
  trick: { label: '锦囊', theme: 'trick', emblem: '谋' },
  scroll: { label: '锦囊', theme: 'trick', emblem: '谋' },
  delayed: { label: '延时锦囊', theme: 'delayed', emblem: '时' },
  equipment: { label: '装备', theme: 'gear', emblem: '器' },
  equip: { label: '装备', theme: 'gear', emblem: '器' },
};

const suits = {
  heart: ['♥', '红桃'], diamond: ['♦', '方块'], club: ['♣', '梅花'], spade: ['♠', '黑桃'],
  红桃: ['♥', '红桃'], 方块: ['♦', '方块'], 梅花: ['♣', '梅花'], 黑桃: ['♠', '黑桃'],
};

export function suitName(suit) {
  return suits[suit]?.[1];
}

export function roleName(role) {
  return role ? roles[role] || role : '身份未揭示';
}

export function cardType(card) {
  return cardTypes[card?.type] || cardTypes.basic;
}

export function cardName(card) {
  if (!card) return '卡牌';
  const [symbol] = suits[card.suit] ?? [card.suit];
  return [card.name, [symbol, card.rank].filter(Boolean).join('')].filter(Boolean).join(' ');
}

export function cardFace(card) {
  const category = cardType(card);
  const [symbol, suitName] = suits[card.suit] ?? ['', ''];
  const red = symbol === '♥' || symbol === '♦';
  return `<span class="card-face card-face--${category.theme}">
    <span class="card-meta"><span class="card-rank${red ? ' is-red' : ''}" aria-label="${h(suitName + (card.rank || ''))}">${h(symbol + (card.rank || ''))}</span><span>${category.label}</span></span>
    <span class="card-art" aria-hidden="true"></span>
    <strong class="card-title">${h(card.name || category.label + '牌')}</strong>
  </span>`;
}

export function typeSampler() {
  return `<span class="art-fan" aria-hidden="true">
    <span class="art-fan-card">${cardFace({ type: 'basic', name: '基础', suit: 'heart', rank: 'A' })}</span>
    <span class="art-fan-card">${cardFace({ type: 'trick', name: '锦囊', suit: 'club', rank: 'Q' })}</span>
    <span class="art-fan-card">${cardFace({ type: 'equipment', name: '装备', suit: 'diamond', rank: 'K' })}</span>
  </span>`;
}

export function characterOf(catalog, id) {
  return catalog.characters.find((character) => character.id === id);
}

export function avatar(name, id, size = '') {
  const mark = Array.from(name || '席')[0];
  let color = 0;
  for (const letter of String(id ?? name ?? '')) color = (color + letter.codePointAt(0)) % 6;
  return `<span class="avatar ${size}" data-tone="${color}" aria-hidden="true">${h(mark)}</span>`;
}

export function vitality(hp, maxHp) {
  const current = Math.max(0, Number(hp) || 0);
  const maximum = Math.max(0, Number(maxHp) || 0);
  const pips = Array.from({ length: Math.min(maximum, 8) }, (_, i) => `<i class="${i < current ? 'filled' : ''}"></i>`).join('');
  return `<span class="vitality" aria-label="体力 ${current} / ${maximum}"><span class="vitality-pips" aria-hidden="true">${pips}</span><span>${current}/${maximum}</span></span>`;
}

export function skillList(skills = []) {
  if (!skills.length) return '<p class="muted">这个角色没有独立技能。</p>';
  return `<ul class="skill-list">${skills.map((skill) => `<li><div><strong>${h(skill.name)}</strong><span class="pill pill-subtle">${h(skillKinds[skill.kind] || '技能')}</span></div><p>${h(skill.description)}</p>${skill.note ? `<p class="skill-note">${h(skill.note)}</p>` : ''}</li>`).join('')}</ul>`;
}

export function button(label, action, options = {}) {
  const { variant = '', value, disabled, className = '', title, focus, pressed } = options;
  return `<button type="button" class="button ${variant ? 'button--' + variant : ''} ${className}" data-action="${h(action)}"${value !== undefined ? ` data-value="${h(value)}"` : ''}${disabled ? ' disabled' : ''}${title ? ` title="${h(title)}"` : ''}${focus ? ` data-focus="${h(focus)}"` : ''}${pressed !== undefined ? ` aria-pressed="${Boolean(pressed)}"` : ''}>${label}</button>`;
}

export function modeName(catalog, id) {
  return catalog.modes.find((mode) => mode.id === id)?.name || ({ identity: '身份局', duel: '双人对决', teams: '组队战', free: '自由混战' }[id]) || '房间对局';
}

export function modeSize(mode) {
  if (!mode) return '';
  if (mode.playerCounts?.length) return `${mode.playerCounts.join(' / ')} 人`;
  return mode.minPlayers === mode.maxPlayers ? `${mode.minPlayers} 人` : `${mode.minPlayers}–${mode.maxPlayers} 人`;
}

export function inviteLink(room, origin = room.shareOrigin || location.origin) {
  try {
    const link = new URL('/', origin);
    if (!['http:', 'https:'].includes(link.protocol)) throw new TypeError('Invalid invite URL');
    link.searchParams.set('room', room.code);
    return link.href;
  } catch {
    return new URL(`/?room=${encodeURIComponent(room.code)}`, location.origin).href;
  }
}

export function playerName(players, id) {
  return players.find((player) => player.id === id)?.name || '玩家';
}
