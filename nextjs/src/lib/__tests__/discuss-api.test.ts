/**
 * @jest-environment node
 *
 * /api/discuss：公开读，参数先校验再转 Worker /v1/web/discuss(-books)。
 */
const g = globalThis as unknown as Record<string, unknown>;
const B = 'd59f2870u874';
const get = (qs: string) => ({ request: new Request(`https://x/api/discuss?${qs}`), env: { WEB_INBOX_TOKEN: 't' } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
const realFetch = g.fetch as typeof fetch;
let urls: string[] = [];
beforeAll(async () => { fn = await import('../../../../edge-functions/api/discuss.js'); });
beforeEach(() => {
    urls = [];
    g.fetch = async (u: string) => { urls.push(String(u)); return new Response(JSON.stringify({ total: 1, items: [] }), { status: 200 }); };
});
afterAll(() => { g.fetch = realFetch; });

describe('/api/discuss', () => {
    it('有 book：转 /v1/web/discuss，带校验过的参数，缓存 15 秒', async () => {
        const r = await fn.onRequestGet(get(`book=${B}&vol=04&src=reader&state=all&q=abc&limit=20`));
        expect(r.status).toBe(200);
        expect(r.headers.get('Cache-Control')).toBe('public, max-age=15');
        expect(urls[0]).toContain('/v1/web/discuss?');
        expect(urls[0]).toContain(`book=${B}`);
        expect(urls[0]).toContain('src=reader');
        expect(JSON.parse(await r.text()).success).toBe(true);
    });
    it('threads=1：转 discuss-threads，只带 book', async () => {
        await fn.onRequestGet(get(`book=${B}&threads=1&src=reader`));
        expect(urls[0]).toContain('/v1/web/discuss-threads?');
        expect(urls[0]).not.toContain('src=');
    });
    it('无 book：转各书汇总', async () => {
        await fn.onRequestGet(get('limit=10'));
        expect(urls[0]).toContain('/v1/web/discuss-books?');
    });
    it('参数无效 400，不转发', async () => {
        for (const qs of ['book=!!', `book=${B}&src=x`, `book=${B}&vol=../a`, `book=${B}&limit=999`, 'books=a']) {
            expect((await fn.onRequestGet(get(qs))).status).toBe(400);
        }
        expect(urls).toHaveLength(0);
    });
    it('Worker 读不到：503 不缓存', async () => {
        g.fetch = async () => new Response('{}', { status: 502 });
        const r = await fn.onRequestGet(get(`book=${B}`));
        expect(r.status).toBe(503);
        expect(r.headers.get('Cache-Control')).toBe('no-store');
    });
});
