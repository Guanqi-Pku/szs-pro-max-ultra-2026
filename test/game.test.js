'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const csv = require('csv-parser');
const {
    createGame, applyAction, getPlayerView, getLegalActions, chooseBotAction, getCatalog,
} = require('../game');

const ordinaryHeroes = ['hero_001', 'hero_010', 'hero_011', 'hero_007', 'hero_053'];

function makeGame(mode = 'duel', characters = ordinaryHeroes.slice(0, 2), options = {}) {
    const players = characters.map((characterId, index) => ({
        id: 'seat-' + index, name: '座位' + (index + 1), characterId,
        isBot: true, difficulty: ['easy', 'normal', 'hard'][index % 3],
    }));
    return createGame({ players, mode, packs: ['core'], seed: 48, ...options });
}

function putCardInHand(state, player, kind) {
    const held = player.hand.find((card) => card.kind === kind);
    if (held) return held;
    const sources = [state.deck, ...state.players.filter((p) => p.id !== player.id).map((p) => p.hand)];
    for (const cards of sources) {
        const index = cards.findIndex((card) => card.kind === kind);
        if (index === -1) continue;
        const [card] = cards.splice(index, 1);
        player.hand.push(card);
        return card;
    }
    assert.fail('当前牌包中找不到 ' + kind);
}

function passPrompts(state) {
    for (let i = 0; state.pending && !state.result; i++) {
        assert.ok(i < 100, '响应窗口必须在有限步骤内结束');
        const responder = state.players.find((p) => getLegalActions(state, p.id).some((a) => a.type === 'pass'));
        assert.ok(responder, '待响应时应有玩家可以放弃');
        applyAction(state, responder.id, { type: 'pass' });
    }
}

function finishWithBots(state, maxActions) {
    while (!state.result) {
        assert.ok(maxActions-- > 0, '对局应能走到获胜条件');
        const actor = state.players.find((p) => getLegalActions(state, p.id).length);
        assert.ok(actor, '每个未结束的状态至少有一人可以操作');
        const action = chooseBotAction(state, actor.id);
        assert.ok(action, '电脑应对可操作状态作出决策');
        applyAction(state, actor.id, action);
    }
}

test('全部 77 人保留原有姓名、势力、两项体力和完整技能说明，并可实际入局', async () => {
    const catalog = getCatalog();
    const indexed = new Map(catalog.characters.map((character) => [character.id, character]));
    assert.equal(indexed.size, 77);
    const file = path.join(__dirname, '..', 'data', 'characters.csv');
    const rows = fs.createReadStream(file).pipe(csv({ mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '') }));
    let checked = 0;
    for await (const row of rows) {
        if (!Object.keys(row).length) continue;
        const character = indexed.get(row.id);
        assert.deepEqual(
            [character.name, character.nation, character.maxHp, character.initialHp, character.description],
            [row.name, row.nation, Number(row.max_hp), Number(row.init_hp), row.skills.trim()],
            row.id,
        );
        assert.ok(character.skills.length > 0, row.name);
        assert.ok(character.skills.every((skill) => skill.id && skill.name && skill.description && skill.kind), row.name);
        const partner = row.id === 'hero_001' ? 'hero_010' : 'hero_001';
        const state = makeGame('duel', [row.id, partner]);
        assert.ok(state.players.some((p) => p.characterId === row.id), row.name);
        checked++;
    }
    assert.equal(checked, indexed.size);
});

test('同种子重现配牌，初始体力和体力上限分别取自各自角色', () => {
    const heroes = ['hero_060', 'hero_069'];
    const first = makeGame('duel', heroes);
    const replay = makeGame('duel', heroes);
    const face = (c) => [c.kind, c.suit, c.rank];
    assert.deepEqual(first.deck.map(face), replay.deck.map(face));
    assert.deepEqual(first.players.map((p) => p.hand.map(face)), replay.players.map((p) => p.hand.map(face)));
    assert.deepEqual(first.players.map((p) => [p.hp, p.maxHp]), [[1, 8], [3, 5]]);
});

test('牌包开关决定实际发牌池，所有实体牌的编号唯一', () => {
    const packs = getCatalog().packs.map((entry) => entry.id);
    for (const selected of [['core'], ...packs.filter((id) => id !== 'core').map((id) => ['core', id]), packs]) {
        const state = makeGame('duel', ordinaryHeroes.slice(0, 2), { packs: selected });
        const cards = [...state.deck, ...state.discard, ...state.players.flatMap((p) => p.hand)];
        assert.deepEqual(new Set(cards.map((card) => card.packId)), new Set(selected));
        assert.equal(new Set(cards.map((card) => card.id)).size, cards.length);
    }
});

test('玩家只看到自己的手牌、自己的身份及公开的领袖', () => {
    const state = makeGame('identity', ordinaryHeroes);
    const lord = state.players.find((p) => p.role === 'lord');
    assert.ok(lord);
    for (const seat of state.players) {
        const view = getPlayerView(state, seat.id);
        const own = view.players.find((p) => p.id === seat.id);
        assert.equal(own.role, seat.role);
        assert.deepEqual(own.hand.map((c) => c.id), seat.hand.map((c) => c.id));
        assert.equal(view.players.find((p) => p.id === lord.id).role, 'lord');
        for (const other of state.players.filter((p) => p.id !== seat.id)) {
            const exposed = view.players.find((p) => p.id === other.id);
            assert.equal(exposed.hand, undefined);
            if (other.id !== lord.id) assert.notEqual(exposed.role, other.role);
        }
        assert.equal(view.deck, undefined);
    }
});

test('裁判补摸会重洗弃牌堆，维持实体牌总数与编号', () => {
    const state = makeGame();
    passPrompts(state);
    const hostId = state.players[0].id;
    const targetId = state.players[1].id;
    state.discard.push(...state.deck.splice(0));
    const cards = () => [...state.deck, ...state.discard, ...state.players.flatMap((p) => p.hand)];
    const before = new Set(cards().map((card) => card.id));
    const handCount = state.players[1].hand.length;
    applyAction(state, hostId, { type: 'force', operation: 'draw', targetId, amount: 2 }, { hostId });
    assert.equal(state.players[1].hand.length, handCount + 2);
    assert.equal(state.discard.length, 0);
    assert.deepEqual(new Set(cards().map((card) => card.id)), before);
    assert.equal(before.size, cards().length);
});

test('攻击等待目标回应，闪避结算与再次用牌的回合限制由服务判定', () => {
    const state = makeGame();
    passPrompts(state);
    const actor = state.players.find((p) => p.id === state.turn.playerId);
    const defender = state.players.find((p) => p.id !== actor.id);
    const attack = putCardInHand(state, actor, 'attack');
    const dodge = putCardInHand(state, defender, 'dodge');
    const hp = defender.hp;
    applyAction(state, actor.id, { type: 'play', cardId: attack.id, targetIds: [defender.id] });
    assert.ok(state.pending);
    const response = getLegalActions(state, defender.id).find((a) => a.type === 'respond' && a.cardId === dodge.id);
    assert.ok(response, '目标自己的闪避牌应可响应');
    applyAction(state, defender.id, response);
    passPrompts(state);
    assert.equal(state.players.find((p) => p.id === defender.id).hp, hp);
    assert.ok(state.discard.some((c) => c.id === attack.id));
    assert.ok(state.discard.some((c) => c.id === dodge.id));
    const second = putCardInHand(state, state.players.find((p) => p.id === actor.id), 'attack');
    const snapshot = structuredClone(state);
    assert.throws(() => applyAction(state, actor.id, {
        type: 'play', cardId: second.id, targetIds: [defender.id],
    }));
    assert.deepEqual(state, snapshot);
});

test('受伤者先进入濒死，救回后可继续，全部放弃后才结算胜负', () => {
    const state = makeGame();
    passPrompts(state);
    const hostId = state.players[0].id;
    const patient = state.players[1];
    patient.hp = 1;
    const remedy = putCardInHand(state, patient, 'heal');
    const damage = () => applyAction(state, hostId, {
        type: 'force', operation: 'damage', targetId: patient.id, amount: 1,
    }, { hostId });
    damage();
    assert.ok(state.pending);
    assert.ok(!state.result);
    let rescued = false;
    for (let i = 0; i < 8 && state.pending; i++) {
        const savior = state.players.find((p) => getLegalActions(state, p.id).length);
        assert.ok(savior);
        const response = getLegalActions(state, savior.id).find((a) => a.type === 'respond' && a.cardId === remedy.id);
        applyAction(state, savior.id, response || { type: 'pass' });
        if (response) {
            rescued = true;
            break;
        }
    }
    assert.ok(rescued);
    passPrompts(state);
    assert.equal(state.players[1].hp, 1);
    assert.ok(state.players[1].alive);
    damage();
    passPrompts(state);
    assert.equal(state.players[1].alive, false);
    assert.deepEqual(state.result.winnerIds, [hostId]);
});

test('身份局中主公阵亡，由反方或独存的内奸获胜', () => {
    for (const loneRenegade of [false, true]) {
        const state = makeGame('identity', ordinaryHeroes);
        passPrompts(state);
        const lord = state.players.find((p) => p.role === 'lord');
        const renegade = state.players.find((p) => p.role === 'renegade');
        assert.ok(renegade);
        const hostId = renegade.id;
        function removeSeat(id) {
            const target = state.players.find((p) => p.id === id);
            target.hp = 1;
            applyAction(state, hostId, { type: 'force', operation: 'damage', targetId: id, amount: 1 }, { hostId });
            passPrompts(state);
            assert.equal(state.players.find((p) => p.id === id).alive, false);
        }
        if (loneRenegade) {
            for (const p of state.players.filter((p) => p.id !== lord.id && p.id !== renegade.id)) removeSeat(p.id);
        }
        removeSeat(lord.id);
        const expected = loneRenegade ? [renegade.id] : state.players.filter((p) => p.role === 'rebel').map((p) => p.id);
        assert.deepEqual(new Set(state.result.winnerIds), new Set(expected));
    }
});

test('错误回合、不存在的牌和未经授权的手动裁判操作保留原游戏状态', () => {
    const state = makeGame();
    passPrompts(state);
    const actor = state.turn.playerId;
    const other = state.players.find((p) => p.id !== actor).id;
    for (const [id, action] of [
        [other, { type: 'end' }],
        [actor, { type: 'play', cardId: '不存在的卡牌', targetIds: [other] }],
        [other, { type: 'force', operation: 'damage', targetId: actor, amount: 1 }],
    ]) {
        const snapshot = structuredClone(state);
        assert.throws(() => applyAction(state, id, action, { hostId: actor }));
        assert.deepEqual(state, snapshot);
    }
});

for (const [mode, count] of [['duel', 2], ['teams', 4], ['identity', 5], ['free', 4]]) {
    test('三种强度的电脑可完成完整对局：' + mode, () => {
        const state = makeGame(mode, ordinaryHeroes.slice(0, count), {
            packs: ['core', 'equipment', 'storm', 'campus'],
        });
        finishWithBots(state, 15000);
        assert.ok(state.result.winnerIds.length);
        assert.ok(state.result.reason);
        assert.ok(state.result.winnerIds.every((id) => state.players.some((p) => p.id === id)));
        if (mode === 'duel' || mode === 'free') assert.equal(state.result.winnerIds.length, 1);
        if (mode === 'teams') {
            const winners = state.players.filter((p) => state.result.winnerIds.includes(p.id));
            assert.equal(new Set(winners.map((p) => p.team)).size, 1);
        }
    });
}

for (const { title, mode, heroes, seed, difficultyOffset } of [
    { title: '陪练不会反复发动领导在同一回合互换装备', mode: 'free',
        heroes: ['hero_002', 'hero_021', 'hero_040', 'hero_059'], seed: 4294967295, difficultyOffset: 1 },
    { title: '陪练不会用礼贤反复将额外回合让给对手', mode: 'identity',
        heroes: ['hero_065', 'hero_003', 'hero_018', 'hero_033', 'hero_048'], seed: 77, difficultyOffset: 0 },
    { title: '持主标记的内奸可通过禅让效果结束僵持', mode: 'identity',
        heroes: ['hero_031', 'hero_048', 'hero_065', 'hero_005', 'hero_022'], seed: 12345, difficultyOffset: 1 },
]) {
    test(title, () => {
        const players = heroes.map((characterId, index) => ({
            id: 'seat-' + index, name: 'Seat ' + index, characterId, isBot: true,
            difficulty: ['easy', 'normal', 'hard'][(index + difficultyOffset) % 3],
        }));
        const packs = getCatalog().packs.map((pack) => pack.id);
        const state = createGame({ mode, players, packs, seed });
        finishWithBots(state, 1200);
        assert.ok(state.result.winnerIds.length);
    });
}

test('名医陪练接受救治自己并放弃救治对手', () => {
    for (const difficulty of ['easy', 'normal', 'hard']) {
        const state = makeGame('duel', ['hero_048', 'hero_001']);
        passPrompts(state);
        const [doctor, opponent] = state.players;
        doctor.difficulty = difficulty;
        const damage = (targetId) => applyAction(state, doctor.id, {
            type: 'force', operation: 'damage', targetId, amount: 1,
        }, { hostId: doctor.id });

        damage(opponent.id);
        assert.ok(getLegalActions(state, doctor.id).some((action) => action.skillId === 'hero_048:名医'));
        const pass = chooseBotAction(state, doctor.id);
        assert.equal(pass.type, 'pass');
        applyAction(state, doctor.id, pass);
        passPrompts(state);

        damage(doctor.id);
        assert.equal(chooseBotAction(state, doctor.id).skillId, 'hero_048:名医');
    }
});
