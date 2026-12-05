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
            auth: token ? { token } : {},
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
    const home = await fetch(table.origin);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /html/);

    const host = await table.connect();
    const guest = await table.connect();
    await host.accept('room:create', { name: '桌长' });
    const { room } = await host.waitFor((s) => s.room?.stage === 'lobby');
    await host.accept('room:configure', { mode: 'duel', offerCount: 3, manual: true });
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
    await originalHost.accept('room:configure', { mode: 'duel', packs: ['core'], offerCount: 3, manual: true });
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
