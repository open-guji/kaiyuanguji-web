/**
 * @jest-environment node
 *
 * /api/pending：公开读，由条目现拼（Worker /v1/web/pending-doc，无 rev）。整张单读写已退役（2026-11-28）。
 */
const g = globalThis as unknown as Record<string, unknown>;
import { installFakeInbox } from '../__fixtures__/fakeInbox';
const inbox = installFakeInbox(g);
const B = 'd59f2870u874';
const get = (qs: string) => ({ request: new Request(`https://x/api/pending?${qs}`) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
beforeAll(async () => { fn = await import('../../../../edge-functions/api/pending.js'); });
beforeEach(() => { inbox.reset(); inbox.install(); });
afterAll(() => inbox.restore());
const j = async (r: Response) => JSON.parse(await r.text());

describe('/api/pending 由条目现拼', () => {
    const fresh = { found: true, at: 't', cells: [{ cell: '1:1:2', id: 'pi_000000000002', ver: 2, u: 5, review: 'pending' }], released: [{ u: 9, book: '004', ai: { c: '曰' } }], items: { file: 'x', n: { open: 1 } } };
    it('Worker 有条目就直接给，没有 rev，短缓存 15 秒', async () => {
        inbox.docBox.reply = () => fresh;
        const r = await fn.onRequestGet(get(`book=${B}&vol=004`));
        expect(r.status).toBe(200);
        expect(r.headers.get('Cache-Control')).toBe('public, max-age=15');
        const d = await j(r);
        expect(d.cells.map((c: { id: string }) => c.id)).toEqual(['pi_000000000002']);
        expect(d.released).toHaveLength(1);
        expect('rev' in d).toBe(false);
    });
    it('Worker 说这章没条目或没有这个接口：404，不再退回整张单', async () => {
        inbox.docBox.reply = () => ({ found: false, at: 't' });
        expect((await fn.onRequestGet(get(`book=${B}&vol=004`))).status).toBe(404);
        inbox.docBox.reply = null;
        expect((await fn.onRequestGet(get(`book=${B}&vol=004`))).status).toBe(404);
    });
    it('Worker 暂时读不到（5xx／超时）：重试 1 次，仍不行 503 不缓存，不当成「这章没有待审」；重试成功就照常给', async () => {
        const realFetch = g.fetch as typeof fetch;
        let n = 0;
        g.fetch = async () => { n++; return new Response('{}', { status: 502 }); };
        const bad = await fn.onRequestGet(get(`book=${B}&vol=004`));
        expect(bad.status).toBe(503);
        expect(bad.headers.get('Cache-Control')).toBe('no-store');
        expect(n).toBe(2);
        let m = 0;
        g.fetch = async () => { m++; return m === 1 ? new Response('{}', { status: 500 }) : new Response(JSON.stringify({ found: true, at: 't', cells: [{ cell: '1:1:2', id: 'pi_000000000002' }] }), { status: 200 }); };
        const ok = await fn.onRequestGet(get(`book=${B}&vol=004`));
        expect(ok.status).toBe(200);
        expect((await j(ok)).cells).toHaveLength(1);
        g.fetch = realFetch;
    });
    it('book／vol 无效 400；不再接受 POST', async () => {
        expect((await fn.onRequestGet(get('book=!!&vol=004'))).status).toBe(400);
        expect(fn.onRequestPost).toBeUndefined();
    });
});

describe('/api/pending-index：各章现算后的剩余格数', () => {
    let idx: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    beforeAll(async () => { idx = await import('../../../../edge-functions/api/pending-index.js'); });
    const getI = (qs: string) => ({ request: new Request(`https://x/api/pending-index?${qs}`) });
    it('回 Worker 现算的各章格数并缓存 30 秒；书号坏 400；Worker 读不到 503 不缓存', async () => {
        const realFetch = g.fetch as typeof fetch;
        g.fetch = async (input: unknown) => {
            const u = new URL(String(input));
            if (u.pathname === '/v1/web/pending-live-index') return new Response(JSON.stringify({ book: u.searchParams.get('book'), at: 't', counts: { '001': 3, '002': 0 } }), { status: 200 });
            return new Response('{}', { status: 404 });
        };
        const r = await idx.onRequestGet(getI(`book=${B}`));
        expect(r.status).toBe(200);
        expect(r.headers.get('Cache-Control')).toBe('public, max-age=30');
        expect((await j(r)).counts).toEqual({ '001': 3, '002': 0 });
        expect((await idx.onRequestGet(getI('book=!!'))).status).toBe(400);
        g.fetch = async () => new Response('{}', { status: 500 });
        const bad = await idx.onRequestGet(getI(`book=${B}`));
        expect(bad.status).toBe(503);
        expect(bad.headers.get('Cache-Control')).toBe('no-store');
        g.fetch = realFetch;
    });
});
