import { cardLogName } from './components.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const layer = document.querySelector('#motion-layer');
const middle = rect => rect && ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
const locate = selector => middle(document.querySelector(selector)?.getBoundingClientRect());

export function captureTable() {
  const seats = new Map(Array.from(document.querySelectorAll('[data-seat]'), node =>
    [node.dataset.seat, middle(node.getBoundingClientRect())]));
  const cards = new Map(Array.from(document.querySelectorAll('#hand-row [data-value], .zone-cards [data-value]'), node =>
    [node.dataset.value, middle(node.getBoundingClientRect())]));
  return { seats, cards, center: locate('.turn-banner'), deck: locate('.card-piles .pile:first-child, .pile:first-child'),
    discard: locate('.card-piles .pile:last-child, .pile:last-child') };
}

function visible(point) {
  return point && point.x >= -40 && point.x <= innerWidth + 40 && point.y >= -40 && point.y <= innerHeight + 40;
}

function float(label, tone, from, to, delay, index = 0) {
  if (reduced.matches || !layer || layer.childElementCount >= 28 || !(visible(from) || visible(to))) return;
  const start = visible(from) ? from : to;
  const end = visible(to) ? to : start;
  const node = document.createElement('span');
  node.className = 'motion-token motion-token--' + tone;
  node.textContent = label;
  node.style.left = Math.max(52, Math.min(innerWidth - 52, start.x)) + 'px';
  node.style.top = (start.y + (index % 3 - 1) * 15) + 'px';
  layer.append(node);
  const x = Math.max(52, Math.min(innerWidth - 52, end.x)) - parseFloat(node.style.left);
  const y = end.y - start.y;
  const motion = node.animate([
    { transform: 'translate(-50%, -50%) scale(.7)', opacity: 0, offset: 0 },
    { opacity: 1, offset: 0.2 },
    { transform: 'translate(-50%, -50%) translate(' + x + 'px,' + (y - 12) + 'px) scale(1)', opacity: 1, offset: 0.75 },
    { transform: 'translate(-50%, -50%) translate(' + x + 'px,' + (y - 26) + 'px) scale(.94)', opacity: 0, offset: 1 },
  ], { duration: 620, delay, easing: 'cubic-bezier(.2,.65,.3,1)', fill: 'both' });
  motion.finished.then(() => node.remove(), () => node.remove());
}

const feedback = {
  play: ['card', '使用'], respond: ['card', '应答'], recast: ['card', '重铸'], counter: ['gold', '抵消'],
  reveal: ['card', '展示'], judge: ['gold', '判定'], pick: ['card', '获得'], move: ['card', '移牌'],
  draw: ['card', '摸牌'], discard: ['neutral', '弃置'], equipment: ['gold', '装备'],
  damage: ['hit', '伤害'], healthLoss: ['hit', '失去体力'], heal: ['heal', '回复'],
  rescue: ['heal', '脱离濒死'], dying: ['hit', '濒死'], death: ['hit', '阵亡'],
  lifeChange: ['gold', '接替'], status: ['neutral', '状态'], skill: ['gold', '技能'],
  turn: ['gold', '回合开始'], deck: ['neutral', '洗牌'], force: ['gold', '裁定'],
  manual: ['neutral', '撤销'], win: ['gold', '终局'], game: ['gold', '对局'],
};

const counts = player => ({ 装备: player.equipment.length, 判定: player.judgment.length,
  ...Object.fromEntries((player.sidePiles || []).map(pile => [pile.label, pile.count])) });

export function animateTable(before, after, old, next) {
  if (reduced.matches || !before || !after) return;
  const changed = after.log.filter(entry => entry.id > (before.log.at(-1)?.id || 0));
  changed.forEach((entry, index) => {
    const [tone, action] = feedback[entry.type] || ['neutral', '结算'];
    const targets = entry.targetIds?.length ? entry.targetIds : [entry.targetId || entry.actorId];
    const target = next.seats.get(targets[0]) || next.center;
    const actor = next.seats.get(entry.actorId) || old.seats.get(entry.actorId) || next.center;
    const delay = Math.min(index, 10) * 64;
    const faces = [entry.card, ...(entry.cards || [])].filter(card => card?.kind);
    const face = faces[0];
    const label = ['damage', 'healthLoss', 'heal'].includes(entry.type) && entry.amount
      ? (entry.type === 'heal' ? '+' : '−') + entry.amount : action;
    if (entry.type === 'draw') {
      float('摸牌' + (entry.count ? ' ×' + entry.count : ''), tone, old.deck, actor, delay, index);
    } else if (entry.type === 'discard' || entry.type === 'recast') {
      float(face ? cardLogName(face) + (faces.length > 1 ? ' 等 ' + faces.length + ' 张' : '') : label, tone,
        old.cards.get(face?.id) || target, next.discard || next.center, delay, index);
    } else if (['play', 'respond', 'reveal', 'judge', 'pick', 'move'].includes(entry.type)) {
      const declared = face && entry.kind && entry.kind !== face.kind
        ? { ...face, kind: entry.kind, standardName: undefined } : face;
      float(declared ? cardLogName(declared) + (faces.length > 1 ? ' 等 ' + faces.length + ' 张' : '') : label,
        tone, old.cards.get(face?.id) || (entry.type === 'judge' ? old.deck : actor), next.center || target, delay, index);
      if (entry.type === 'play') targets.filter(id => id && id !== entry.actorId).forEach(id =>
        float('◇', 'gold', next.center, next.seats.get(id), delay + 125, index));
    } else {
      const text = entry.operation === 'print' ? '印牌 ×' + entry.amount : entry.type === 'skill' && entry.skillId
        ? entry.skillId.split(':').at(-1) : label;
      float(text, tone, target, target, delay, index);
    }
  });
  for (const player of after.players) {
    const previous = before.players.find(item => item.id === player.id);
    if (!previous) continue;
    const oldCounts = counts(previous);
    const newCounts = counts(player);
    const movement = [];
    for (const zone of new Set([...Object.keys(oldCounts), ...Object.keys(newCounts)])) {
      const change = (newCounts[zone] || 0) - (oldCounts[zone] || 0);
      if (change) movement.push(zone + (change > 0 ? ' +' : ' −') + Math.abs(change));
    }
    if (previous.handCount !== player.handCount && !changed.some(entry =>
      ['draw', 'discard', 'play', 'respond', 'lifeChange'].includes(entry.type) && entry.actorId === player.id)) {
      const difference = player.handCount - previous.handCount;
      movement.push('手牌 ' + (difference > 0 ? '+' : '−') + Math.abs(difference));
    }
    if (previous.flipped !== player.flipped) movement.push(player.flipped ? '翻面' : '翻回');
    if (previous.linked !== player.linked && !changed.some(entry => entry.type === 'status' && entry.targetId === player.id)) {
      movement.push(player.linked ? '横置' : '重置');
    }
    if (previous.hp !== player.hp && !changed.some(entry => ['damage', 'healthLoss', 'heal', 'lifeChange'].includes(entry.type) && entry.targetId === player.id)) {
      movement.push('体力 ' + previous.hp + ' → ' + player.hp);
    }
    if (JSON.stringify(previous.markers) !== JSON.stringify(player.markers)) movement.push('标记变更');
    if (movement.length) float(movement.join(' · '), 'neutral', next.seats.get(player.id), next.seats.get(player.id), 140);
  }
}

export function animateControl(control) {
  if (reduced.matches || !control) return;
  const point = middle(control.getBoundingClientRect());
  if (!visible(point) || !layer || layer.childElementCount >= 28) return;
  const ripple = document.createElement('i');
  ripple.className = 'motion-ripple';
  ripple.style.left = point.x + 'px';
  ripple.style.top = point.y + 'px';
  layer.append(ripple);
  const motion = ripple.animate([
    { transform: 'translate(-50%, -50%) scale(.4)', opacity: .85 },
    { transform: 'translate(-50%, -50%) scale(1.7)', opacity: 0 },
  ], { duration: 290, easing: 'ease-out' });
  motion.finished.then(() => ripple.remove(), () => ripple.remove());
}

export function clearMotion() {
  layer?.replaceChildren();
}
