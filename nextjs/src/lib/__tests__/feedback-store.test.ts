/**
 * @jest-environment node
 *
 * 反馈镜像：KV 记录 → feedback 表行的映射、dual 模式的写镜像、kv 模式原样、镜像失败不影响读者。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let S: any;
beforeAll(async () => {
    S = await import('../../../../edge-functions/api/feedback-store.js');
});

const ID = 'fb_1795000000000_ab12';
const rec = (o = {}) => ({
    id: ID, type: 'bug', content: '第三页错字', pageUrl: '/read/x', resourceId: 'book1', createdAt: '2026-12-11T08:00:00.000Z', status: 'pending', reply: '站方回复',
    comments: [{ id: 'a', at: 'x', text: 'c' }], contact: 'a@b.cn', member: 'M1234567', ownerHash: 'h'.repeat(32), category: 'typo', ...o,
});

describe('toFeedbackRow', () => {
    it('字段映射；reply／comments 不进', () => {
        const r = S.toFeedbackRow(rec({ updatedAt: '2026-12-11T09:00:00.000Z', updatedBy: 'x@y.cn', routedIssue: 'GUJI-1', u: 12, test: true }));
        expect(r).toMatchObject({ id: ID, type: 'bug', status: 'pending', content: '第三页错字', page_url: '/read/x', resource_id: 'book1', contact: 'a@b.cn', member: 'M1234567', owner_hash: 'h'.repeat(32), category: 'typo', visibility: 'public', test: 1, u: 12, routed_issue: 'GUJI-1', updated_by: 'x@y.cn' });
        expect(r.created_ms).toBe(Date.parse('2026-12-11T08:00:00.000Z'));
        expect(r.updated_ms).toBe(Date.parse('2026-12-11T09:00:00.000Z'));
        expect(JSON.stringify(r)).not.toContain('站方回复');
        expect(r).not.toHaveProperty('reply');
        expect(r).not.toHaveProperty('comments');
    });
    it('没有 createdAt 取 id 里的毫秒；不合规的值落 extra 不丢；未知字段进 extra', () => {
        const r = S.toFeedbackRow(rec({ createdAt: undefined, type: '怪', status: '怪', member: 'a-b', duplicateOf: 'zzz', futureField: 7 }));
        expect(r.created_ms).toBe(1795000000000);
        expect(r).toMatchObject({ type: 'other', status: 'pending', member: '', duplicate_of: '' });
        expect(JSON.parse(r.extra)).toEqual({ futureField: 7, type: '怪', status: '怪', member: 'a-b', duplicateOf: 'zzz' });
    });
    it('revisions 存 JSON；visibility hidden 保留', () => {
        const r = S.toFeedbackRow(rec({ visibility: 'hidden', revisions: [{ at: 'x', content: '旧' }] }));
        expect(r.visibility).toBe('hidden');
        expect(JSON.parse(r.revisions)).toEqual([{ at: 'x', content: '旧' }]);
    });
});

function fakeKv() {
    const m = new Map<string, string>();
    return { m, get: jest.fn(async (k: string, t?: string) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)!) : m.get(k)) : null)), put: jest.fn(async (k: string, v: string) => { m.set(k, v); }), delete: jest.fn(async (k: string) => { m.delete(k); }), list: jest.fn(async () => ({ keys: [] })) };
}
function fakeFetch(status = 200) {
    const calls: { url: string; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const f = jest.fn(async (url: string, init: { body: string }) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true }), { status }); });
    return { f, calls };
}

describe('withFeedbackMirror', () => {
    it('kv 模式：原样返回同一个对象，不发请求', () => {
        const kv = fakeKv();
        const { f } = fakeFetch();
        expect(S.withFeedbackMirror(kv, { mode: 'kv', base: 'https://w', token: 't', fetchImpl: f })).toBe(kv);
        expect(S.feedbackStoreMode(undefined)).toBe('kv');
        expect(S.feedbackStoreMode('d1')).toBe('kv'); // d1 档还没做，不会误切
        expect(S.feedbackStoreMode(' DUAL ')).toBe('dual');
    });
    it('dual：写 fb_ 记录后镜像；先到的截图随记录带上，之后的 patch 不带图；非 fb_ 键不镜像', async () => {
        const kv = fakeKv();
        const { f, calls } = fakeFetch();
        const w = S.withFeedbackMirror(kv, { mode: 'dual', base: 'https://w', token: 't', fetchImpl: f });
        await w.put('ratelimit:feedback:x', '{}');
        await w.put(`fbimg:${ID}:0`, JSON.stringify({ type: 'image/png', data: 'AAEC' }));
        await w.put(ID, JSON.stringify(rec({ images: [{ type: 'image/png', size: 3 }] })));
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://w/v1/web/feedback');
        expect(calls[0].body.op).toBe('put');
        expect(calls[0].body.images).toEqual([{ mime: 'image/png', size: 3, data: 'AAEC' }]);
        await w.put(ID, JSON.stringify(rec({ status: 'resolved' })));
        expect(calls).toHaveLength(2);
        expect(calls[1].body.record.status).toBe('resolved');
        expect(calls[1].body).not.toHaveProperty('images');
        expect(kv.m.has(ID)).toBe(true); // KV 仍是真源
    });
    it('dual：删记录同时镜像硬删；Worker 404（新表本来没有）不报错', async () => {
        const kv = fakeKv(); kv.m.set(ID, '{}');
        const log = jest.fn();
        const { f, calls } = fakeFetch(404);
        const w = S.withFeedbackMirror(kv, { mode: 'dual', base: 'https://w', token: 't', fetchImpl: f, log });
        await w.delete(ID);
        expect(calls[0].body).toEqual({ op: 'delete', id: ID });
        expect(kv.m.has(ID)).toBe(false);
        expect(log).not.toHaveBeenCalled();
    });
    it('dual：镜像失败只记日志，不抛、KV 照写', async () => {
        const kv = fakeKv();
        const log = jest.fn();
        const f = jest.fn(async () => { throw new Error('boom'); });
        const w = S.withFeedbackMirror(kv, { mode: 'dual', base: 'https://w', token: 't', fetchImpl: f, log });
        await expect(w.put(ID, JSON.stringify(rec()))).resolves.toBeUndefined();
        expect(kv.m.has(ID)).toBe(true);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('feedback-mirror'));
    });
});
