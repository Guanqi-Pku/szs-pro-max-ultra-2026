'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createGame, applyAction, getLegalActions } = require('../game');

function duel(hero, seed = 1, opponent = 'hero_001') {
    return createGame({
        mode: 'duel', packs: ['core'], seed,
        players: [
            { id: 'a', name: '发动者', characterId: hero },
            { id: 'b', name: '同桌', characterId: opponent },
        ],
    });
}

function choose(state, id, match) {
    const action = getLegalActions(state, id).find(match);
    assert.ok(action, '缺少合法动作 ' + String(match) + '，等待操作 ' + (state.pending?.prompt || state.turn.phase));
    applyAction(state, id, action);
    return action;
}

function settle(state, policy = () => null) {
    let count = 0;
    while (state.pending && !state.result) {
        assert.ok(++count < 100, '响应队列未结束');
        const pending = state.pending;
        const actions = getLegalActions(state, pending.playerId);
        const action = policy(pending, actions) || actions.find((a) => a.type === 'pass') || actions[0];
        assert.ok(action);
        applyAction(state, pending.playerId, action);
    }
}

function handFixtures(state, slots) {
    for (const player of state.players) state.deck.push(...player.hand.splice(0));
    for (const [i, requested] of slots.entries()) {
        for (const filter of requested) {
            const index = state.deck.findIndex((c) => typeof filter === 'function' ? filter(c) : c.kind === filter);
            assert.notEqual(index, -1, '缺少测试用牌 ' + String(filter));
            state.players[i].hand.push(state.deck.splice(index, 1)[0]);
        }
    }
}

function force(state, operation, targetId, amount, fields = {}) {
    applyAction(state, 'b', { type: 'force', operation, targetId, amount, ...fields }, { hostId: 'b' });
}

function copiesInZones(state, id) {
    const cards = [...state.deck, ...state.discard];
    for (const p of state.players) cards.push(...p.hand, ...p.equipment, ...p.judgment, ...p.sideCards);
    return cards.filter((c) => c.id === id).length;
}

test('宴请按座次邀请、逐张放牌、分配桌牌，放弃雷击后清空桌面', () => {
    const state = duel('hero_069');
    const [host, guest] = state.players;
    const initial = [host.hand.length, guest.hand.length];
    const counts = { join: 0, place: 0, award: 0, strike: 0 };
    choose(state, 'a', (a) => a.skillId === 'hero_069:宴请' && a.cardIds.length === 1);
    settle(state, (pending, actions) => {
        const chosen = actions.filter((a) => a.type === 'skill');
        if (pending.data?.step === 'join') { counts.join++; return chosen[0]; }
        if (pending.data?.step === 'place') { counts.place++; return chosen[0]; }
        if (pending.data?.step === 'award') { counts.award++; return chosen.find((a) => a.targetIds[0] === 'a'); }
        if (pending.data?.step === 'strike') counts.strike++;
    });
    assert.deepEqual(counts, { join: 1, place: 2, award: 2, strike: 1 });
    assert.deepEqual([host.hand.length, guest.hand.length], [initial[0] + 1, initial[1] - 1]);
    assert.equal(host.flags.banquet, undefined);
    assert.ok(!getLegalActions(state, 'a').some((a) => a.skillId === 'hero_069:宴请'));
});

test('求援允许赠牌者选择攻击牌，真实侧置牌使用后各摸一张并增加一点伤害', () => {
    const state = duel('hero_070');
    handFixtures(state, [['dodge'], ['attack', 'heal', 'dodge']]);
    const [receiver, donor] = state.players;
    const donated = donor.hand[0];
    choose(state, 'a', (a) => a.skillId === 'hero_070:求援' && a.targetIds.includes('b'));
    settle(state, (_, actions) => actions.find((a) => a.cardIds?.includes(donated.id)));
    assert.ok(receiver.sideCards.some((c) => c.id === donated.id));
    const [aBefore, bBefore] = [receiver.hand.length, donor.hand.length];
    const beforeHp = donor.hp;
    choose(state, 'a', (a) => a.type === 'play' && a.cardId === donated.id);
    settle(state);
    assert.equal(donor.hp, beforeHp - 2);
    assert.deepEqual([receiver.hand.length, donor.hand.length], [aBefore + 1, bBefore + 1]);
    assert.equal(copiesInZones(state, donated.id), 1);
    assert.ok(state.discard.some((c) => c.id === donated.id));
});

test('升迁在第八个标记提高体力上限，继续积累不会再次增加上限', () => {
    const state = duel('hero_071');
    const principal = state.players[0];
    const cap = principal.maxHp;
    principal.markers.升迁 = 7;
    handFixtures(state, [['attack'], ['dodge']]);
    choose(state, 'a', (a) => a.type === 'play' && a.cardId === principal.hand[0].id);
    settle(state);
    assert.ok(principal.markers.升迁 >= 8);
    assert.equal(principal.maxHp, cap + 2);
    assert.ok(getLegalActions(state, 'a').some((a) => a.skillId === 'hero_071:铁腕治校'));
});

test('贪赃会生成独立牌，弃置后结算代价，落马会按濒死者手牌数添牌至牌堆顶', () => {
    const state = duel('hero_072');
    const [owner, target] = state.players;
    force(state, 'damage', owner.id, 1);
    settle(state, (_, actions) => actions.find((a) => a.skillId === 'hero_072:贪赃' && a.targetIds?.includes('b')));
    const goods = target.hand.find((c) => c.kind === 'contraband');
    assert.ok(goods && goods.suit && goods.rank);
    const before = target.hp;
    force(state, 'discard', target.id, undefined, { cardId: goods.id });
    settle(state, (_, actions) => actions.find((a) => a.value === 'damage'));
    assert.equal(target.hp, before - 1);
    assert.equal(copiesInZones(state, goods.id), 1);
    const count = target.hand.length;
    target.hp = 1;
    force(state, 'damage', target.id, 1);
    assert.equal(state.deck.slice(-count).filter((c) => c.kind === 'contraband').length, count);
});

test('Phys 移除的同一张牌可由 Bio 收回，并在伤害结算后只存在一份', () => {
    const state = duel('hero_073');
    const physicist = state.players[0];
    physicist.markers.Phys = 2;
    const card = physicist.hand[0];
    choose(state, 'a', (a) => a.skillId === 'hero_073:Phys' && a.value === 'extract' && a.cardIds.includes(card.id));
    assert.ok(physicist.sideCards.some((c) => c.id === card.id));
    force(state, 'damage', 'a', 1);
    settle(state, (_, actions) => actions.find((a) => a.skillId === 'hero_073:Bio'));
    assert.ok(physicist.hand.some((c) => c.id === card.id));
    assert.ok(!physicist.sideCards.some((c) => c.id === card.id));
    assert.equal(copiesInZones(state, card.id), 1);
});

test('Phys 按赃物和裁定印牌逐张获得标记，可选指定牌移除并放回牌堆顶', () => {
    const state = duel('hero_073', 1, 'hero_072');
    const [physicist, official] = state.players;
    force(state, 'damage', official.id, 2);
    settle(state, (_, actions) => actions.find((action) => action.skillId === 'hero_072:贪赃'
        && action.targetIds?.includes(official.id)));
    const goods = official.hand.filter((card) => card.kind === 'contraband');
    assert.equal(goods.length, 2);
    assert.equal(new Set(goods.map((card) => card.id)).size, 2);
    assert.equal(physicist.markers.Phys, 2);

    const selected = physicist.hand.at(-1);
    choose(state, physicist.id, (action) => action.skillId === 'hero_073:Phys' && action.value === 'extract'
        && action.cardIds.includes(selected.id));
    assert.equal(physicist.markers.Phys, 1);
    assert.equal(physicist.sideCards.find((card) => card.id === selected.id).physicallyRemoved, true);
    assert.equal(copiesInZones(state, selected.id), 1);

    force(state, 'print', official.id, undefined, { cardKind: 'dodge', suit: 'heart', rank: 'Q' });
    assert.equal(physicist.markers.Phys, 2);
    const handCount = physicist.hand.length;
    choose(state, physicist.id, (action) => action.skillId === 'hero_073:Phys' && action.value === 'return'
        && action.cardIds.includes(selected.id));
    assert.equal(state.deck.at(-1).id, selected.id);
    assert.equal(physicist.markers.Phys, 1);
    assert.equal(physicist.hand.length, handCount + 1);
    assert.equal(copiesInZones(state, selected.id), 1);
});

test('文数每轮两次、各形态限一次，累计四次后选择强化，强化先于扣血被移除', () => {
    const state = duel('hero_074');
    const student = state.players[0];
    for (const round of [1, 2]) {
        student.hp = 1;
        handFixtures(state, [['dodge', 'dodge', 'dodge'], ['dodge', 'dodge']]);
        choose(state, 'a', (a) => a.type === 'play' && a.as === 'attack' && a.skillId === 'hero_074:文数');
        settle(state);
        assert.ok(!getLegalActions(state, 'a').some((a) => a.as === 'attack'));
        choose(state, 'a', (a) => a.type === 'play' && a.as === 'heal' && a.skillId === 'hero_074:文数');
        settle(state, (_, actions) => actions.find((a) => a.skillId === 'hero_074:杨明轩小盆友' && a.value === 'attack'));
        assert.ok(!getLegalActions(state, 'a').some((a) => a.skillId === 'hero_074:文数'));
        if (round === 1) {
            applyAction(state, 'a', { type: 'end' });
            applyAction(state, 'b', { type: 'end' });
            if (state.turn.phase === 'discard') choose(state, 'b', (a) => a.type === 'discard');
            assert.equal(state.turn.playerId, 'a');
        }
    }
    const hp = student.hp;
    force(state, 'damage', 'a', 1);
    settle(state, (_, actions) => actions.find((a) => a.value === 'attack'));
    assert.equal(student.hp, hp);
    force(state, 'damage', 'a', 1);
    settle(state);
    assert.equal(student.hp, hp - 1);
});

test('神望梅花改变双方距离后，神取对同一对象每个出牌阶段仅能发动一次', () => {
    let state;
    let choice;
    for (let seed = 1; seed < 20 && !choice; seed++) {
        state = duel('hero_075', seed);
        const self = state.players[0];
        choice = getLegalActions(state, 'a').find((a) => a.skillId === 'hero_075:神望'
            && self.hand.some((card) => a.cardIds.includes(card.id) && card.suit === 'club'));
    }
    assert.ok(choice);
    applyAction(state, 'a', choice);
    settle(state);
    const [self, other] = state.players;
    const before = [self.hand.length, other.hand.length];
    choose(state, 'a', (a) => a.skillId === 'hero_075:神取' && a.targetIds.includes('b'));
    assert.deepEqual([self.hand.length, other.hand.length], [before[0] + 1, before[1] - 1]);
    assert.ok(!getLegalActions(state, 'a').some((a) => a.skillId === 'hero_075:神取'));
});

test('新食堂依次向两人征询拼点，结算赢家的攻击，只有经理空手时重置', () => {
    const state = duel('hero_076');
    const rank = (value) => (c) => c.rank === value;
    handFixtures(state, [[rank('K'), rank('9')], [rank('2'), rank('9'), rank('5')]]);
    const [manager, other] = state.players;
    const hp = other.hp;
    const choices = [];
    choose(state, 'a', (a) => a.skillId === 'hero_076:新食堂' && a.targetIds.includes('b'));
    settle(state, (pending, actions) => {
        if (pending.skillId !== 'hero_076:新食堂') return;
        choices.push(pending.playerId);
        return actions.find((a) => a.type === 'skill');
    });
    assert.deepEqual(choices, ['a', 'b', 'a', 'b']);
    assert.equal(manager.hand.length, 0);
    assert.equal(other.hand.length, 1);
    assert.equal(other.hp, hp - 2);
    force(state, 'draw', 'a', 1);
    assert.ok(!getLegalActions(state, 'a').some((a) => a.skillId === 'hero_076:新食堂'));
    applyAction(state, 'a', { type: 'end' });
    settle(state);
    applyAction(state, 'b', { type: 'end' });
    if (state.turn.phase === 'discard') choose(state, 'b', ({ type }) => type === 'discard');
    settle(state);
    assert.ok(getLegalActions(state, 'a').some((a) => a.skillId === 'hero_076:新食堂'));
    const previous = manager.hp;
    force(state, 'damage', 'a', 1);
    settle(state);
    assert.equal(manager.hp, previous);
});

test('Agent 用后支付 Token 回收同一张牌，代打只防止一次伤害', () => {
    const state = duel('hero_077');
    handFixtures(state, [['drawTwo', 'dodge'], ['dodge']]);
    const principal = state.players[0];
    const original = principal.hand[0];
    const token = principal.hand[1];
    const skill = 'hero_077:Vibe Research';
    choose(state, 'a', (a) => a.skillId === skill && a.value === 'register' && a.cardIds.includes(original.id));
    choose(state, 'a', (a) => a.skillId === skill && a.value === 'use' && a.cardIds.includes(original.id));
    settle(state);
    assert.ok(principal.sideCards.some((c) => c.id === original.id && c.exhausted));
    assert.ok(!getLegalActions(state, 'a').some((a) => a.value === 'use' && a.cardIds?.includes(original.id)));
    applyAction(state, 'a', { type: 'end' });
    settle(state, (_, actions) => actions.find((a) => a.value === 'pay' && a.cardIds.includes(token.id)));
    assert.ok(principal.hand.some((c) => c.id === original.id));
    assert.ok(state.discard.some((c) => c.id === token.id));
    assert.equal(copiesInZones(state, original.id), 1);

    const next = duel('hero_077');
    const host = next.players[0];
    choose(next, 'a', (a) => a.skillId === skill && a.value === 'register');
    const cap = host.maxHp;
    choose(next, 'a', (a) => a.skillId === 'hero_077:群师');
    assert.equal(host.maxHp, cap + 1);
    assert.ok(host.extraSkills.length);
    const hp = host.hp;
    force(next, 'damage', 'a', 2);
    settle(next);
    assert.equal(host.hp, hp);
    assert.equal(host.extraSkills.length, 0);
    force(next, 'damage', 'a', 1);
    settle(next);
    assert.equal(host.hp, hp - 1);
});
