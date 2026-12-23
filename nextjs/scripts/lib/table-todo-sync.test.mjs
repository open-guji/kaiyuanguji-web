import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicTableTodo, publishTableTodo, tableTodoSnapshotPath, tableTodoPublicKey } from './table-todo-sync.mjs';
import { md5Hex } from './proofing-sync-plan.mjs';

const list = (vols, extra = {}) => JSON.stringify({ v: 1, kind: '待录', vols, ...extra }, null, 1);

test('buildPublicTableTodo：页号去重排序、丢非正整数；册名不合规的册跳过；空清单照发', () => {
    const out = JSON.parse(buildPublicTableTodo(list({ '05': [9, 3, 3, 0, -1, 2.5, '7', 6], 'a/b': [1], '06': [], '07': 'x' })));
    assert.deepEqual(out, { v: 1, kind: '待录', vols: { '05': [3, 6, 9] } });
    assert.deepEqual(JSON.parse(buildPublicTableTodo(list({}))), { v: 1, kind: '待录', vols: {} });
    assert.deepEqual(JSON.parse(buildPublicTableTodo('{"v":1,"kind":"待录"}')), { v: 1, kind: '待录', vols: {} });
});

test('buildPublicTableTodo：坏 JSON、版本或种类不对 → null', () => {
    for (const t of ['', 'not json', '[]', '{"v":2,"kind":"待录","vols":{}}', '{"v":1,"kind":"别的","vols":{}}', 'null']) assert.equal(buildPublicTableTodo(t), null, t);
});

test('publishTableTodo：缺文件跳过、坏格式记失败、好的上传；相同内容不重传；演练不写', async () => {
    const files = { [tableTodoSnapshotPath('A')]: list({ '05': [2, 1] }), [tableTodoSnapshotPath('C')]: 'oops' };
    const worker = { getFile: async (ws, p) => (files[p] === undefined ? null : { text: files[p] }) };
    const puts = [];
    const remote = new Map();
    const cos = { listPrefixEtags: async () => remote, putObjectText: async (k, b, o) => { puts.push([k, b, o]); } };
    const r = await publishTableTodo({ worker, cos, wsList: ['A', 'B', 'C'], proofPrefix: 'proof/' });
    assert.deepEqual(r.put, [tableTodoPublicKey('A')]);
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /^C /);
    assert.deepEqual(r.pages, { A: 2 });
    assert.equal(puts.length, 1);
    assert.equal(puts[0][0], 'proof/table_todo/A.json');
    assert.deepEqual(JSON.parse(puts[0][1]), { v: 1, kind: '待录', vols: { '05': [1, 2] } });
    assert.match(puts[0][2].cacheControl, /max-age=300/);

    remote.set(tableTodoPublicKey('A'), md5Hex(puts[0][1]));
    const again = await publishTableTodo({ worker, cos, wsList: ['A'], proofPrefix: 'proof/' });
    assert.deepEqual(again.same, [tableTodoPublicKey('A')]);
    assert.equal(puts.length, 1);

    remote.clear();
    const dry = await publishTableTodo({ worker, cos, wsList: ['A'], proofPrefix: 'proof/', dryRun: true });
    assert.deepEqual(dry.put, [tableTodoPublicKey('A')]);
    assert.equal(puts.length, 1);
});

test('publishTableTodo：读中心库抛错记失败、不影响别的书', async () => {
    const worker = { getFile: async (ws) => { if (ws === 'X') throw new Error('HTTP 500'); return { text: list({ '01': [4] }) }; } };
    const r = await publishTableTodo({ worker, cos: null, wsList: ['X', 'Y'], proofPrefix: 'proof/', dryRun: true });
    assert.deepEqual(r.put, [tableTodoPublicKey('Y')]);
    assert.match(r.failed[0], /^X 待录清单：HTTP 500/);
});
