import test from 'node:test';
import assert from 'node:assert/strict';
import { toImportRow, diffCols, newCode, validCode, run } from '../members-backfill.mjs';

const CODE = (() => { const c = newCode(); assert.ok(validCode(c)); return c; })();

test('toImportRow：字段映射、墓碑、坏角色退成 reader', () => {
    const live = toImportRow('a@b.cn', { role: 'editor', joinedAt: 5, invitedBy: 'x', tokenVersion: 3, verified: true, nickname: '甲', uid: 'u1' }, CODE);
    assert.deepEqual(live, { code: CODE, email: 'a@b.cn', role: 'editor', token_version: 3, verified: 1, nickname: '甲', uid_alias: 'u1', joined_at: 5, invited_by: 'x', removed_at: null, removed_by: null, updated_at: 5 });
    const dead = toImportRow('c@d.cn', { _deleted: true, tokenVersion: 4, deletedAt: 9, deletedBy: 'adm' }, '');
    assert.equal(dead.code, '');
    assert.deepEqual([dead.role, dead.removed_at, dead.removed_by, dead.token_version], ['reader', 9, 'adm', 4]);
    assert.equal(toImportRow('e@f.cn', { role: 'boss' }, CODE).role, 'reader');
});

test('diffCols：缺行与列名差异', () => {
    const w = toImportRow('a@b.cn', { role: 'reader', joinedAt: 1 }, CODE);
    assert.deepEqual(diffCols(w, undefined), ['missing']);
    assert.deepEqual(diffCols(w, { ...w }), []);
    assert.deepEqual(diffCols(w, { ...w, role: 'admin', token_version: 2 }), ['role', 'token_version']);
});

function world(kvMembers, kvCodes, existing = []) {
    const posted = [];
    const fetchImpl = async (url, init = {}) => {
        const u = new URL(url);
        const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
        if (u.pathname === '/v1/web/inbox') {
            const rows = u.searchParams.get('prefix') === 'member:' ? kvMembers : kvCodes;
            return j({ items: rows, hasMore: false });
        }
        if (u.pathname === '/v1/members' && init.method === 'POST') { const b = JSON.parse(init.body); posted.push(...b.members); return j({ inserted: b.members.length }); }
        if (u.pathname === '/v1/members') return j({ items: existing, next: null });
        return j({}, 404);
    };
    return { fetchImpl, posted };
}
const row = (k, o) => ({ key: k, value: { s: JSON.stringify(o) } });

test('run：dry-run 不写、只出计数；apply 写缺的并给无号者发号；输出不含邮箱', async () => {
    const kvMembers = [row('member:a~0040~b.cn', { role: 'admin', code: CODE, tokenVersion: 2, verified: true, joinedAt: 1 }), row('member:c~0040~d.cn', { _deleted: true, tokenVersion: 3, deletedAt: 2 })];
    const kvCodes = [{ key: `membercode:${CODE}`, value: { s: 'a@b.cn' } }];
    let w = world(kvMembers, kvCodes);
    let text = '';
    let r = await run({ base: 'http://x', token: 't', fetchImpl: w.fetchImpl, out: (s) => (text += s) });
    assert.deepEqual([r.kv_members, r.tombstones, r.no_code, r.missing, r.code_index_mismatch, w.posted.length], [2, 1, 1, 2, 0, 0]);
    assert.ok(!/@|b\.cn|d\.cn/.test(text) && !text.includes(CODE));
    w = world(kvMembers, kvCodes);
    r = await run({ base: 'http://x', token: 't', apply: true, fetchImpl: w.fetchImpl, out: () => {} });
    assert.equal(w.posted.length, 2);
    assert.ok(w.posted.every((m) => validCode(m.code)));
    assert.equal(new Set(w.posted.map((m) => m.code)).size, 2);
    assert.equal(r.written, 2);
});

test('run：已搬过且一致的算 same，不重复写', async () => {
    const m = { role: 'reader', code: CODE, tokenVersion: 1, joinedAt: 7 };
    const existing = [toImportRow('a@b.cn', m, CODE)];
    const w = world([row('member:a~0040~b.cn', m)], [{ key: `membercode:${CODE}`, value: { s: 'a@b.cn' } }], existing);
    const r = await run({ base: 'http://x', token: 't', apply: true, fetchImpl: w.fetchImpl, out: () => {} });
    assert.deepEqual([r.same, r.missing, w.posted.length], [1, 0, 0]);
});
