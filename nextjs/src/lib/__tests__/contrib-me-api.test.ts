/**
 * @jest-environment node
 *
 * /api/contrib-me：沒有 session cookie 直接 401（不碰 Worker、不驗簽）；身份只認服務端驗出的會員號；每會員每分鐘 6 次；POST 改「是否在榜上顯示」。
 */
import { membersOver } from '../__fixtures__/fakeMembers';
import { createHmac } from 'node:crypto';
import { installFakeInbox } from '../__fixtures__/fakeInbox';

const g = globalThis as unknown as Record<string, unknown>;
const inbox = installFakeInbox(g);
const SECRET = 'test-secret';
const members = new Map<string, string>();
const authKv = {
    async get(k: string, type?: string) { const v = members.get(k); return v ? (type === 'json' ? JSON.parse(v) : v) : null; },
    async put(k: string, v: string) { members.set(k, v); },
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function cookie(email: string, tv = 1) {
    const data = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: email, iat: 1, exp: 4102444800, tv })}`;
    return `session=${data}.${createHmac('sha256', SECRET).update(data).digest('base64url')}`;
}
const ctx = (qs = '', init: RequestInit = {}) => ({ request: new Request(`https://x/api/contrib-me${qs}`, init), env: { WEB_INBOX_TOKEN: 't' } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
let workerCalls: { url: string; body?: string }[] = [];
let workerStatus = 200;
beforeAll(async () => { g.MEMBERS_STORE = membersOver(authKv); g.AUTH_JWT_SECRET = SECRET; fn = await import('../../../../edge-functions/api/contrib-me.js'); });
beforeEach(() => {
    inbox.reset(); inbox.install(); members.clear(); workerCalls = []; workerStatus = 200;
    const inner = g.fetch as typeof fetch;
    g.fetch = async (u: string, init?: RequestInit) => {
        if (String(u).includes('/v1/web/contrib-me')) { workerCalls.push({ url: String(u), body: init?.body as string | undefined }); return new Response(JSON.stringify({ success: true, hidden: false, all: { points: 3, rank: 2, by_kind: {} } }), { status: workerStatus }); }
        return inner(u, init);
    };
});
afterAll(() => inbox.restore());
const login = (email: string, code: string) => members.set(`member:${email}`, JSON.stringify({ role: 'reader', tokenVersion: 1, code }));

describe('/api/contrib-me', () => {
    it('沒有 session cookie（匿名讀者、爬蟲）：401，不碰 Worker', async () => {
        const r = await fn.onRequestGet(ctx());
        expect(r.status).toBe(401);
        expect(r.headers.get('Cache-Control')).toBe('private, no-store');
        expect((await fn.onRequestPost(ctx('', { method: 'POST', body: '{"hidden":true}' }))).status).toBe(401);
        expect(workerCalls).toHaveLength(0);
    });
    it('cookie 無效：401，不碰 Worker', async () => {
        const r = await fn.onRequestGet(ctx('', { headers: { cookie: 'session=a.b.c' } }));
        expect(r.status).toBe(401);
        expect(workerCalls).toHaveLength(0);
    });
    it('登錄會員：voter 是服務端驗出的會員號，請求裏自報的被忽略；不緩存', async () => {
        login('a@x.com', 'K7QM2XRG');
        const r = await fn.onRequestGet(ctx('?voter=ZZZZZZZZ&book=abc1234567', { headers: { cookie: cookie('a@x.com') } }));
        expect(r.status).toBe(200);
        expect(r.headers.get('Cache-Control')).toBe('private, no-store');
        expect(workerCalls[0].url).toContain('voter=K7QM2XRG');
        expect(workerCalls[0].url).not.toContain('ZZZZZZZZ');
        expect(workerCalls[0].url).toContain('book=abc1234567');
        expect((await fn.onRequestGet(ctx('?book=../x', { headers: { cookie: cookie('a@x.com') } }))).status).toBe(400);
    });
    it('每會員每分鐘最多 6 次，第 7 次 429；別的會員不受影響', async () => {
        login('b@x.com', 'M100000Q'); login('c@x.com', 'R200000Y');
        const h = (e: string) => ({ headers: { cookie: cookie(e) } });
        for (let i = 0; i < 6; i += 1) expect((await fn.onRequestGet(ctx('', h('b@x.com')))).status).toBe(200);
        const limited = await fn.onRequestGet(ctx('', h('b@x.com')));
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
        expect(workerCalls).toHaveLength(6);
        expect((await fn.onRequestGet(ctx('', h('c@x.com')))).status).toBe(200);
    });
    it('POST 切換顯示：轉 Worker 時 voter 是會員號；hidden 須是布爾值；Worker 失敗 503', async () => {
        login('d@x.com', 'K7QM2XRG');
        const h = { cookie: cookie('d@x.com'), 'content-type': 'application/json' };
        const post = (body: unknown) => fn.onRequestPost(ctx('', { method: 'POST', headers: h, body: JSON.stringify(body) }));
        expect((await post({ hidden: 'yes' })).status).toBe(400);
        const ok = await post({ hidden: true, voter: 'ZZZZZZZZ' });
        expect(ok.status).toBe(200);
        expect(JSON.parse(workerCalls[0].body!)).toEqual({ voter: 'K7QM2XRG', hidden: true });
        workerStatus = 502;
        expect((await post({ hidden: false })).status).toBe(503);
    });
});
