/**
 * @jest-environment node
 *
 * /api/span-vote（12-19）：一段类意见的票。校验（枚举、u/u2 必带、text 规则）、整张票交 Worker、匿名角色、读口转发与限速。
 */

const g = globalThis as unknown as Record<string, unknown>;

import { installFakeInbox } from '../__fixtures__/fakeInbox';
// @ts-expect-error 边缘函数是 .js，无类型
import * as spanVote from '../../../../edge-functions/api/span-vote.js';

const inbox = installFakeInbox(g);

const base = { book: 'd59f2870u874', vol: 'vol01', sub: 'punct', u: 833, u2: 835, choice: 'adopt', aid: 'aid_abcdefgh1234' };

function post(body: unknown, ip: string | null = '1.2.3.4') {
    const request = new Request('https://x/api/span-vote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (ip !== null) (request as unknown as { eo: unknown }).eo = { clientIp: ip };
    return { request };
}

describe('span-vote 校验', () => {
    const v = (o: Record<string, unknown>) => spanVote.validateSpanVote({ ...base, ...o }) as { error?: string; value?: Record<string, unknown> };
    test('合法票规整', () => {
        const r = v({});
        expect(r.error).toBeUndefined();
        expect(r.value).toMatchObject({ kind: 'span', book: base.book, sub: 'punct', u: 833, u2: 835, choice: 'adopt', aid: base.aid });
    });
    test('enum 与必填', () => {
        expect(v({ sub: 'xx' }).error).toBeTruthy();
        expect(v({ choice: 'maybe' }).error).toBeTruthy();
        expect(v({ u: undefined, u2: undefined }).error).toMatch(/u/);
        expect(v({ u: 5, u2: 4 }).error).toBeTruthy();
        expect(v({ aid: 'x' }).error).toBeTruthy();
        expect(v({ book: 'BAD!' }).error).toBeTruthy();
    });
    test('text 规则：keep 不带、other 必带、超长拒', () => {
        expect(v({ choice: 'keep', text: '甲' }).error).toBeTruthy();
        expect(v({ choice: 'keep' }).error).toBeUndefined();
        expect(v({ choice: 'other' }).error).toBeTruthy();
        expect(v({ choice: 'other', text: '，' }).error).toBeUndefined();
        expect(v({ choice: 'other', text: '字'.repeat(201) }).error).toBeTruthy();
    });
});

describe('span-vote 接口', () => {
    beforeEach(() => { inbox.reset(); inbox.install(); });
    afterAll(() => inbox.restore());

    test('POST 交 Worker：整张票带 kind=span、匿名角色', async () => {
        const res = await spanVote.onRequestPost(post({ ...base, choice: 'other', text: '，' }, '9.9.9.1'));
        expect(res.status).toBe(200);
        expect(inbox.ballots).toHaveLength(1);
        const vote = inbox.ballots[0].vote;
        expect(vote).toMatchObject({ kind: 'span', sub: 'punct', u: 833, u2: 835, choice: 'other', text: '，', role: 'anon' });
        expect(typeof vote.voter).toBe('string');
    });

    test('POST 非法票 400，不交 Worker', async () => {
        const res = await spanVote.onRequestPost(post({ ...base, sub: 'zzz' }, '9.9.9.2'));
        expect(res.status).toBe(400);
        expect(inbox.ballots).toHaveLength(0);
    });

    test('GET 参数无效 400；有效则转发到 Worker /v1/web/span-votes（册号补零）', async () => {
        const bad = await spanVote.onRequestGet({ request: new Request('https://x/api/span-vote?book=!!&vol=1') });
        expect(bad.status).toBe(400);
        const seen: string[] = [];
        const prev = g.fetch as typeof fetch;
        g.fetch = async (input: unknown) => {
            const u = new URL(String(input));
            if (u.pathname === '/v1/web/span-votes') {
                seen.push(`${u.searchParams.get('book')}|${u.searchParams.get('vol')}`);
                return new Response(JSON.stringify({ book: 'd59f2870u874', vol: '001', spans: { '833~835~punct': { adopt: 2, keep: 1, other: 0, texts: [] } } }), { status: 200 });
            }
            return prev(input as never);
        };
        const ok = await spanVote.onRequestGet({ request: new Request('https://x/api/span-vote?book=d59f2870u874&vol=1') });
        g.fetch = prev;
        expect(ok.status).toBe(200);
        const body = await ok.json();
        expect(body.spans['833~835~punct'].adopt).toBe(2);
        expect(seen).toEqual(['d59f2870u874|001']);
    });
});
