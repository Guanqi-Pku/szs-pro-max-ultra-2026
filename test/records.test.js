'use strict';

const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const csv = require('csv-parser');
const { createRecord, exportRecords } = require('../room/records');

test('同一场对局可导出简明 JSON 和可重读的中文 CSV，昵称按文字保存', async () => {
    const room = {
        code: 'SZS234', matchId: 'match-1', manualActions: 2, records: [],
        game: {
            mode: 'duel', packs: ['core', 'campus'],
            startedAt: '2026-11-01T08:00:00Z', finishedAt: '2026-11-01T08:04:00Z',
            turn: { number: 7 },
            result: { side: 'fighter', reason: '最后一名存活角色', winnerIds: ['a'] },
            players: [
                { id: 'a', name: '=一组,"队长"', role: 'fighter', characterId: 'hero_001', hand: [{ id: 'hidden' }] },
                { id: 'b', name: '陪练', role: 'fighter', characterId: 'hero_002', isBot: true, difficulty: 'hard' },
            ],
        },
    };
    room.records.push(createRecord(room, new Map([['hero_001', '李辰禹'], ['hero_002', '秦禹潮qyc']])));

    const json = exportRecords(room, 'json');
    assert.ok(json.filename.endsWith('.json'));
    assert.match(json.mime, /application\/json/);
    const { matches } = JSON.parse(json.content);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].manualActions, 2);
    assert.equal(matches[0].rounds, 7);
    assert.deepEqual(matches[0].players.map((p) => p.won), [true, false]);
    assert.equal(matches[0].players[0].name, '=一组,"队长"');
    assert.ok(!json.content.includes('hidden'));

    const sheet = exportRecords(room, 'csv');
    assert.ok(sheet.filename.endsWith('.csv'));
    assert.match(sheet.mime, /text\/csv/);
    assert.equal(sheet.content.codePointAt(0), 0xFEFF);
    const parsed = Readable.from([sheet.content.slice(1)]).pipe(csv());
    const rows = [];
    for await (const row of parsed) rows.push(row);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row['玩家']), ['\'=一组,"队长"', '陪练']);
    assert.deepEqual(rows.map((row) => row['角色']), ['李辰禹', '秦禹潮qyc']);
    assert.deepEqual(rows.map((row) => row['获胜']), ['是', '否']);
    assert.equal(rows[1]['机器人难度'], 'hard');
    assert.equal(rows[0]['手动裁定次数'], '2');
});
