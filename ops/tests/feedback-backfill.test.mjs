import test from 'node:test';
import assert from 'node:assert/strict';
import { diffRow, run, replyOps, roundtripDiff } from '../feedback-backfill.mjs';
import { toFeedbackRow } from '../../edge-functions/api/feedback-store.js';

const ID1 = 'fb_1795000000000_ab12', ID2 = 'fb_1795000001000_cd34', ID3 = 'fb_1795000002000_ef56';
const rec = (id, o = {}) => ({ id, type: 'bug', content: '第三页错字', pageUrl: '/x', resourceId: 'b1', createdAt: '2026-12-11T08:00:00.000Z', status: 'pending', reply: '回复', contact: 'a@b.cn', comments: [{ id: 'k1', at: '2026-12-11T08:30:00.000Z', text: '评论' }], ...o });
const kvRow = (key, obj) => ({ key, value: { s: JSON.stringify(obj) } });

test('diffRow：缺行、只报列名、相同', () => {
    const r = rec(ID1);
    const row = { ...toFeedbackRow(r), test: false };
    assert.deepEqual(diffRow(r, undefined), ['missing']);
    assert.deepEqual(diffRow(r, row), []);
    assert.deepEqual(diffRow(r, { ...row, status: 'resolved', content: 'x' }), ['status', 'content']);
});

function fakeWorld({ kv, worker }) {
    const posts = [];
    const replies = []; // discuss_reply
    const fetchImpl = async (url, init = {}) => {
        const u = new URL(url);
        const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
        if (u.pathname === '/v1/web/inbox') {
            const prefix = u.searchParams.get('prefix');
            return j({ items: kv.filter((r) => r.key.startsWith(prefix)), hasMore: false });
        }
        if (u.pathname === '/v1/web/feedback' && init.method === 'POST') {
            const op = JSON.parse(init.body); posts.push(op);
            worker.set(op.record.id, { ...op.record, test: !!op.record.test, images: (op.images || []).map((_, i) => ({ idx: i })) });
            return j({ ok: true });
        }
        if (u.pathname === '/v1/web/discuss-reply' && init.method === 'POST') {
            const o = JSON.parse(init.body);
            if (!replies.some((r) => r.id === o.id)) replies.push({ id: o.id, ref_id: o.ref_id, text: o.text, staff: !!o.staff, ts: o.ts });
            return j({ ok: true });
        }
        if (u.pathname === '/v1/web/feedback') {
            const id = u.searchParams.get('id');
            if (id) return worker.has(id) ? j({ item: worker.get(id), replies: replies.filter((r) => r.ref_id === id) }) : j({ error: 'not_found' }, 404);
            return j({ items: [...worker.values()], next: null });
        }
        return j({}, 404);
    };
    return { fetchImpl, posts, replies };
}

test('run：dry-run 只读并列出缺失／不同／多余；--apply 写缺失与不同，不删多余，输出里没有正文与联系方式', async () => {
    const worker = new Map([
        [ID2, { ...toFeedbackRow(rec(ID2)), test: false, status: 'resolved' }], // 与 KV 不同
        [ID3, { ...toFeedbackRow(rec(ID3)), test: false }], // KV 里没有（孤儿）
    ]);
    const kv = [kvRow(ID1, rec(ID1, { images: [{ type: 'image/png', size: 3 }] })), kvRow(ID2, rec(ID2)), kvRow(`fbimg:${ID1}:0`, { type: 'image/png', data: 'AAEC' })];
    const w = fakeWorld({ kv, worker });
    const lines = [];
    let res = await run({ base: 'https://w', token: 't', fetchImpl: w.fetchImpl, out: (s) => lines.push(s) });
    assert.deepEqual([res.kv, res.missing, res.differ, res.orphan, res.written], [2, [ID1], [{ id: ID2, cols: ['status'] }], [ID3], 0]);
    assert.deepEqual(res.replyPending, [ID1, ID2]);
    assert.equal(w.posts.length, 0);
    assert.ok(!lines.join('').includes('第三页错字') && !lines.join('').includes('a@b.cn'));
    res = await run({ base: 'https://w', token: 't', apply: true, fetchImpl: w.fetchImpl, out: () => {} });
    assert.equal(res.written, 2);
    assert.equal(res.repliesWritten, 4); // 每条一条站方回复＋一条评论
    assert.equal(w.replies.length, 4);
    assert.equal(w.replies.filter((r) => r.staff).length, 2);
    assert.deepEqual(w.posts.find((p) => p.record.id === ID1).images, [{ mime: 'image/png', size: 3, data: 'AAEC' }]);
    assert.ok(w.posts.every((p) => !('reply' in p.record) && !('comments' in p.record)));
    assert.ok(worker.has(ID3)); // 多余的不自动删
    res = await run({ base: 'https://w', token: 't', fetchImpl: w.fetchImpl, out: () => {} });
    assert.deepEqual([res.same, res.missing.length, res.differ.length, res.replyPending.length, res.repliesWritten], [2, 0, 0, 0, 0]);
    // 再 apply 一次也不重复写
    res = await run({ base: 'https://w', token: 't', apply: true, fetchImpl: w.fetchImpl, out: () => {} });
    assert.equal(w.replies.length, 4);
});

test('replyOps：评论与站方回复用确定 id，已搬过的不再出', () => {
    const r = rec(ID1);
    const ops = replyOps(r, []);
    assert.equal(ops.length, 2);
    assert.ok(ops.every((o) => /^dr_[0-9a-f]{12}$/.test(o.id)));
    assert.deepEqual(replyOps(r, ops.map((o) => ({ id: o.id, text: o.text, staff: !!o.staff }))), []);
});

test('roundtripDiff：d1 档读回的记录与 KV 原记录一致时为空，改一个字段就报字段名', () => {
    const r = rec(ID1, { visibility: undefined });
    const item = { ...toFeedbackRow(r), test: false };
    const replies = [{ id: 'dr_aaaaaaaaaaaa', text: '回复', staff: true, ts: 1 }, { id: 'dr_bbbbbbbbbbbb', text: '评论', staff: false, ts: 2 }];
    assert.deepEqual(roundtripDiff(r, item, replies), []);
    assert.deepEqual(roundtripDiff(r, { ...item, status: 'resolved' }, replies), ['status']);
    assert.deepEqual(roundtripDiff(r, item, replies.slice(1)), ['reply']);
    assert.deepEqual(roundtripDiff(r, item, replies.slice(0, 1)), ['comments']);
});
