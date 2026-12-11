/**
 * @jest-environment node
 *
 * /api/discuss-reply：校验后转 Worker /v1/web/discuss-reply；editKey 只转哈希；匿名无 editKey 拒绝；读口转发且不带凭据。
 */
const g = globalThis as unknown as Record<string, unknown>;
const rl = new Map<string, string>();
const kv = {
    async get(k: string) { const v = rl.get(k); return v ? JSON.parse(v) : null; },
    async put(k: string, v: string) { rl.set(k, v); },
};
const KEY = 'k'.repeat(20);
const post = (body: unknown) => {
    const request = new Request('https://x/api/discuss-reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    (request as unknown as { eo: unknown }).eo = { clientIp: '1.2.3.4' };
    return { request, env: { WEB_INBOX_TOKEN: 't' } };
};
const get = (qs: string) => ({ request: new Request(`https://x/api/discuss-reply?${qs}`), env: { WEB_INBOX_TOKEN: 't' } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
const realFetch = g.fetch as typeof fetch;
let calls: { url: string; body?: Record<string, unknown> }[] = [];
let reply: { status: number; body: unknown } = { status: 201, body: { ok: true, reply: { id: 'dr_0123456789ab', name: '甲', member: '', text: '己', ts: 1, edited_ts: null } } };
beforeAll(async () => { g.FEEDBACK_KV = kv; fn = await import('../../../../edge-functions/api/discuss-reply.js'); });
beforeEach(() => {
    calls = []; rl.clear();
    reply = { status: 201, body: { ok: true, reply: { id: 'dr_0123456789ab', name: '甲', member: '', text: '己', ts: 1, edited_ts: null } } };
    g.fetch = async (u: string, init?: { body?: string }) => {
        calls.push({ url: String(u), ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
        return new Response(JSON.stringify(reply.body), { status: reply.status });
    };
});
afterAll(() => { g.fetch = realFetch; });

const add = { op: 'add', ref_kind: 'item', ref_id: 'pi_0123456789ab', book_id: '96mid1ogzk', volume: '2', name: '甲', text: '我看是己', editKey: KEY };

describe('POST', () => {
    it('加回复：转 Worker，只带 editKey 的哈希，不带 editKey 本身', async () => {
        const r = await fn.onRequestPost(post(add));
        expect(r.status).toBe(200);
        const w = calls.find((c) => c.url.endsWith('/v1/web/discuss-reply'))!;
        expect(w.body).toMatchObject({ op: 'add', ref_kind: 'item', ref_id: 'pi_0123456789ab', book: '96mid1ogzk', vol: '2', name: '甲', text: '我看是己' });
        expect(w.body!.cred_hash).toMatch(/^[0-9a-f]{32}$/);
        expect(JSON.stringify(w.body)).not.toContain(KEY);
        expect((await r.json()).reply.id).toBe('dr_0123456789ab');
    });
    it('匿名回复不带 staff；前端自称 staff 不算', async () => {
        await fn.onRequestPost(post({ ...add, staff: true }));
        expect(calls.find((c) => c.url.endsWith('/v1/web/discuss-reply'))!.body!.staff).toBe(false);
    });
    it('改、删：带 id 与哈希；Worker 回 403／404 时给中文提示', async () => {
        expect((await fn.onRequestPost(post({ op: 'edit', id: 'dr_0123456789ab', text: '改了', editKey: KEY }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ op: 'delete', id: 'dr_0123456789ab', editKey: KEY }))).status).toBe(200);
        reply = { status: 403, body: {} };
        expect((await fn.onRequestPost(post({ op: 'delete', id: 'dr_0123456789ab', editKey: KEY }))).status).toBe(403);
        reply = { status: 404, body: {} };
        expect((await fn.onRequestPost(post({ op: 'edit', id: 'dr_0123456789ab', text: 'x', editKey: KEY }))).status).toBe(404);
    });
    it('校验：匿名无 editKey、称呼空、超长、ref_kind／ref_id／id 无效，都不转发', async () => {
        const bads = [
            { ...add, editKey: undefined }, { ...add, name: ' ' }, { ...add, text: '字'.repeat(501) }, { ...add, text: ' ' },
            { ...add, ref_kind: 'x' }, { ...add, ref_id: 'a b' }, { ...add, editKey: 'short' }, { op: 'delete', id: 'x', editKey: KEY }, { op: 'zap' },
        ];
        for (const b of bads) expect((await fn.onRequestPost(post(b))).status).toBe(400);
        expect(calls).toHaveLength(0);
    });
});

describe('GET', () => {
    it('按对象、按书转 Worker；无效参数 400；Worker 读不到 503', async () => {
        reply = { status: 200, body: { replies: [] } };
        expect((await fn.onRequestGet(get('ref_kind=item&ref_id=pi_0123456789ab'))).status).toBe(200);
        expect(calls[0].url).toContain('/v1/web/discuss-reply?ref_kind=item&ref_id=pi_0123456789ab');
        expect((await fn.onRequestGet(get('ref_kind=feedback&book=96mid1ogzk'))).status).toBe(200);
        expect(calls[1].url).toContain('book=96mid1ogzk');
        for (const qs of ['ref_kind=x&ref_id=a', 'ref_kind=item', 'ref_kind=item&book=!!', 'ref_kind=item&ref_id=a%20b']) expect((await fn.onRequestGet(get(qs))).status).toBe(400);
        reply = { status: 500, body: {} };
        expect((await fn.onRequestGet(get('ref_kind=item&ref_id=pi_0123456789ab'))).status).toBe(503);
    });
});
