/**
 * @jest-environment node
 *
 * /api/my-history：身份只认服务端验出的会员号；未登录 401；转 Worker 时 voter 是会员号，且不缓存。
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
const get = (qs = '', headers: Record<string, string> = {}) => ({ request: new Request(`https://x/api/my-history${qs}`, { headers }), env: { WEB_INBOX_TOKEN: 't' } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
let workerUrls: string[] = [];
beforeAll(async () => { g.MEMBERS_STORE = membersOver(authKv); g.AUTH_JWT_SECRET = SECRET; fn = await import('../../../../edge-functions/api/my-history.js'); });
beforeEach(() => {
    inbox.reset(); inbox.install(); members.clear(); workerUrls = [];
    const inner = g.fetch as typeof fetch;
    g.fetch = async (u: string, init?: RequestInit) => {
        if (String(u).includes('/v1/web/my-history')) { workerUrls.push(String(u)); return new Response(JSON.stringify({ total: 0, items: [] }), { status: 200 }); }
        return inner(u, init);
    };
});
afterAll(() => inbox.restore());

describe('/api/my-history', () => {
    it('未登录 401，不碰 Worker', async () => {
        const r = await fn.onRequestGet(get());
        expect(r.status).toBe(401);
        expect(r.headers.get('Cache-Control')).toBe('private, no-store');
        expect(workerUrls).toHaveLength(0);
    });
    it('登录会员：voter 是服务端验出的会员号，请求里自报的 voter 被忽略；不缓存', async () => {
        members.set('member:a@x.com', JSON.stringify({ role: 'reader', tokenVersion: 1, code: 'K7QM2XRG' }));
        const r = await fn.onRequestGet(get('?voter=ZZZZZZZZ&limit=20', { cookie: cookie('a@x.com') }));
        expect(r.status).toBe(200);
        expect(r.headers.get('Cache-Control')).toBe('private, no-store');
        expect(workerUrls[0]).toContain('voter=K7QM2XRG');
        expect(workerUrls[0]).not.toContain('ZZZZZZZZ');
        expect(workerUrls[0]).toContain('limit=20');
        expect(JSON.parse(await r.text()).success).toBe(true);
    });
    it('参数无效 400；Worker 读不到 503', async () => {
        members.set('member:a@x.com', JSON.stringify({ role: 'reader', tokenVersion: 1, code: 'K7QM2XRG' }));
        const h = { cookie: cookie('a@x.com') };
        expect((await fn.onRequestGet(get('?limit=999', h))).status).toBe(400);
        g.fetch = async () => new Response('{}', { status: 502 });
        expect((await fn.onRequestGet(get('', h))).status).toBe(503);
    });
});
