import {
  avatar, button, cardFace, characterOf, cardText, difficulties, h, inviteLink, modeName, modeSize, roleName, skillList, typeSampler, vitality,
} from './components.js';

const arrow = '<span class="button-arrow" aria-hidden="true">↗</span>';

export function header(room, connection, cardTheme) {
  const status = { online: '联机在线', loading: '正在连接', offline: '重新连接中', unavailable: '连接不可用' }[connection];
  return `<header class="topbar">
    <div class="shell topbar-inner">
      <button type="button" class="brand" data-action="home" aria-label="三中杀 ${room ? '当前房间' : '大厅'}">
        <span class="seal" aria-hidden="true">三</span><span>三中杀</span>
      </button>
      <nav class="topnav" aria-label="主导航">
        <button type="button" class="nav-current" data-action="home" data-focus="home-link" aria-current="page">${room ? '房间' : '大厅'}</button>
        <button type="button" data-action="catalog">牌册</button>
        <button type="button" data-action="help">玩法</button>
      </nav>
      <label class="card-name-preference"><span>牌名</span><select id="card-name-theme" aria-label="牌名显示">
        <option value="standard">三国杀</option><option value="campus"${cardTheme === 'campus' ? ' selected' : ''}>三中杀校园</option>
      </select></label>
      <span class="connection" data-state="${h(connection)}"><i aria-hidden="true"></i>${h(status)}</span>
    </div>
  </header>`;
}

function joinForm(draft, connection, busy, invitation = false) {
  return `<form id="join-form" class="join-form${invitation ? ' join-form--invite' : ''}" data-form="join">
    <label class="field">
      <span>你的昵称</span>
      <input id="join-name" name="name" required maxlength="40" placeholder="输入昵称" autocomplete="nickname" value="${h(draft.name)}">
    </label>
    ${invitation ? `<input type="hidden" name="code" value="${h(draft.invitedCode)}">` : `
    <label class="field">
      <span>房间码</span>
      <input id="join-code" name="code" required maxlength="400" placeholder="输入房间码或邀请链接" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${h(draft.code)}">
    </label>`}
    <button class="button button--primary" type="submit"${busy || connection !== 'online' ? ' disabled' : ''}>${busy ? '请稍候…' : `加入房间 ${arrow}`}</button>
  </form>`;
}

export function homePage(draft, connection, busy) {
  const invitation = Boolean(draft.invitedCode);
  return `<main id="main" class="shell home view-enter" tabindex="-1">
    <section class="hero${invitation ? ' hero--invite' : ''}" aria-labelledby="hero-title">
      <div class="hero-content">
        ${invitation ? `
        <p class="kicker"><i aria-hidden="true"></i> 好友邀请</p>
        <h1 id="hero-title">来入座吧</h1>
        <p class="hero-description">你受邀加入房间 <strong class="hero-code">${h(draft.invitedCode)}</strong>。</p>
        ${joinForm(draft, connection, busy, true)}
        <button type="button" class="text-button hero-return" data-action="clear-invite">‹ 返回大厅</button>
        ` : `
        <p class="kicker"><i aria-hidden="true"></i> 同学之间的在线牌局</p>
        <h1 id="hero-title">三中杀</h1>
        <p class="hero-description">叫上老同学，开一桌牌。</p>
        <div class="hero-actions">
          ${button(`创建房间 ${arrow}`, 'create', { variant: 'primary', focus: 'create-room', disabled: connection !== 'online' || busy })}
          ${button('加入房间 <span class="button-arrow" aria-hidden="true">↓</span>', 'focus-join', { variant: 'ghost', focus: 'join-link' })}
        </div>`}
      </div>
    </section>
    <div class="lobby-grid${invitation ? ' lobby-grid--invite' : ''}">
      ${invitation ? '' : `<section class="panel join-panel" aria-labelledby="join-title">
        <div class="section-heading">
          <span class="section-mark" aria-hidden="true">入</span>
          <div><h2 id="join-title">加入好友的房间</h2><p>拿到房间码或邀请链接，就能入座。</p></div>
        </div>
        ${joinForm(draft, connection, busy)}
      </section>`}
      <button type="button" class="panel codex-panel" data-action="catalog" aria-label="打开牌册，查看角色与牌面">
        <span class="codex-copy"><span class="kicker"><i aria-hidden="true"></i> 角色与牌面</span><strong>翻开牌册</strong><span class="codex-link">浏览图鉴 <span aria-hidden="true">↗</span></span></span>
        ${typeSampler()}
      </button>
    </div>
    <footer class="home-footer"><span>三中杀 · 好友牌局</span><button type="button" class="text-button" data-action="help">查看游戏玩法 <span aria-hidden="true">↗</span></button></footer>
  </main>`;
}

function roomHeading(room, title, description) {
  return `<section class="room-heading">
    <div>
      <p class="kicker"><i aria-hidden="true"></i> 房间 <span class="monospace">${h(room.code)}</span></p>
      <h1>${title}</h1>
      <p>${description}</p>
    </div>
    <div class="room-heading-actions">
      ${button('邀请好友 <span aria-hidden="true">↗</span>', 'invite', { variant: 'primary', focus: 'invite' })}
      ${button('离开房间', 'leave', { variant: 'ghost', focus: 'leave' })}
    </div>
  </section>`;
}

function lobbySeat(player, room, session, owner, busy) {
  const isSelf = player.id === session.playerId;
  const agentStatus = player.agentStatus === 'fallback' ? '大师托管' : player.connected ? '在线' : '待连接';
  const title = player.isAgent ? 'Agent · ' + agentStatus : player.isBot ? `陪练 · ${difficulties[player.difficulty] || '标准'}` : player.connected ? '在线' : '暂时离线';
  const status = player.isBot ? '' : `<i class="seat-status ${player.connected ? 'is-online' : ''}" aria-hidden="true"></i>`;
  const removeAction = player.isAgent ? 'revoke-agent' : player.isBot ? 'remove-bot' : 'kick-player';
  return `<li class="lobby-seat">
    ${avatar(player.name, player.id)}
    <div class="seat-copy"><div><strong>${h(player.name)}${isSelf ? '（你）' : ''}</strong>
      ${player.id === room.hostId ? '<span class="pill">房主</span>' : ''}</div>
      <span class="seat-caption">${status}${h(title)}</span></div>
    ${!isSelf && (owner || player.canManageAgent) ? button('移除', removeAction, { value: player.id, variant: 'quiet', disabled: busy, title: `移除 ${player.name}` }) : ''}
  </li>`;
}

function roomSettings(room, catalog, owner, busy) {
  const { settings } = room;
  const selectedPacks = new Set(settings.packs);
  const chosen = catalog.modes.find((mode) => mode.id === settings.mode);
  const modes = catalog.modes.length ? catalog.modes : [{ id: settings.mode, name: modeName(catalog, settings.mode) }];
  const disabled = owner && !busy ? '' : ' disabled';
  const double = settings.mode === 'doubleTeams';
  const offers = double ? settings.doubleOfferCount ?? 5 : settings.offerCount;
  return `<section class="panel settings-panel" aria-labelledby="settings-title">
    <div class="panel-title"><h2 id="settings-title">对局设置</h2>${owner ? '' : '<span class="pill pill-subtle">房主设置</span>'}</div>
    <div class="settings-fields">
      <label class="field"><span>游戏模式</span>
        <select data-setting="mode"${disabled}>
          ${modes.map((mode) => `<option value="${h(mode.id)}"${mode.id === settings.mode ? ' selected' : ''}>${h(mode.name)}${mode.minPlayers ? ` · ${h(modeSize(mode))}` : ''}</option>`).join('')}
        </select>
      </label>
      <label class="field"><span>每人可选角色数</span>
        <select data-setting="${double ? 'doubleOfferCount' : 'offerCount'}"${disabled}>
          ${[2, 3, 4, 5, 6].map((count) => `<option value="${count}"${count === offers ? ' selected' : ''}>${count} 位</option>`).join('')}
        </select>
      </label>
    </div>
    <fieldset class="pack-fieldset"><legend>启用卡包</legend>
      ${catalog.packs.length ? `<div class="pack-grid">${catalog.packs.map((pack) => `
        <label class="pack-option${selectedPacks.has(pack.id) ? ' is-on' : ''}">
          <input type="checkbox" data-pack="${h(pack.id)}"${selectedPacks.has(pack.id) ? ' checked' : ''}${owner && !busy && !pack.required ? '' : ' disabled'}>
          <span><strong>${h(pack.name)}${pack.required ? ' <small>必选</small>' : ''}</strong><small>${h(pack.description)}</small></span>
        </label>`).join('')}</div>` : '<p class="muted">正在载入卡包…</p>'}
    </fieldset>
    <label class="manual-toggle"><span><strong>允许手动裁定</strong><small>有权限的玩家可在对局中裁定、印牌或撤销。操作记入公共记录。</small></span>
      <input type="checkbox" data-setting="manual" role="switch"${settings.manual ? ' checked' : ''}${disabled}>
    </label>
    <label class="field"><span>可裁定的玩家</span>
      <select data-setting="manualAccess"${disabled} aria-label="裁定权限范围">
        <option value="members">全体在座玩家</option>
        <option value="host"${settings.manualAccess === 'host' ? ' selected' : ''}>仅房主</option>
      </select>
    </label>
    <div class="settings-start">
      <p class="muted">${h(room.startReason || (owner && room.canStart ? '人员齐备，可以进入选将。' : !owner ? '等待房主开始选将。' : chosen ? `当前模式需要 ${modeSize(chosen)}。` : '等待玩家入座。'))}</p>
      ${owner ? button((settings.mode === 'landlord' ? '开始叫分' : '开始选将') + ' <span aria-hidden="true">→</span>', 'start', { variant: 'primary', focus: 'start-room', disabled: busy || !room.canStart }) : ''}
    </div>
  </section>`;
}

export function roomPage(room, session, catalog, draft, busy) {
  const owner = room.hostId === session.playerId;
  const mode = catalog.modes.find((entry) => entry.id === room.settings.mode);
  const vacancies = Math.max(0, (mode?.maxPlayers || room.players.length) - room.players.length);
  const botCount = room.players.filter((player) => player.isBot).length;
  return `<main id="main" class="shell room-view view-enter" tabindex="-1">
    ${roomHeading(room, '等好友入座', '分享邀请链接，让朋友直接进入这个房间。')}
    <div class="room-grid">
      <section class="panel seats-panel" aria-labelledby="seats-title">
        <div class="panel-title"><h2 id="seats-title">在座玩家</h2><span class="pill">${room.players.length} 人${botCount ? ` · ${botCount} 位陪练` : ''}</span></div>
        <ul class="lobby-seats">${room.players.map((player) => lobbySeat(player, room, session, owner, busy)).join('')}
          ${vacancies ? `<li class="lobby-seat empty-seat"><span class="empty-avatar" aria-hidden="true">＋</span><div class="seat-copy"><strong>还有座位</strong><span class="seat-caption">邀请好友，或加入电脑陪练</span></div></li>` : ''}
        </ul>
        ${owner ? `<form class="bot-form" data-form="bot">
          <label class="field"><span>陪练难度</span><select name="difficulty" id="bot-difficulty"${busy || (mode && !vacancies) ? ' disabled' : ''}>${Object.entries(difficulties).map(([id, label]) => `<option value="${id}"${id === draft.difficulty ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
          <button class="button button--ghost" type="submit"${busy || (mode && !vacancies) ? ' disabled' : ''}><span aria-hidden="true">＋</span> 添加陪练</button>
        </form>` : ''}
        ${room.canAddAgent || room.players.some(player => player.isAgent) ? `<div class="agent-entry-actions">
          ${room.canAddAgent ? button('一键加入大师 Agent', 'agent-add-master', { variant: 'primary', disabled: busy }) : ''}
          ${room.canAddAgent ? button('一键加入 Jev', 'agent-add-jev', { variant: 'primary', disabled: busy }) : ''}
          ${button('接入 Agent', 'agent', { variant: 'ghost', disabled: busy })}</div>` : ''}
      </section>
      ${roomSettings(room, catalog, owner, busy)}
    </div>
    ${room.recordCount ? `<section class="panel room-records" aria-label="房间战报">
      <div><h2>房间战报</h2><p>已结束的 ${h(room.recordCount)} 局对局结果。</p></div>
      <div class="result-actions">${button('下载 JSON', 'export', { value: 'json', variant: 'ghost', disabled: busy })}${button('下载 CSV', 'export', { value: 'csv', variant: 'ghost', disabled: busy })}</div>
    </section>` : ''}
  </main>`;
}

export function bidPage(room, session, catalog, busy) {
  const auction = room.auction;
  const active = auction.actorId === session.playerId;
  const name = id => room.players.find(player => player.id === id)?.name || '玩家';
  const options = [0, 1, 2, 3].filter(points => !points || points > auction.points);
  return `<main id="main" class="shell selection-view" tabindex="-1">
    <div class="selection-heading"><h1>斗地主 · 叫分</h1>
      <p role="status">${active ? '轮到你叫分。' : `等待 ${h(name(auction.actorId))} 叫分。`}</p></div>
    <section class="panel character-details">
      <h2>你的候选武将</h2><ul>${room.choices.map(id => `<li>${h(characterOf(catalog, id)?.name || id)}</li>`).join('')}</ul>
      ${auction.calls.length ? `<ul>${auction.calls.map(call => `<li>${h(name(call.id))} · ${call.points ? call.points + ' 分' : '不叫'}</li>`).join('')}</ul>` : ''}
      <div class="decision-actions">${options.map(points => button(points ? points + ' 分' : '不叫', 'bid', { value: points, disabled: !active || busy, variant: points ? 'primary' : 'ghost' })).join('')}
        ${room.hostId === session.playerId ? button('取消开局', 'cancel-start', { variant: 'quiet', disabled: busy }) : ''}
      </div>
    </section>
  </main>`;
}

export function selectionPage(room, session, catalog, choice, busy, order = []) {
  const self = room.players.find((player) => player.id === session.playerId);
  const current = characterOf(catalog, choice || self?.characterId) || { id: choice || self?.characterId };
  const readyCount = room.players.filter((player) => player.ready).length;
  const owner = room.hostId === session.playerId;
  const locked = Boolean(self?.ready || self?.characterId);
  const name = current.name || (current.id ? '角色' : '');
  const double = room.settings.mode === 'doubleTeams';
  const lineup = locked ? room.lineup || [] : order;
  const lineupNames = [0, 1].map(index => characterOf(catalog, lineup[index])?.name || '待选择');
  const privateDuty = room.privateDuty;
  const duty = privateDuty ? (privateDuty.team ? roleName(privateDuty.team) + ' · ' : '') + roleName(privateDuty.role) : '';
  const description = double ? '选两名角色并排列首发和接替顺序。'
    : room.auction ? '本局 ' + room.auction.points + ' 分。选将结束后由地主先行动。' : '每人选好一位角色后，牌局自动开始。';
  return `<main id="main" class="shell room-view selection-view view-enter" tabindex="-1">
    ${roomHeading(room, '挑选角色', description)}
    ${duty ? `<p class="private-duty"><span>你的身份 · 仅你可见</span><strong>${h(duty)}</strong></p>` : ''}
    <div class="selection-progress"><span>${readyCount} / ${room.players.length} 人已选</span><progress aria-label="选将进度" value="${readyCount}" max="${room.players.length || 1}"></progress>${owner ? button('取消选将', 'cancel-start', { variant: 'quiet', disabled: busy }) : ''}</div>
    <div class="selection-grid">
      <section class="selection-choices" aria-label="你的候选角色">
        ${locked ? `<div class="panel selection-wait"><span class="section-mark" aria-hidden="true">✓</span><h2>已选 ${h(name)}</h2><p>等其他玩家选好后一起开局。</p></div>` : !room.choices.length ? '<p class="muted">正在准备候选角色…</p>' : room.choices.map((id) => {
          const character = characterOf(catalog, id);
          const isSelected = id === current.id;
          const slot = double ? lineup.indexOf(id) : -1;
          return `<button type="button" class="character-choice${isSelected ? ' is-selected' : ''}" data-action="character-choice" data-value="${h(id)}" data-focus="character-${h(id)}" aria-pressed="${isSelected}">
            ${avatar(character?.name, id, 'avatar--portrait')}
            <strong>${h(character?.name || '候选角色')}</strong>
            <span>${character?.maxHp ? `体力 ${h(character.initialHp || character.hp)} / ${h(character.maxHp)}` : '查看角色'}</span>
            <span class="choice-indicator">${slot === 0 ? '首发' : slot === 1 ? '接替' : isSelected ? '正在查看' : '查看并选择'}</span>
          </button>`;
        }).join('')}
      </section>
      ${current.id ? `<section class="panel character-details" aria-label="角色详情">
        <div class="panel-title"><h2>${h(name)}</h2>${current.maxHp ? vitality(current.initialHp || current.hp, current.maxHp) : ''}</div>
        ${double ? `<ol class="lineup-order"><li>首发 <strong>${h(lineupNames[0])}</strong></li><li>接替 <strong>${h(lineupNames[1])}</strong></li></ol>` : ''}
        ${current.skills ? skillList(current.skills) : '<p class="muted">正在载入技能…</p>'}
        ${locked ? '' : double ? `<div class="decision-actions">
          ${button('设为首发', 'lineup-first', { value: current.id, variant: 'ghost', disabled: busy })}
          ${button('设为接替', 'lineup-second', { value: current.id, variant: 'ghost', disabled: busy })}
          ${button('确认出场顺序', 'select', { variant: 'primary', focus: 'confirm-character', disabled: busy || !lineup[0] || !lineup[1] })}
        </div>` : button('确认角色 <span aria-hidden="true">→</span>', 'select', { value: current.id, variant: 'primary', focus: 'confirm-character', disabled: busy })}
      </section>` : ''}
    </div>
  </main>`;
}

function isLoopback(origin) {
  try {
    return /^(localhost|127\.|\[::1\]$)/i.test(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export function inviteDialog(room) {
  const lan = room.lanOrigin ? inviteLink(room, room.lanOrigin) : '';
  const link = inviteLink(room, room.shareOrigin || (isLoopback(location.origin) ? room.lanOrigin : null) || location.origin);
  const message = isLoopback(link)
    ? '这个地址仅可在本机打开。可用房主的公网地址，或稍后重新获取邀请链接。'
    : lan === link
      ? '和好友连同一个 Wi-Fi 时，可把这个链接发给好友。'
      : '把邀请链接发给朋友。打开后填写昵称，即可加入这个房间。';
  return `<p class="dialog-intro">${message}</p>
    <label class="invite-code"><span>房间码</span><input type="text" id="invite-code" value="${h(room.code)}" readonly spellcheck="false"></label>
    <label class="field"><span>邀请链接</span>
      <input id="invite-link" type="url" value="${h(link)}" readonly spellcheck="false">
    </label>
    <div class="dialog-actions">
      ${button('复制邀请链接', 'copy-invite', { variant: 'primary', value: link })}
      ${button('复制房间码', 'copy-invite', { variant: 'ghost', value: room.code })}
    </div>
    ${lan && lan !== link ? `<details class="lan-details"><summary>同一 Wi-Fi 的邀请链接</summary><label class="field"><span>局域网链接</span><input id="invite-lan-link" type="url" value="${h(lan)}" readonly spellcheck="false"></label>${button('复制局域网链接', 'copy-invite', { variant: 'ghost', value: lan })}</details>` : ''}
    ${isLoopback(link) || lan === link ? button('重新获取邀请链接', 'refresh-invite', { variant: 'quiet', className: 'refresh-invite' }) : ''}`;
}

export function catalogDialog(catalog) {
  const examples = [
    { type: 'basic', name: '基础牌', suit: 'heart', rank: 'A', detail: '出牌、响应与回复体力。' },
    { type: 'trick', name: '锦囊牌', suit: 'club', rank: 'Q', detail: '改变牌局与对手的选择。' },
    { type: 'equipment', name: '装备牌', suit: 'diamond', rank: 'K', detail: '提供持续效果或改变距离。' },
  ];
  return `<div class="catalog-samples" aria-label="三类牌面">${examples.map((card) => `
    <div>${cardFace(card)}<p>${h(card.detail)}</p></div>`).join('')}</div>
    <div class="catalog-head">
      <h3>角色图鉴</h3>
      ${catalog.characters.length ? '<label class="field"><span>查找角色</span><input id="catalog-search" type="search" placeholder="搜索名字或技能" autocomplete="off"></label>' : ''}
    </div>
    ${catalog.characters.length ? `
      <p id="catalog-empty" class="muted" hidden>没有符合搜索条件的角色。</p>
      <div class="catalog-list">${catalog.characters.map((character) => `<details class="catalog-character" data-search="${h([character.name, ...character.skills.map((skill) => skill.name)].join(' ').toLowerCase())}">
        <summary>${avatar(character.name, character.id)}<strong>${h(character.name)}</strong>${vitality(character.initialHp || character.hp, character.maxHp || character.hp)}</summary>
        ${skillList(character.skills)}
      </details>`).join('')}</div>` : '<p class="muted">角色图鉴暂未载入。</p>'}`;
}

export function helpDialog(catalog) {
  return `<ol class="help-steps">
    <li><strong>开房并邀请</strong><p>填昵称创建房间，把链接发给同学。也可以用房间码加入，或由房主添加电脑陪练。</p></li>
    <li><strong>选好自己的角色</strong><p>房主选择模式和卡包后开始选将，所有真人玩家确认角色即开局。</p></li>
    <li><strong>按牌桌提示操作</strong><p>点击手牌查看说明，按提示选择目标，再确认出牌。需要响应时，牌桌会列出可用的牌和操作。</p></li>
    <li><strong>回看对局</strong><p>在牌桌查看过程记录。对局结束后，选择 JSON 或 CSV 下载结果。</p></li>
  </ol>
  <details class="player-zone"><summary>斗地主规则</summary><p>三人按顺序叫分，再从各自候选中选将。地主加一点体力和上限，由地主先手。跋扈在准备阶段多摸一张，出牌阶段可多使用一张杀。飞扬可用两张手牌弃掉判定区的一张牌。农民队友阵亡时，存活农民可摸两张或回一点体力。</p></details>
  <details class="player-zone"><summary>双命对抗规则</summary><p>四人或六人入桌，每方一名主将，其余为副将。默认五选二并排定顺序。第一命只公开首发角色。阵亡时亮明阵营及身份，弃掉牌并让接替角色摸四张。击败对方主将的两条命即获胜。</p></details>
  ${catalog.modes.length ? `<div class="help-modes"><h3>对局模式</h3><ul>${catalog.modes.map((mode) => `<li><strong>${h(mode.name)}</strong><span>${h(modeSize(mode))}</span></li>`).join('')}</ul></div>` : ''}`;
}
