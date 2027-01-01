/**
 * @jest-environment node
 *
 * GUJI-597：/api/fixes 公开直读。刚写进 KV 的意见、表态、回复马上读到；形状与每日清单（fixes-sync 的 toPublicFix）一致；
 * 公开口径（voter 只给 6 位、联系方式脱敏、无 aid／IP）；只读本书本册；坏参数 400。
 */
const g = globalThis as unknown as Record<string, unknown>;
import { installFakeInbox } from '../__fixtures__/fakeInbox';
const inbox = installFakeInbox(g);
const store = inbox.store;
const postReq = (body: unknown, headers: Record<string, string> = {}) => ({ request: new Request('https://x/api/fixes', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }) });
const get = (qs: string) => ({ request: new Request(`https://x/api/fixes?${qs}`) });
const KIND_OF: Record<string, string> = { cf: 'charfix', cs: 'charfix', ce: 'charfix', tv: 'thread', tm: 'thread', fs: 'fixstate' };
const put = (k: string, v: unknown) => { inbox.rows.set(`${KIND_OF[k.slice(0, 2)]}\u0000${k}`, { kind: KIND_OF[k.slice(0, 2)], key: k, value: v as Record<string, unknown>, ts: 0, seq: inbox.rows.size + 1 }); store.set(k, JSON.stringify(v)); };
const V = 'a1b2c3d4e5f60718';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sync: any;
beforeAll(async () => {
        fn = await import('../../../../edge-functions/api/fixes.js');
    sync = await import('../../../scripts/lib/fixes-sync.mjs');
});
beforeEach(() => { inbox.reset(); inbox.install(); g.FEEDBACK_ADMIN_TOKEN = 'right'; });
afterEach(() => { delete g.FEEDBACK_ADMIN_TOKEN; });
afterAll(() => inbox.restore());

const span = { v: 1, kind: 'span', book_id: '96mid1ogzk', volume: '002', text_version: '1.0.1', start: '3:1:9', end: '3:1:9', sub: 'missing', old_text: '卷', new_text: '卷一', note: '联系 test@example.com', voter: V, ts: 1000 };
const char = { v: 1, kind: 'char', book_id: '96mid1ogzk', volume: '002', text_version: '1.0.1', cell_id: '2:3:4', old_char: '巡', new_char: '輅', basis: '原书如此', voter: V, ts: 500 };

describe('GET /api/fixes', () => {
    it('刚写的意见马上读到：按格位排序，形状同每日清单', async () => {
        put(`cs:96mid1ogzk:002:1.0.1:3:1:9-3:1:9:missing:${V}`, span);
        put(`cf:96mid1ogzk:002:1.0.1:2:3:4:${V}`, char);
        const res = await fn.onRequestGet(get('book=96mid1ogzk&volume=002'));
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const body = JSON.parse(await res.text());
        expect(body.success).toBe(true);
        expect(body.volumes['002'].map((x: { at: string }) => x.at)).toEqual(['2:3:4', '3:1:9']);
        expect(body.volumes['002']).toEqual(JSON.parse(JSON.stringify([char, span].map(sync.toPublicFix))));
    });

    it('GUJI-737 图形：公开形带 fig:1 与 alt，两边 toPublicFix 一致；普通改字不带', async () => {
        put(`cf:96mid1ogzk:002:1.0.1:2:3:4:${V}`, { ...char, new_char: '□', figure: true, alt: '圈中一点' });
        put(`cf:96mid1ogzk:002:1.0.1:2:3:5:${V}`, { ...char, cell_id: '2:3:5', alt: '不该出' });
        const body = JSON.parse(await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text());
        const [a, b] = body.volumes['002'];
        expect(a).toMatchObject({ at: '2:3:4', new: '□', fig: 1, alt: '圈中一点' });
        expect(b).not.toHaveProperty('fig');
        expect(b).not.toHaveProperty('alt');
        const recs = [{ ...char, new_char: '□', figure: true, alt: '圈中一点' }, { ...char, cell_id: '2:3:5', alt: '不该出' }];
        expect(body.volumes['002']).toEqual(JSON.parse(JSON.stringify(recs.map(sync.toPublicFix))));
    });

    it('公开口径：voter 只给 6 位、正文脱敏、不出 aid／IP', async () => {
        put(`cs:96mid1ogzk:002:1.0.1:3:1:9-3:1:9:missing:${V}`, { ...span, aid: 'aid_secret', ip: '1.2.3.4' });
        const text = await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text();
        expect(text).not.toContain(V);
        expect(text).not.toContain('test@example.com');
        expect(text).not.toContain('aid_secret');
        expect(text).not.toContain('1.2.3.4');
        expect(JSON.parse(text).volumes['002'][0].who).toBe(V.slice(0, 6));
    });

    it('会员 voter（UUIDv7）：who 取去连字符后 16 位的前 6，不出整串', async () => {
        const uid = '018f1234-5678-7abc-8def-0123456789ab';
        put(`cs:96mid1ogzk:002:1.0.1:3:1:9-3:1:9:missing:${uid}`, { ...span, voter: uid });
        const text = await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text();
        expect(JSON.parse(text).volumes['002'][0].who).toBe('8def01');
        expect(text).not.toContain(uid);
    });

    it('讨论：表态计数、回复按时间，target 与意见对得上；回复也脱敏', async () => {
        put(`cs:96mid1ogzk:002:1.0.1:3:1:9-3:1:9:missing:${V}`, span);
        const target = sync.targetOf(span);
        put(`tv:96mid1ogzk:002:${target}:v1`, { book_id: '96mid1ogzk', volume: '002', target, stance: 'agree', voter: 'v1', ts: 1 });
        put(`tv:96mid1ogzk:002:${target}:v2`, { book_id: '96mid1ogzk', volume: '002', target, stance: 'disagree', voter: 'v2', ts: 2 });
        put(`tm:96mid1ogzk:002:${target}:b-v2`, { book_id: '96mid1ogzk', volume: '002', target, stance: 'reply', name: '乙', text: '再看 a@b.cn', voter: 'v2', ts: 20 });
        put(`tm:96mid1ogzk:002:${target}:a-v1`, { book_id: '96mid1ogzk', volume: '002', target, stance: 'reply', name: '甲', text: '原书作卷一', voter: 'v1', ts: 10 });
        const body = JSON.parse(await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text());
        const th = body.threads['002'][target];
        expect(th).toMatchObject({ agree: 1, disagree: 1 });
        expect(th.replies.map((r: { name: string }) => r.name)).toEqual(['甲', '乙']);
        expect(JSON.stringify(th)).not.toContain('a@b.cn');
    });

    it('只读本书本册；没有意见给空清单', async () => {
        put(`cf:96mid1ogzk:003:1.0.1:2:3:4:${V}`, { ...char, volume: '003' });
        put(`cf:othr0000:002:1.0.1:2:3:4:${V}`, { ...char, book_id: 'othr0000' });
        const body = JSON.parse(await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text());
        expect(body.volumes['002']).toEqual([]);
        expect(body.threads).toBeUndefined();
    });

    it('坏参数 400', async () => {
        for (const qs of ['volume=002', 'book=BAD!&volume=002', 'book=96mid1ogzk&volume=a/b']) {
            expect((await fn.onRequestGet(get(qs))).status).toBe(400);
        }
    });
});

describe('POST /api/fixes（整理组回写）', () => {
    const T = 'span~3:1:9~3:1:9~missing';
    const auth = { Authorization: 'Bearer right' };
    const base = { book_id: '96mid1ogzk', volume: '002', target: T };

    it('没有管理凭据一律拒；格式不对 400', async () => {
        expect((await fn.onRequestPost(postReq({ ...base, state: 'adopted' }))).status).toBe(401);
        expect((await fn.onRequestPost(postReq({ ...base, state: 'adopted' }, { Authorization: 'Bearer wrong' }))).status).toBeGreaterThanOrEqual(401);
        for (const b of [{ ...base, state: 'bogus' }, { ...base }, { ...base, target: 'x', state: 'adopted' }, { ...base, state: 'adopted', version: 'a b' }]) {
            expect((await fn.onRequestPost(postReq(b, auth))).status).toBe(400);
        }
        expect(store.size).toBe(0);
    });

    it('状态与整理组回复写进去，公开读马上看到；confirmed 终态不可退回（409），rejected 可退回 discussing', async () => {
        put(`cs:96mid1ogzk:002:1.0.1:3:1:9-3:1:9:missing:${V}`, span);
        const r = await fn.onRequestPost(postReq({ ...base, state: 'adopted', version: '1.0.2', reason: '对过原书图', reply: '已补「一」，见 1.0.2' }, auth));
        expect(r.status).toBe(200);
        let th = JSON.parse(await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text()).threads['002'][T];
        expect(th.status).toMatchObject({ state: 'confirmed', version: '1.0.2', reason: '对过原书图' });
        expect(th.replies).toEqual([expect.objectContaining({ name: '整理组', text: '已补「一」，见 1.0.2', team: true })]);
        const revert = await fn.onRequestPost(postReq({ ...base, state: 'open' }, auth));
        expect(revert.status).toBe(409);
        th = JSON.parse(await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text()).threads['002'][T];
        expect(th.status).toMatchObject({ state: 'confirmed', version: '1.0.2' });
    });

    it('rejected 可以退回 discussing', async () => {
        const rejBase = { book_id: '96mid1ogzk', volume: '002', target: 'span~3:2:1~3:2:1~wrong' };
        expect((await fn.onRequestPost(postReq({ ...rejBase, state: 'rejected', reason: '先驳回' }, auth))).status).toBe(200);
        expect((await fn.onRequestPost(postReq({ ...rejBase, state: 'discussing', reply: '有新证据重开讨论' }, auth))).status).toBe(200);
        const th = JSON.parse(await (await fn.onRequestGet(get('book=96mid1ogzk&volume=002'))).text()).threads['002']['span~3:2:1~3:2:1~wrong'];
        expect(th.status).toMatchObject({ state: 'discussing' });
    });

    it('只回复不改状态也行', async () => {
        expect((await fn.onRequestPost(postReq({ ...base, reply: '正在核对' }, auth))).status).toBe(200);
        expect([...store.keys()].filter((k) => k.startsWith('fs:'))).toHaveLength(0);
    });
});
