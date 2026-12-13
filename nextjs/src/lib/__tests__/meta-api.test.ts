/**
 * @jest-environment node
 *
 * /api/meta：校验后转 Worker；editKey 只转哈希；匿名无 editKey 拒绝；未登录不能裁决；公开读不带联系方式与提交人全号。
 */
const g = globalThis as unknown as Record<string, unknown>;
const rl = new Map<string, string>();
const kv = {
    async get(k: string) { const v = rl.get(k); return v ? JSON.parse(v) : null; },
    async put(k: string, v: string) { rl.set(k, v); },
};
const KEY = 'k'.repeat(20);
const RECORD = ((BigInt(3) << BigInt(59)) | (BigInt(1790000000) << BigInt(19)) | BigInt(5)).toString(36);
const post = (body: unknown) => {
    const request = new Request('https://x/api/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    (request as unknown as { eo: unknown }).eo = { clientIp: '1.2.3.4' };
    return { request, env: { WEB_INBOX_TOKEN: 't' } };
};
const get = (qs: string) => ({ request: new Request(`https://x/api/meta?${qs}`), env: { WEB_INBOX_TOKEN: 't' } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
const realFetch = g.fetch as typeof fetch;
let calls: { url: string; body?: Record<string, unknown> }[] = [];
let reply: { status: number; body: unknown };
const item = { id: 'mi_0123456789ab', recordId: RECORD, recordIdOrig: RECORD, recordType: 'work', field: 'title', category: '', title: '周易', team: 'catalog', status: 'open', createdAt: '2026-12-13T00:00:00Z', updatedAt: '2026-12-13T00:00:00Z' };
const row = (o: Record<string, unknown>) => ({ id: 'md_0123456789ab', item: item.id, kind: 'propose', action: 'set', value: '易', basis: [], ref: null, level: 'reader', submittedBy: 'member:ABCDEFGH', note: '', contact: 'a@b.c', extra: {}, confirmed: false, consumed: null, ...o });
beforeAll(async () => { g.FEEDBACK_KV = kv; fn = await import('../../../../edge-functions/api/meta.js'); });
beforeEach(() => {
    calls = []; rl.clear();
    reply = { status: 201, body: { item: { id: item.id, status: 'open' }, proposal: { id: 'md_0123456789ab' } } };
    g.fetch = async (u: string, init?: { body?: string }) => {
        calls.push({ url: String(u), ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
        return new Response(JSON.stringify(reply.body), { status: reply.status });
    };
});
afterAll(() => { g.fetch = realFetch; });

const propose = { op: 'propose', record: RECORD, field: 'title', action: 'set', value: '周易正義', basis: [{ type: 'catalog', ref: '總目', note: '' }], note: '', editKey: KEY };

describe('POST', () => {
    it('匿名提主张：转 Worker，只带 editKey 的哈希', async () => {
        const r = await fn.onRequestPost(post(propose));
        expect(r.status).toBe(200);
        const w = calls.find((c) => c.url.endsWith('/v1/web/meta-propose'))!;
        expect(w.body).toMatchObject({ record: RECORD, field: 'title', action: 'set', value: '周易正義', caller: { kind: 'anon' } });
        expect(w.body!.credHash).toMatch(/^[0-9a-f]{32}$/);
        expect(JSON.stringify(w.body)).not.toContain(KEY);
        expect((await r.json()).proposal.id).toBe('md_0123456789ab');
    });
    it('匿名无 editKey、record／id／op 无效都不转发', async () => {
        for (const b of [{ ...propose, editKey: undefined }, { ...propose, record: 'X' }, { op: 'withdraw', id: 'x', editKey: KEY }, { op: 'zap' }, { ...propose, editKey: 'short' }]) expect((await fn.onRequestPost(post(b))).status).toBe(400);
        expect(calls).toHaveLength(0);
    });
    it('未登录不能裁决、确认', async () => {
        expect((await fn.onRequestPost(post({ op: 'decide', item: item.id, kind: 'reject' }))).status).toBe(401);
        expect((await fn.onRequestPost(post({ op: 'confirm', id: 'md_0123456789ab' }))).status).toBe(401);
        expect(calls).toHaveLength(0);
    });
    it('Worker 回 409／400 时带出原因', async () => {
        reply = { status: 409, body: { error: 'decided', message: '已经有裁决' } };
        const r = await fn.onRequestPost(post({ op: 'withdraw', id: 'md_0123456789ab', editKey: KEY }));
        expect(r.status).toBe(409);
        expect((await r.json()).error).toBe('已经有裁决');
        reply = { status: 400, body: { error: 'bad_meta', message: '首期只收作品、版本、丛编的纠错' } };
        expect((await (await fn.onRequestPost(post(propose))).json()).error).toContain('首期');
    });
});

describe('GET', () => {
    it('按记录读：公开形不带联系方式与提交人全号；同一人只留最新一条主张', async () => {
        reply = { status: 200, body: { items: [{ item, rows: [row({ id: 'md_000000000001', value: '甲' }), row({ id: 'md_000000000002', value: '乙', contact: 'x@y.z' })] }], next: null } };
        const r = await fn.onRequestGet(get(`record=${RECORD}`));
        expect(r.status).toBe(200);
        const j = await r.json();
        expect(j.items).toHaveLength(1);
        expect(j.items[0].proposals).toHaveLength(1);
        expect(j.items[0].proposals[0]).toMatchObject({ id: 'md_000000000002', value: '乙', who: 'ABCDEF', whoKind: 'member' });
        expect(JSON.stringify(j)).not.toContain('x@y.z');
        expect(JSON.stringify(j)).not.toContain('ABCDEFGH');
        expect(j.canDecide).toBe(false);
    });
    it('无效 record 400；队列与「我的」要登录或站方；Worker 读不到 503', async () => {
        expect((await fn.onRequestGet(get('record=x'))).status).toBe(400);
        expect((await fn.onRequestGet(get('status=open'))).status).toBe(403);
        expect((await fn.onRequestGet(get('mine=1'))).status).toBe(401);
        reply = { status: 500, body: {} };
        expect((await fn.onRequestGet(get(`record=${RECORD}`))).status).toBe(503);
    });
});
