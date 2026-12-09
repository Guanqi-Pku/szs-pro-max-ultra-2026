'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { io } = require('socket.io-client');
const { createServer } = require('../server');

async function openTable(t, options = {}) {
    const app = createServer({ dataDir: null, botDelayMs: 0, ...options });
    const clients = new Set();
    app.httpServer.listen(0, '127.0.0.1');
    await once(app.httpServer, 'listening');
    const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
    let closed = false;
    async function close() {
        if (closed) return;
        closed = true;
        for (const socket of clients) socket.disconnect();
        await app.close();
    }
    t.after(close);

    async function connect(token) {
        const socket = io(origin, {
            auth: typeof token === 'object' ? token : token ? { token } : {},
            autoConnect: false,
            forceNew: true,
            reconnection: false,
        });
        clients.add(socket);
        let latest;
        socket.on('state', (state) => { latest = state; });
        const sessionEvent = once(socket, 'session', { signal: AbortSignal.timeout(5000) });
        socket.connect();
        const [session] = await sessionEvent;

        function waitFor(predicate) {
            if (latest && predicate(latest)) return Promise.resolve(latest);
            return new Promise((resolve, reject) => {
                function onState(state) {
                    if (!predicate(state)) return;
                    clearTimeout(timer);
                    socket.off('state', onState);
                    resolve(state);
                }
                const timer = setTimeout(() => {
                    socket.off('state', onState);
                    reject(new Error('等待房间状态超时：' + String(predicate)));
                }, 5000);
                socket.on('state', onState);
            });
        }

        function request(event, payload = {}) {
            return socket.timeout(5000).emitWithAck(event, payload);
        }
        async function accept(event, payload = {}) {
            const reply = await request(event, payload);
            assert.equal(reply.ok, true, event + ' ' + (reply.error || ''));
            return reply.data;
        }
        return { socket, session, waitFor, request, accept, state: () => latest };
    }
    return { origin, connect, close };
}

test('房间只允许房主调整设置和电脑座位，玩家可凭原席位重新连接', async (t) => {
    const table = await openTable(t);
    const host = await table.connect();
    const guest = await table.connect();
    assert.notEqual(host.session.playerId, guest.session.playerId);
    assert.ok(host.session.token);
    await host.accept('room:create', { name: '房主' });
    const { room } = await host.waitFor((s) => s.room?.stage === 'lobby');
    assert.equal(room.hostId, host.session.playerId);
    await guest.accept('room:join', { name: '二号座位', code: room.code });
    const twoSeats = await host.waitFor((s) => s.room?.players.length === 2);
    assert.ok(twoSeats.room.players.some((p) => p.id === guest.session.playerId));

    assert.equal((await guest.request('room:configure', { mode: 'teams' })).ok, false);
    assert.equal((await guest.request('room:addBot', { difficulty: 'hard' })).ok, false);
    await host.accept('room:configure', { mode: 'duel', offerCount: 3 });
    const configured = await guest.waitFor((s) => s.room?.settings.mode === 'duel'
        && s.room.settings.offerCount === 3);
    assert.equal(configured.room.players.length, 2);

    guest.socket.disconnect();
    await host.waitFor((s) => s.room?.players.some((p) => p.id === guest.session.playerId && !p.connected));
    const resumed = await table.connect(guest.session.token);
    assert.equal(resumed.session.playerId, guest.session.playerId);
    const back = await resumed.waitFor((s) => s.room?.code === room.code
        && s.room.players.some((p) => p.id === guest.session.playerId && p.connected));
    assert.equal(back.room.players.length, 2);
    assert.equal(back.room.players.find((p) => p.id === guest.session.playerId).name, '二号座位');

    await resumed.accept('room:leave');
    await host.waitFor((s) => s.room?.players.length === 1);
    assert.equal((await host.request('room:addBot', { difficulty: 'unsupported' })).ok, false);
    await host.accept('room:addBot', { difficulty: 'expert' });
    const withBot = await host.waitFor((s) => s.room?.players.some((p) => p.isBot));
    const bot = withBot.room.players.find((p) => p.isBot);
    assert.equal(bot.difficulty, 'expert');
    await host.accept('room:removeBot', { playerId: bot.id });
    const withoutBot = await host.waitFor((s) => s.room?.players.length === 1);
    assert.equal(withoutBot.room.canStart, false);
});

test('选将、活跃玩家视角及对外公开的健康检查可从真实网络入口使用', async (t) => {
    const table = await openTable(t);
    const health = await fetch(table.origin + '/healthz');
    assert.equal(health.status, 200);
    const catalog = await fetch(table.origin + '/api/catalog');
    assert.equal(catalog.status, 200);
    assert.match(catalog.headers.get('content-type'), /json/);
    const abilities = (await catalog.json()).characters.find(hero => hero.id === 'hero_005').skills;
    assert.equal(abilities.find(skill => skill.name === '收大小本').kind, 'active');
    const home = await fetch(table.origin);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /html/);

    const host = await table.connect();
    const guest = await table.connect();
    await host.accept('room:create', { name: '桌长' });
    const { room } = await host.waitFor((s) => s.room?.stage === 'lobby');
    await host.accept('room:configure', { mode: 'duel', offerCount: 3, manual: true, manualAccess: 'host' });
    await guest.accept('room:join', { name: '同桌', code: room.code });
    await host.accept('room:start');
    const [a, b] = await Promise.all([
        host.waitFor((s) => s.room?.stage === 'select'),
        guest.waitFor((s) => s.room?.stage === 'select'),
    ]);
    assert.equal(a.room.choices.length, 3);
    assert.equal(b.room.choices.length, 3);
    assert.equal((await host.request('room:select', { characterId: 'missing' })).ok, false);
    const first = a.room.choices[0];
    const second = b.room.choices.find((id) => id !== first);
    assert.ok(second);
    await host.accept('room:select', { characterId: first });
    await guest.accept('room:select', { characterId: second });
    const [viewA, viewB] = await Promise.all([
        host.waitFor((s) => s.room?.stage === 'playing'),
        guest.waitFor((s) => s.room?.stage === 'playing'),
    ]);
    assert.equal(viewA.game.turn.playerId, viewB.game.turn.playerId);
    const own = viewA.game.players.find((p) => p.id === host.session.playerId);
    const visitor = viewB.game.players.find((p) => p.id === guest.session.playerId);
    assert.ok(own.hand.length > 0 && visitor.hand.length > 0);
    for (const card of own.hand) assert.ok(!JSON.stringify(viewB).includes(JSON.stringify(card.id)));
    for (const card of visitor.hand) assert.ok(!JSON.stringify(viewA).includes(JSON.stringify(card.id)));
    const notActive = viewA.game.turn.playerId === host.session.playerId ? guest : host;
    assert.equal((await notActive.request('game:act', { action: { type: 'end' } })).ok, false);

    const draw = { type: 'force', operation: 'draw', targetId: host.session.playerId, amount: 2, reason: '摸牌核对' };
    assert.equal((await guest.request('game:act', { action: draw })).ok, false);
    assert.equal((await host.request('game:act', { action: draw, revision: viewA.room.revision - 1 })).ok, false);
    await host.accept('game:act', { action: draw, revision: viewA.room.revision });
    const drawn = await host.waitFor((s) => s.room?.revision > viewA.room.revision);
    assert.equal(drawn.game.players.find((p) => p.id === host.session.playerId).hand.length, own.hand.length + 2);
    assert.equal(drawn.room.canUndo, true);
    await host.accept('game:act', { action: { type: 'force', operation: 'undo' }, revision: drawn.room.revision });
    const undone = await host.waitFor((s) => s.room?.revision > drawn.room.revision);
    assert.deepEqual(undone.game.players.find((p) => p.id === host.session.playerId).hand, own.hand);
    assert.equal(undone.room.canUndo, false);
});

test('离线托管后可恢复真人席位，撤销终局会一并移除导出的战绩', async (t) => {
    const engine = require('../game');
    const catalog = engine.getCatalog();
    const ordinary = new Set(['hero_001', 'hero_006', 'hero_007', 'hero_010', 'hero_011', 'hero_036']);
    const table = await openTable(t, {
        offlineDelayMs: 25,
        engine: {
            ...engine,
            getCatalog: () => ({ ...catalog, characters: catalog.characters.filter(({ id }) => ordinary.has(id)) }),
            createGame: (options) => engine.createGame({ ...options, seed: 1 }),
        },
    });
    const originalHost = await table.connect();
    const originalGuest = await table.connect();
    await originalHost.accept('room:create', { name: '桌长' });
    const { room } = await originalHost.waitFor((state) => state.room?.stage === 'lobby');
    await originalHost.accept('room:configure', { mode: 'duel', packs: ['core'], offerCount: 3, manual: true, manualAccess: 'host' });
    await originalGuest.accept('room:join', { name: '同桌', code: room.code });
    await originalHost.accept('room:start');
    for (const client of [originalHost, originalGuest]) {
        const { room: selection } = await client.waitFor((state) => state.room?.stage === 'select');
        await client.accept('room:select', { characterId: selection.choices[0] });
    }

    const ready = await Promise.all([originalHost, originalGuest].map((client) =>
        client.waitFor((state) => state.room?.stage === 'playing')));
    const hostIsActive = ready[0].game.legalActions.length > 0;
    const [actor, observer] = hostIsActive ? [originalHost, originalGuest] : [originalGuest, originalHost];
    assert.ok(actor.state().game.legalActions.length);
    actor.socket.disconnect();
    const automated = await observer.waitFor((state) => state.room?.revision > ready[0].room.revision
        && state.room.players.some(({ id, connected }) => id === actor.session.playerId && !connected));
    assert.equal(automated.room.players.find(({ id }) => id === actor.session.playerId).isBot, false);
    const resumed = await table.connect(actor.session.token);
    assert.equal(resumed.session.playerId, actor.session.playerId);
    await resumed.waitFor((state) => state.room?.code === room.code && state.room.revision >= automated.room.revision
        && state.room.players.some(({ id, connected }) => id === actor.session.playerId && connected));

    const [host, guest] = hostIsActive ? [resumed, observer] : [observer, resumed];
    const targetId = guest.session.playerId;
    async function adjudicate(operation, fields) {
        const revision = host.state().room.revision;
        await host.accept('game:act', { action: { type: 'force', operation, ...fields }, revision });
        return host.waitFor((state) => state.room?.revision > revision);
    }
    let after = await adjudicate('setHp', { targetId, amount: 0 });
    for (let limit = 0; after.room.stage !== 'finished' && limit < 20; limit++) {
        const responsePending = Boolean(after.game.pending);
        after = await adjudicate(responsePending ? 'skip' : 'setHp', responsePending ? {} : { targetId, amount: 0 });
    }
    assert.equal(after.room.stage, 'finished');
    assert.equal(after.room.recordCount, 1);
    assert.equal(JSON.parse((await guest.accept('game:export', { format: 'json' })).content).matches.length, 1);
    assert.equal((await guest.request('game:act', { action: { type: 'force', operation: 'undo' } })).ok, false);

    const undone = await adjudicate('undo', { reason: '恢复终局前状态' });
    assert.equal(undone.room.stage, 'playing');
    assert.equal(undone.game.result, null);
    assert.equal(undone.room.recordCount, 0);
    assert.equal(undone.room.canUndo, false);
    assert.match(undone.game.log.at(-1).message, /恢复终局前状态/);
    assert.ok(undone.game.log.at(-1).id > after.game.log.at(-1).id);
    assert.deepEqual(JSON.parse((await guest.accept('game:export', { format: 'json' })).content).matches, []);
});

test('重启后恢复原房间、房主凭据、自选卡包和机器人难度', async (t) => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'szs-room-test-'));
    t.after(async () => {
        for (const entry of await fs.readdir(dataDir)) await fs.unlink(path.join(dataDir, entry));
        await fs.rmdir(dataDir);
    });
    const first = await openTable(t, { dataDir });
    const host = await first.connect();
    await host.accept('room:create', { name: '恢复测试' });
    await host.accept('room:configure', { mode: 'duel', packs: ['core', 'storm'] });
    await host.accept('room:addBot', { difficulty: 'easy' });
    const old = await host.waitFor((s) => s.room?.players.some((p) => p.isBot));
    await first.close();

    const second = await openTable(t, { dataDir });
    const restored = await second.connect(host.session.token);
    const { room } = await restored.waitFor((s) => s.room?.code === old.room.code);
    assert.equal(restored.session.playerId, host.session.playerId);
    assert.equal(room.hostId, restored.session.playerId);
    assert.equal(room.stage, 'lobby');
    assert.deepEqual(room.settings.packs, old.room.settings.packs);
    assert.equal(room.players.find((p) => p.isBot).difficulty, 'easy');
    assert.equal(room.players.length, 2);
    await restored.accept('room:start');
    await restored.waitFor((s) => s.room?.stage === 'select');
    await restored.accept('room:cancelStart');
    await restored.waitFor((s) => s.room?.stage === 'lobby');
    await second.close();
});

test('斗地主房间叫分私有候选、拒绝越位和重复叫分，三分后锁定地主', async (t) => {
    const table = await openTable(t);
    const clients = await Promise.all([table.connect(), table.connect(), table.connect()]);
    const [host] = clients;
    await host.accept('room:create', { name: '房主' });
    const { room } = await host.waitFor(s => s.room?.stage === 'lobby');
    await host.accept('room:configure', { mode: 'landlord' });
    await clients[1].accept('room:join', { name: '二号', code: room.code });
    await clients[2].accept('room:join', { name: '三号', code: room.code });
    await host.accept('room:start');
    const bidding = await Promise.all(clients.map(client => client.waitFor(s => s.room?.stage === 'bid')));
    assert.equal(new Set(bidding.flatMap(view => view.room.choices)).size, 9);
    const first = clients.find(client => client.session.playerId === bidding[0].room.auction.actorId);
    const wrong = clients.find(client => client !== first);
    assert.equal((await wrong.request('room:bid', { points: 3 })).ok, false);
    await first.accept('room:bid', { points: 1 });
    const updated = await host.waitFor(s => s.room?.auction?.points === 1);
    const next = clients.find(client => client.session.playerId === updated.room.auction.actorId);
    assert.equal((await next.request('room:bid', { points: 1 })).ok, false);
    await next.accept('room:bid', { points: 3 });
    for (const client of clients) {
        const view = await client.waitFor(s => s.room?.stage === 'select');
        await client.accept('room:select', { characterId: view.room.choices[0] });
    }
    const started = await host.waitFor(s => s.room?.stage === 'playing');
    assert.equal(started.game.mode, 'landlord');
    assert.equal(started.game.landlordBid, 3);
    assert.equal(started.game.players.find(player => player.role === 'landlord').id, next.session.playerId);
});

test('双命房间按五选二锁定出场顺序，发给客户端的身份和接替角色按席位隔离', async (t) => {
    const table = await openTable(t, { botDelayMs: 5000 });
    const [host, guest] = await Promise.all([table.connect(), table.connect()]);
    await host.accept('room:create', { name: '房主' });
    const { room } = await host.waitFor(s => s.room?.stage === 'lobby');
    await host.accept('room:configure', { mode: 'doubleTeams' });
    await guest.accept('room:join', { name: '来客', code: room.code });
    await host.accept('room:addBot', { difficulty: 'expert' });
    await host.accept('room:addBot', { difficulty: 'expert' });
    await host.accept('room:start');
    const [a, b] = await Promise.all([host, guest].map(client => client.waitFor(s => s.room?.stage === 'select')));
    assert.equal(a.room.choices.length, 5);
    assert.equal(b.room.choices.length, 5);
    assert.equal(new Set([...a.room.choices, ...b.room.choices]).size, 10);
    assert.ok(['captain', 'deputy'].includes(a.room.privateDuty.role));
    assert.ok(a.room.players.filter(p => p.id !== host.session.playerId).every(p => !p.characterId && !p.role));
    await host.request('room:select', { lineup: [a.room.choices[0], b.room.choices[0]] }).then(reply => assert.equal(reply.ok, false));
    await host.request('room:select', { lineup: [a.room.choices[0], a.room.choices[0]] }).then(reply => assert.equal(reply.ok, false));
    const order = [a.room.choices[2], a.room.choices[1]];
    await host.accept('room:select', { lineup: order });
    assert.deepEqual((await host.waitFor(s => s.room?.lineup?.length === 2)).room.lineup, order);
    await guest.accept('room:select', { lineup: [b.room.choices[4], b.room.choices[2]] });
    const [playA, playB] = await Promise.all([host, guest].map(client => client.waitFor(s => s.room?.stage === 'playing')));
    const entry = playA.game.players.find(p => p.id === host.session.playerId);
    assert.equal(entry.characterId, order[0]);
    assert.deepEqual(entry.lineup, order);
    assert.equal(entry.role, a.room.privateDuty.role);
    assert.equal(entry.team, a.room.privateDuty.team);
    assert.equal(playA.room.privateDuty, undefined);
    for (const player of playB.game.players.filter(p => p.id !== guest.session.playerId)) {
        assert.equal(player.life, 1);
        assert.equal(player.role, null);
        assert.equal(player.team, null);
        assert.equal(player.lineup, undefined);
    }
});


test('身份选将只公开自己的角色身份，并将它带入对局', async t => {
    const table = await openTable(t);
    const host = await table.connect(), guest = await table.connect(), third = await table.connect();
    const { code } = await host.accept('room:create', { name: '开桌' });
    await guest.accept('room:join', { name: '二席', code });
    await third.accept('room:join', { name: '三席', code });
    await host.accept('room:start');
    const seats = [host, guest, third];
    const choices = await Promise.all(seats.map(seat => seat.waitFor(s => s.room?.stage === 'select')));
    assert.deepEqual(choices.map(s => s.room.privateDuty.role).sort(), ['lord', 'rebel', 'renegade']);
    for (const [index, seat] of seats.entries()) {
        assert.ok(choices[index].room.players.every(player => player.role === undefined));
        await seat.accept('room:select', { characterId: choices[index].room.choices[0] });
    }
    for (const [index, seat] of seats.entries()) {
        const { game } = await seat.waitFor(s => s.room?.stage === 'playing');
        assert.equal(game.players.find(player => player.id === seat.session.playerId).role, choices[index].room.privateDuty.role);
    }
});

test('Agent 席位凭证按房间授权，可选将、对局和聊天，可撤销并由陪练接席', async t => {
    const table = await openTable(t);
    const host = await table.connect(), stranger = await table.connect();
    await host.accept('room:create', { name: '房主' });
    await host.accept('room:configure', { mode: 'duel' });
    const credential = await host.accept('room:addAgent', { name: '外部 Agent', chatMode: 'proactive' });
    const agent = await table.connect({ room: credential.room, agentToken: credential.agentToken });
    assert.equal(agent.session.playerId, credential.playerId);
    assert.equal(agent.session.token, undefined);
    assert.equal((await stranger.request('room:chat', { text: '跨房间' })).ok, false);
    assert.equal((await agent.request('room:configure', { manual: false })).ok, false);
    assert.equal((await agent.request('game:export', { format: 'json' })).ok, false);
    await host.accept('room:start');
    const [hostView, agentView] = await Promise.all([host, agent].map(seat => seat.waitFor(s => s.room?.stage === 'select')));
    assert.doesNotMatch(JSON.stringify(hostView), new RegExp(credential.agentToken));
    assert.equal(agentView.room.privateDuty.role, 'fighter');
    await host.accept('room:select', { characterId: hostView.room.choices[0] });
    await agent.accept('room:select', { characterId: agentView.room.choices[0] });
    let view = await agent.waitFor(s => s.room?.stage === 'playing');
    for (let i = 0; !view.game.legalActions.length && i < 25; i++) {
        const hostState = await host.waitFor(s => s.game?.legalActions.length > 0);
        await host.accept('game:act', { action: hostState.game.legalActions.find(action => ['pass','end','discard'].includes(action.type)) ||
            hostState.game.legalActions[0], revision: hostState.room.revision });
        view = await agent.waitFor(s => s.room.revision > view.room.revision);
    }
    assert.ok(view.game.legalActions.length);
    const received = once(host.socket, 'chat:message', { signal: AbortSignal.timeout(5000) });
    await agent.accept('room:chat', { text: '<b>Agent 你好</b>' });
    assert.equal((await received)[0].message.text, '<b>Agent 你好</b>');
    assert.equal((await agent.request('game:act', { action: { type: 'force', operation: 'skip' }, revision: view.room.revision })).ok, false);
    assert.equal((await agent.request('game:act', { action: view.game.legalActions[0] })).ok, false);
    await agent.accept('game:act', { action: view.game.legalActions[0], revision: view.room.revision });
    const disconnected = once(agent.socket, 'disconnect', { signal: AbortSignal.timeout(5000) });
    await host.accept('room:revokeAgent', { playerId: credential.playerId });
    await disconnected;
    const replaced = await host.waitFor(s => s.room.players.some(p => p.id === credential.playerId && p.isBot));
    assert.equal(replaced.room.chat.at(-1).text, '<b>Agent 你好</b>');
    const rejected = io(table.origin, { auth: { room: credential.room, agentToken: credential.agentToken }, autoConnect: false, reconnection: false });
    const notice = once(rejected, 'connect_error', { signal: AbortSignal.timeout(5000) });
    rejected.connect();
    try { assert.match((await notice)[0].message, /无效|撤销/); } finally { rejected.disconnect(); }
});

test('来宾可用共享裁定并撤销，也可添加和管理自己创建的大师 Agent', async t => {
    const table = await openTable(t, { botDelayMs: 60 });
    const host = await table.connect(), guest = await table.connect();
    const { code } = await host.accept('room:create', { name: '房主' });
    await guest.accept('room:join', { name: '来宾裁定员', code });
    await host.accept('room:configure', { mode: 'free' });
    const first = await guest.accept('room:addAgent', { kind: 'master' });
    const other = await host.accept('room:addAgent', { kind: 'master' });
    assert.equal(first.agentToken, undefined);
    const lobby = await guest.waitFor(state => state.room.players.length === 4);
    assert.ok(lobby.room.players.find(player => player.id === first.playerId).connected);
    assert.equal(lobby.room.players.find(player => player.id === first.playerId).canManageAgent, true);
    assert.equal((await guest.request('room:revokeAgent', { playerId: other.playerId })).ok, false);
    await guest.accept('room:revokeAgent', { playerId: first.playerId });
    await host.waitFor(state => state.room.players.length === 3);
    await host.accept('room:start');
    for (const seat of [host, guest]) {
        const { room } = await seat.waitFor(state => state.room.stage === 'select');
        await seat.accept('room:select', { characterId: room.choices[0] });
    }
    const before = await guest.waitFor(state => state.room.stage === 'playing');
    assert.equal(before.room.canReferee, true);
    assert.ok(before.game.players.find(player => player.id === other.playerId).characterId);
    await guest.accept('game:act', { revision: before.room.revision, action: { type: 'force', operation: 'log', reason: '来宾共同裁定' } });
    const after = await guest.waitFor(state => state.room.revision > before.room.revision);
    assert.equal(after.game.log.at(-1).actorId, guest.session.playerId);
    assert.match(after.game.log.at(-1).message, /来宾共同裁定/);
    await guest.accept('game:act', { revision: after.room.revision, action: { type: 'force', operation: 'undo' } });
    const undone = await guest.waitFor(state => state.room.revision > after.room.revision);
    assert.equal(undone.room.canUndo, false);
    assert.match(undone.game.log.at(-1).message, /来宾裁定员撤销/);
});

test('浏览器添加 OpenAI 席位后自动选将，并凭视角与合法候选实战；拒绝后的大师托管可更新 Key', async t => {
    const requests = [];
    const key = 'sk-test-model-key-123456789';
    const replacement = 'sk-test-replacement-key-987654';
    const engine = require('../game');
    const ordinary = new Set(['hero_001', 'hero_002', 'hero_005', 'hero_007', 'hero_011', 'hero_013']);
    const catalog = engine.getCatalog();
    const table = await openTable(t, { engine: {
        ...engine, getCatalog: () => ({ ...catalog, characters: catalog.characters.filter(hero => ordinary.has(hero.id)) }),
        createGame: options => engine.createGame({ ...options, seed: 1 }),
    }, agentFetch: async (url, request) => {
        const body = JSON.parse(request.body), input = JSON.parse(body.input);
        requests.push({ url, key: request.headers.authorization, body, input });
        if (input.stage === 'playing' && request.headers.authorization === 'Bearer ' + key) return new Response(null, { status: 401 });
        return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({ choice: 1 }) }] }] });
    } });
    const host = await table.connect();
    await host.accept('room:create', { name: '对局主持' });
    await host.accept('room:configure', { mode: 'duel', packs: ['core'] });
    const invalid = await host.request('room:addAgent', { kind: 'openai', apiKey: 'short' });
    assert.equal(invalid.ok, false);
    const seat = await host.accept('room:addAgent', { kind: 'openai', apiKey: key });
    assert.equal(seat.agentToken, undefined);
    assert.doesNotMatch(JSON.stringify(host.state()), new RegExp(key));
    await host.accept('room:start');
    const selected = await host.waitFor(s => s.room?.stage === 'select' && s.room.players.find(p => p.id === seat.playerId).ready);
    assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
    assert.match(requests[0].body.instructions, /双命对抗|合法/);
    assert.equal(requests[0].body.store, false);
    assert.ok(requests[0].input.heroes.every(hero => hero.skills.length));
    const picked = requests[0].input.choices[1].characterId;
    await host.accept('room:select', { characterId: selected.room.choices[0] });
    const playing = await host.waitFor(s => s.room?.stage === 'playing');
    assert.equal(playing.game.players.find(p => p.id === seat.playerId).characterId, picked);
    const driveHost = async () => {
        const view = host.state();
        const actions = view.game?.legalActions || [];
        if (!actions.length) return;
        const action = actions.find(item => ['end', 'pass', 'discard'].includes(item.type)) || actions[0];
        await host.request('game:act', { action, revision: view.room.revision });
    };
    for (let i = 0; i < 30 && !requests.find(item => item.input.stage === 'playing'); i++) {
        await driveHost();
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    const modelTurn = requests.find(item => item.input.stage === 'playing');
    assert.ok(modelTurn);
    assert.ok(modelTurn.input.players.find(p => p.id === seat.playerId).hand);
    assert.ok(modelTurn.input.players.every(p => p.id === seat.playerId || !Object.hasOwn(p, 'hand')));
    assert.ok(modelTurn.input.choices.length > 1);
    await host.waitFor(s => s.room.players.find(p => p.id === seat.playerId).agentStatus === 'fallback');
    await host.accept('room:updateAgentKey', { playerId: seat.playerId, apiKey: replacement });
    await host.waitFor(s => s.room.players.find(p => p.id === seat.playerId).agentStatus === 'ready');
    assert.doesNotMatch(JSON.stringify(host.state()), new RegExp(key + '|' + replacement));
});

test('Jev 可用 HTTPS 兼容的 JSON 接口完成认证、读取规则、选将和提交；失效凭证无法重连', async t => {
    const table = await openTable(t);
    const host = await table.connect();
    await host.accept('room:create', { name: '桌长' });
    await host.accept('room:configure', { mode: 'duel' });
    const seat = await host.accept('room:addAgent', { kind: 'jev', chatMode: 'proactive' });
    const base = table.origin + '/api/agent/' + seat.room;
    const headers = { authorization: 'Bearer ' + seat.agentToken, 'content-type': 'application/json' };
    const get = () => fetch(base + '/state', { headers }).then(response => response.json());
    const post = (event, payload) => fetch(base + '/action', { headers, method: 'POST', body: JSON.stringify({ event, payload }) })
        .then(response => response.json());
    assert.match((await (await fetch(table.origin + '/api/agent/rules')).json()).rules, /三中杀/);
    assert.equal((await fetch(base + '/state')).status, 401);
    assert.equal((await get()).playerId, seat.playerId);
    await host.waitFor(s => s.room.canStart);
    await host.accept('room:start');
    const waiting = await get();
    assert.equal(waiting.room.privateDuty.role, 'fighter');
    assert.ok(waiting.room.choices.length > 0);
    assert.equal((await post('room:select', { characterId: waiting.room.choices[0] })).ok, true);
    const human = await host.waitFor(s => s.room.stage === 'select');
    await host.accept('room:select', { characterId: human.room.choices[0] });
    let view = await get();
    assert.equal(view.room.stage, 'playing');
    for (let i = 0; !view.game.legalActions.length && i < 20; i++) {
        const snapshot = host.state();
        const action = snapshot.game.legalActions.find(a => ['end', 'pass', 'discard'].includes(a.type)) || snapshot.game.legalActions[0];
        assert.ok(action);
        await host.accept('game:act', { revision: snapshot.room.revision, action });
        view = await get();
    }
    assert.ok(view.game.legalActions.length);
    assert.ok(view.game.players.every(p => p.id === seat.playerId || !Object.hasOwn(p, 'hand')));
    assert.equal((await post('game:act', { action: { type: 'force', operation: 'undo' }, revision: view.room.revision })).ok, false);
    assert.equal((await post('game:act', { action: view.game.legalActions[0], revision: view.room.revision })).ok, true);
    assert.equal((await post('room:chat', { text: 'Jev 已连接' })).ok, true);
    await host.accept('room:revokeAgent', { playerId: seat.playerId });
    assert.equal((await fetch(base + '/state', { headers })).status, 401);
});

test('Jev 一次性领取、按编号选将、四档聊天权限和点名回复可从真实 HTTP 使用', async t => {
    const table = await openTable(t);
    const host = await table.connect();
    const guest = await table.connect();
    const { code } = await host.accept('room:create', { name: '房主' });
    await host.accept('room:configure', { mode: 'free' });
    await guest.accept('room:join', { name: '来宾', code });
    const first = await host.accept('room:addAgent', { kind: 'jev' });
    const ticket = await host.accept('room:jevInvite', { playerId: first.playerId });
    assert.notEqual(first.invite, ticket.invite);
    const claim = invite => fetch(table.origin + '/api/agent/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite }),
    });
    assert.equal((await claim(first.invite)).status, 400);
    const result = await (await claim(ticket.invite)).json();
    assert.equal(result.ok, true);
    assert.equal(result.playerId, first.playerId);
    assert.match(result.rules, /三中杀/);
    assert.doesNotMatch(JSON.stringify(host.state()), new RegExp(first.invite + '|' + result.connection.agentToken));
    assert.equal((await claim(ticket.invite)).status, 400);
    assert.equal((await guest.request('room:jevInvite', { playerId: first.playerId })).ok, false);
    await host.waitFor(s => s.room.canStart);
    const url = table.origin + result.connection.state;
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + result.connection.agentToken };
    const get = () => fetch(url, { headers }).then(response => response.json());
    const send = async payload => {
        const response = await fetch(table.origin + result.connection.action, { headers, method: 'POST', body: JSON.stringify(payload) });
        return { status: response.status, ...(await response.json()) };
    };

    const human = await host.accept('room:chat', { text: '我们这局怎么赢？', agentTargetId: first.playerId });
    let view = await get();
    assert.deepEqual(view.room.agentChat, { mode: 'reply', unanswered: [human.id] });
    assert.ok(view.room.chat.some(entry => entry.id === human.id && entry.agentTargetName === 'Jev'));
    assert.equal((await send({ text: '我要先开话题' })).ok, false);
    const heard = once(host.socket, 'chat:message', { signal: AbortSignal.timeout(3000) });
    assert.equal((await send({ text: '活到最后。', replyTo: human.id })).ok, true);
    const [{ message }] = await heard;
    assert.equal(message.isAgent, true);
    assert.equal(message.replyTo, human.id);
    assert.equal((await send({ text: '重复答复', replyTo: human.id })).ok, false);

    const revision = host.state().room.revision;
    assert.equal((await guest.request('room:agentChat', { playerId: first.playerId, mode: 'off' })).ok, false);
    await host.accept('room:agentChat', { playerId: first.playerId, mode: 'read' });
    assert.equal((await get()).room.agentChat.mode, 'read');
    assert.equal((await send({ text: '只读席位发言' })).ok, false);
    await host.accept('room:agentChat', { playerId: first.playerId, mode: 'off' });
    assert.deepEqual((await get()).room.chat, []);
    const socketSeat = await table.connect({ room: code, agentToken: result.connection.agentToken });
    await socketSeat.waitFor(s => s.room.agentChat.mode === 'off');
    const events = [];
    socketSeat.socket.on('chat:message', entry => events.push(entry));
    await host.accept('room:chat', { text: '关闭后的消息' });
    assert.deepEqual((await get()).room.chat, []);
    assert.deepEqual(events, []);
    await host.accept('room:agentChat', { playerId: first.playerId, mode: 'proactive' });
    assert.equal((await send({ text: '大家希望先打哪种模式？' })).ok, true);
    assert.equal(host.state().room.revision, revision);

    await host.accept('room:start');
    view = await get();
    assert.ok(view.guide.heroes.length > 0);
    assert.equal(view.next.event, 'room:select');
    assert.equal((await send({ choice: 1, revision: view.next.revision - 1 })).status, 409);
    assert.equal((await send({ choice: 10000, revision: view.next.revision })).ok, false);
    assert.equal((await send({ choice: 1, revision: view.next.revision })).ok, true);
    const selected = await host.waitFor(state => state.room.players.find(player => player.id === first.playerId).ready);
    assert.equal(selected.room.stage, 'select');
});

test('托管 OpenAI 被点名后才调用聊天模型，回复不会消费对局版本', async t => {
    const calls = [];
    const table = await openTable(t, { agentChatDelayMs: 1, agentFetch: async (url, request) => {
        const body = JSON.parse(request.body);
        calls.push(body);
        return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({ message: '本局的胜利目标取决于身份。' }) }] }] });
    } });
    const host = await table.connect();
    await host.accept('room:create', { name: '房主' });
    const seat = await host.accept('room:addAgent', { kind: 'openai', apiKey: 'sk-test-chat-model-00000001' });
    const revision = host.state().room.revision;
    await host.accept('room:chat', { text: '不点名的闲聊。' });
    assert.equal(calls.length, 0);
    const answered = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Agent 未回复')), 4000);
        function onChat(event) {
            if (event.message.playerId !== seat.playerId || !event.message.replyTo) return;
            clearTimeout(timer);
            host.socket.off('chat:message', onChat);
            resolve(event.message);
        }
        host.socket.on('chat:message', onChat);
    });
    const mention = await host.accept('room:chat', { text: '@OpenAI Agent 怎么赢？' });
    assert.equal(mention.agentTargetId, seat.playerId);
    const respond = await answered;
    assert.equal(respond.replyTo, mention.id);
    assert.equal(respond.playerId, seat.playerId);
    assert.equal(respond.text, '本局的胜利目标取决于身份。');
    assert.equal(calls[0].text.format.name, 'sanzhong_message');
    const payload = JSON.parse(calls[0].input);
    assert.equal(payload.mention.id, mention.id);
    assert.ok(!payload.game && !payload.hand);
    assert.equal(host.state().room.revision, revision);
});

test('本机大师在允许主动发言时发起话题，并可在关闭后继续正常选将', async t => {
    const engine = require('../game');
    const table = await openTable(t, { agentChatDelayMs: 1, engine: { ...engine, createGame: options => {
        const state = engine.createGame(options);
        state.result = { side: 'fighter', winnerIds: [state.players[0].id], reason: '测试用终局' };
        return state;
    } } });
    const host = await table.connect();
    await host.accept('room:create', { name: '房主' });
    await host.accept('room:configure', { mode: 'duel' });
    const seat = await host.accept('room:addAgent', { kind: 'master', chatMode: 'proactive' });
    await host.accept('room:start');
    const selection = await host.waitFor(s => s.room.stage === 'select');
    const proactive = once(host.socket, 'chat:message', { signal: AbortSignal.timeout(4000) });
    await host.accept('room:select', { characterId: selection.room.choices[0] });
    const [{ message }] = await proactive;
    assert.equal(message.playerId, seat.playerId);
    assert.equal(message.replyTo, undefined);
    assert.match(message.text, /复盘/);
    await host.accept('room:agentChat', { playerId: seat.playerId, mode: 'off' });
    await host.waitFor(s => s.room.stage === 'finished' && s.room.players.find(player => player.id === seat.playerId).agentChatMode === 'off');
    await host.accept('room:reset');
    await host.accept('room:start');
    await host.waitFor(s => s.room.stage === 'select' && s.room.players.find(player => player.id === seat.playerId).ready);
});

test('Jev 的本地 MCP 工具可领取邀请并在不向模型回传 token 的情况下读写牌桌', async t => {
    const { spawn } = require('node:child_process');
    const { createInterface } = require('node:readline');
    const table = await openTable(t);
    const host = await table.connect();
    await host.accept('room:create', { name: '房主' });
    const { invite, playerId } = await host.accept('room:addAgent', { kind: 'jev', chatMode: 'proactive' });
    const child = spawn(process.execPath, [path.join(__dirname, '../scripts/jev-mcp.js'), table.origin], { windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    t.after(() => { lines.close(); child.kill(); });
    let sequence = 0;
    async function rpc(method, params) {
        const response = once(lines, 'line', { signal: AbortSignal.timeout(4000) });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }) + '\n');
        const result = JSON.parse((await response)[0]);
        assert.equal(result.id, sequence);
        return result.result;
    }
    const initialized = await rpc('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(initialized.protocolVersion, '2025-03-26');
    const { tools } = await rpc('tools/list');
    assert.ok(tools.some(tool => tool.name === 'sanzhong_chat'));
    const wrapped = await rpc('tools/call', { name: 'sanzhong_join', arguments: { invite } });
    const snapshot = JSON.parse(wrapped.content[0].text);
    assert.equal(snapshot.playerId, playerId);
    assert.ok(!snapshot.connection);
    const sent = await rpc('tools/call', { name: 'sanzhong_chat', arguments: { text: 'MCP 入座成功' } });
    assert.equal(JSON.parse(sent.content[0].text).message.text, 'MCP 入座成功');
    const paused = await rpc('tools/call', { name: 'sanzhong_pause' });
    assert.equal(JSON.parse(paused.content[0].text).ok, true);
    assert.equal((await rpc('tools/call', { name: 'sanzhong_state' })).isError, true);
});

test('内建 Jev 一次入座，无凭证或外部进程，默认可在房间回复并自动选将', async t => {
    const table = await openTable(t, { agentChatDelayMs: 1 });
    const host = await table.connect();
    await host.accept('room:create', { name: '玩家' });
    await host.accept('room:configure', { mode: 'duel' });
    const jev = await host.accept('room:addAgent', { kind: 'jev-local' });
    assert.equal(jev.agentToken, undefined);
    assert.equal(jev.invite, undefined);
    const lobby = await host.waitFor(view => view.room.canStart);
    const seat = lobby.room.players.find(player => player.id === jev.playerId);
    assert.deepEqual([seat.name, seat.agentKind, seat.connected, seat.agentChatMode], ['Jev', 'jev-local', true, 'reply']);
    const reply = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('内建 Jev 未回复')), 4000);
        const listener = ({ message }) => {
            if (message.playerId !== jev.playerId) return;
            clearTimeout(timer);
            host.socket.off('chat:message', listener);
            resolve(message);
        };
        host.socket.on('chat:message', listener);
    });
    const question = await host.accept('room:chat', { text: '这个模式怎么赢？', agentTargetId: jev.playerId });
    const response = await reply;
    assert.equal(response.replyTo, question.id);
    assert.match(response.text, /一对一/);
    await host.accept('room:start');
    await host.waitFor(view => view.room.stage === 'select' && view.room.players.find(p => p.id === jev.playerId).ready);
});

test('OpenAI Agent 创建时可以启用主动聊天，并通过模型发起复盘话题', async t => {
    const engine = require('../game');
    const requests = [];
    const table = await openTable(t, {
        agentChatDelayMs: 1,
        agentFetch: async (url, request) => {
            const body = JSON.parse(request.body);
            requests.push(body);
            const payload = body.text.format.name === 'sanzhong_message'
                ? { message: '要不要一起复盘这局选将？' } : { choice: 0 };
            return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify(payload) }] }] });
        },
        engine: { ...engine, createGame: options => {
            const state = engine.createGame(options);
            state.result = { side: 'fighter', winnerIds: [state.players[0].id], reason: '测试用终局' };
            return state;
        } },
    });
    const host = await table.connect();
    await host.accept('room:create', { name: '玩家' });
    await host.accept('room:configure', { mode: 'duel' });
    const agent = await host.accept('room:addAgent', { kind: 'openai', apiKey: 'sk-test-proactive-chatting-1234', chatMode: 'proactive' });
    assert.equal(host.state().room.players.find(seat => seat.id === agent.playerId).agentChatMode, 'proactive');
    await host.accept('room:start');
    const { room } = await host.waitFor(view => view.room.stage === 'select');
    const heard = once(host.socket, 'chat:message', { signal: AbortSignal.timeout(4000) });
    await host.accept('room:select', { characterId: room.choices[0] });
    const [{ message }] = await heard;
    assert.equal(message.playerId, agent.playerId);
    assert.equal(message.replyTo, undefined);
    assert.equal(message.text, '要不要一起复盘这局选将？');
    const chatRequest = requests.find(body => body.text.format.name === 'sanzhong_message');
    assert.match(JSON.parse(chatRequest.input).topic, /^finished:/);
    await host.accept('room:agentChat', { playerId: agent.playerId, mode: 'off' });
    assert.equal((await host.request('room:chat', { text: '测试被关闭的席位', agentTargetId: agent.playerId })).ok, false);
});
