/**
 * @jest-environment node
 *
 * edge-functions/api/members-store.js：把 Worker /v1/members 的行转成旧记录形状，写口的请求体对得上 Worker。
 */
const ROW = { code: 'K7QM2XRG', email: 'a@x.cn', role: 'editor', token_version: 3, verified: 1, nickname: '子云', uid_alias: 'u1', joined_at: 5, invited_by: 'adm', removed_at: null, removed_by: null, updated_at: 6 };
const g = globalThis as unknown as Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let S: any;
const calls: { url: string; init?: RequestInit }[] = [];
let reply: { status: number; body?: unknown } = { status: 200, body: { member: ROW } };
beforeAll(async () => {
    S = await import('../../../../edge-functions/api/members-store.js');
    g.fetch = async (url: string, init?: RequestInit) => { calls.push({ url, init }); return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status }); };
});
beforeEach(() => { calls.length = 0; reply = { status: 200, body: { member: ROW } }; });
const ctx = { env: { WEB_INBOX_URL: 'https://w.test', WEB_INBOX_TOKEN: 't' } };

describe('memberStore', () => {
    it('没有令牌返回 null；有替身用替身', () => {
        expect(S.memberStore({ env: {} })).toBeNull();
        const fake = {};
        expect(S.memberStore({ env: { MEMBERS_STORE: fake } })).toBe(fake);
    });
    it('get：行转成旧记录形状；没有 404 → null；被移除带 _deleted；库出错抛', async () => {
        const st = S.memberStore(ctx);
        expect(await st.get('a@x.cn')).toEqual({ role: 'editor', tokenVersion: 3, verified: true, code: 'K7QM2XRG', nickname: '子云', uid: 'u1', joinedAt: 5, invitedBy: 'adm', updatedAt: 6 });
        expect(calls[0].url).toBe('https://w.test/v1/members?email=a%40x.cn');
        reply = { status: 200, body: { member: { ...ROW, removed_at: 9, removed_by: 'adm' } } };
        expect(await st.get('a@x.cn')).toMatchObject({ _deleted: true, deletedAt: 9, deletedBy: 'adm' });
        reply = { status: 404 };
        expect(await st.get('n@x.cn')).toBeNull();
        reply = { status: 503 };
        await expect(st.get('a@x.cn')).rejects.toThrow('503');
    });
    it('写口：请求体字段对得上 Worker', async () => {
        const st = S.memberStore(ctx);
        await st.setNickname('a@x.cn', null);
        await st.setRole('a@x.cn', 'admin', { actor: 'adm@x.cn', keepVersion: true });
        await st.remove('a@x.cn', 'adm@x.cn');
        const bodies = calls.map((c) => JSON.parse(String(c.init?.body)));
        expect(bodies).toEqual([
            { op: 'set_nickname', email: 'a@x.cn', nickname: null },
            { op: 'set_role', email: 'a@x.cn', role: 'admin', actor: 'adm@x.cn', keep_version: true },
            { op: 'remove', email: 'a@x.cn', actor: 'adm@x.cn' },
        ]);
        expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer t');
        reply = { status: 404 };
        expect(await st.remove('n@x.cn', 'adm')).toBeNull();
        expect(await st.setNickname('n@x.cn', 'x')).toBeNull();
    });
});
