/**
 * @jest-environment node
 *
 * GUJI-551：/api/cellreview。校验（枚举、char 必填、item 必带、rev 忽略）、同条目同来源覆盖、按条目管理读、旧 rev 票只读、公开读被拒、限速。
 */

const g = globalThis as unknown as Record<string, unknown>;

import { installFakeInbox } from '../__fixtures__/fakeInbox';

const inbox = installFakeInbox(g);
const store = inbox.store;
const inboxGets = () => inbox.calls.filter((c) => c.method === 'GET').map((c) => new URL(c.url));

const REV = 'vol01-r1'; // 旧票的批号：只用来造「历史旧票」，新提交不带也不认
const base = { book: 'd59f2870u874', vol: 'vol01', a: '12:3:7', aid: 'aid_abcdefgh1234', shown: '於' };
/** 格号 → 稳定的条目 id（测试里一格一个条目；显式给 item 的不动） */
const itemFor = (a: string) => `pi_${[...a].reduce((h, ch) => (h * 131 + ch.charCodeAt(0)) % 0xffffffffffff, 7).toString(16).padStart(12, '0')}`;
/** 造一条旧的按 rev 记的票（cr:<rev>:<book>:<a>:<voter>），只供 GET ?rev= 的只读测试 */
function seedLegacy(rev: string, a: string, extra: Record<string, unknown> = {}, voter = 'aaaaaaaaaaaaaaaa') {
    const key = `cr:${rev}:d59f2870u874:${a}:${voter}`;
    const value = { v: 1, book: 'd59f2870u874', vol: '001', a, rev, choice: 'unsure', voter, ts: Date.now(), ...extra };
    inbox.rows.set(`cellreview\u0000${key}`, { kind: 'cellreview', key, value, ts: value.ts as number, seq: inbox.rows.size + 1000 });
    store.set(key, JSON.stringify(value));
}

function post(body: unknown, ip: string | null = '1.2.3.4') {
    const b = body as Record<string, unknown>;
    const withItem = !('item' in b) && typeof b.a === 'string' ? { item: itemFor(b.a), ...b } : b;
    const request = new Request('https://x/api/cellreview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withItem),
    });
    if (ip !== null) (request as unknown as { eo: unknown }).eo = { clientIp: ip };
    return { request };
}
function get(qs: string, headers: Record<string, string> = {}) {
    return { request: new Request(`https://x/api/cellreview?${qs}`, { headers }) };
}
const ADMIN = { Authorization: 'Bearer right' };
const crKeys = () => [...store.keys()].filter((k) => k.startsWith('cr:'));
async function json(res: Response) {
    return JSON.parse(await res.text());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
beforeAll(async () => {
    fn = await import('../../../../edge-functions/api/cellreview.js');
});
beforeEach(() => { fn.resetMemRateLimit(); inbox.reset(); inbox.install(); g.FEEDBACK_ADMIN_TOKEN = 'right'; });
afterEach(() => { delete g.FEEDBACK_ADMIN_TOKEN; });
afterAll(() => inbox.restore());

describe('POST 校验', () => {
    it('u 与框所在切分的 u（u_box）不等：409 冲突，不写库；相等照收', async () => {
        const bad = await fn.onRequestPost(post({ ...base, u: 969, u_box: 971, choice: 'char', char: '于' }));
        expect(bad.status).toBe(409);
        expect((await bad.json()).conflict).toBe(true);
        expect(crKeys()).toHaveLength(0);
        const ok = await fn.onRequestPost(post({ ...base, u: 969, u_box: 969, choice: 'char', char: '于' }));
        expect(ok.status).toBe(200);
        expect(crKeys()).toHaveLength(1);
    });
    it('choice=char 带单字：写入 cr:i:<book>:<item>:<voter>，值不含 aid 与 IP', async () => {
        const res = await fn.onRequestPost(post({ ...base, choice: 'char', char: '于', note: ' 看图是于 ' }));
        expect(res.status).toBe(200);
        const keys = crKeys();
        expect(keys).toHaveLength(1);
        expect(keys[0]).toMatch(new RegExp(`^cr:i:d59f2870u874:${itemFor('12:3:7')}:[0-9a-f]{16}$`));
        const rec = JSON.parse(store.get(keys[0])!);
        expect(rec).toMatchObject({ v: 1, item: itemFor('12:3:7'), a: '12:3:7', choice: 'char', char: '于', note: '看图是于', shown: '於' });
        expect(JSON.stringify(rec)).not.toContain('aid_abcdefgh1234');
        expect(JSON.stringify(rec)).not.toContain('1.2.3.4');
    });

    it('章号存三位：vol01／1／001 都存 001，别的章名原样（人裁事件规范 §9 O-4）', async () => {
        for (const [vol, want] of [['vol01', '001'], ['1', '001'], ['001', '001'], ['VOL12', '012'], ['juan-a', 'juan-a']]) {
            inbox.reset();
            const res = await fn.onRequestPost(post({ ...base, vol, choice: 'unsure' }));
            expect(res.status).toBe(200);
            expect(JSON.parse(store.get(crKeys()[0])!).vol).toBe(want);
        }
    });

    it('「磨损、污渍」勾选 no_glyph_lib：只认布尔 true，随票存下；没勾不存；非布尔 400', async () => {
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '於', no_glyph_lib: true }));
        expect(ok.status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!)).toMatchObject({ choice: 'char', char: '於', no_glyph_lib: true });
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '於' }));
        expect(JSON.parse(store.get(crKeys()[0])!).no_glyph_lib).toBeUndefined();
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '於', no_glyph_lib: false }));
        expect(JSON.parse(store.get(crKeys()[0])!).no_glyph_lib).toBeUndefined();
        expect((await fn.onRequestPost(post({ ...base, choice: 'char', char: '於', no_glyph_lib: 'yes' }))).status).toBe(400);
    });

    it('「异体字形」勾选 approx：只认布尔 true，随票存下；没勾不存；非布尔 400', async () => {
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '悉', approx: true }));
        expect(ok.status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!)).toMatchObject({ choice: 'char', char: '悉', approx: true });
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '悉' }));
        expect(JSON.parse(store.get(crKeys()[0])!).approx).toBeUndefined();
        expect((await fn.onRequestPost(post({ ...base, choice: 'char', char: '悉', approx: 'yes' }))).status).toBe(400);
    });

    it('格式 fmt（12-20）：独立于 choice，随票存下；kind／role／span／note 白名单；非字不收', async () => {
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '二', fmt: { kind: 'circle', role: 'stroke_count' } }));
        expect(ok.status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!)).toMatchObject({ choice: 'char', char: '二', fmt: { kind: 'circle', role: 'stroke_count' } });
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '廣', fmt: { kind: 'shuming', span: 2 } }));
        expect(JSON.parse(store.get(crKeys()[0])!).fmt).toEqual({ kind: 'shuming', span: 2 });
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '二', fmt: { kind: 'none' } }));   // 人认为没有框：撤 cv 误检
        expect(JSON.parse(store.get(crKeys()[0])!).fmt).toEqual({ kind: 'none' });
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '二' }));
        expect(JSON.parse(store.get(crKeys()[0])!).fmt).toBeUndefined();
        for (const bad of [
            { kind: 'triangle' }, { kind: 'shuming', role: 'zeng' }, { kind: 'circle', role: 'x' }, { kind: 'circle', span: 2 },
            { kind: 'square', span: 0 }, { kind: 'square', span: 99 }, { kind: 'other' }, 'circle',
        ]) {
            expect((await fn.onRequestPost(post({ ...base, choice: 'char', char: '二', fmt: bad }))).status).toBe(400);
        }
        expect((await fn.onRequestPost(post({ ...base, choice: 'char', char: '二', fmt: { kind: 'other', note: '菱形框' } }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ ...base, choice: 'ai_confirm_none', fmt: { kind: 'circle' } }))).status).toBe(400);
    });

    it('切分调整 seg（12-29）：独立于 choice，形状合法才收、随票存下；非字不收；没带不存', async () => {
        const rect = (x: number, y: number, w: number, h: number) => ({ top: [[x, y], [x + w, y]], bottom: [[x, y + h], [x + w, y + h]] });
        const seg = { v: 1, mode: 'fine', space: 'page_px@top-left', wh: [1000, 1500], cells_sha: 'abc@alt', from: 'cut', orig: rect(100, 200, 80, 60),
            top: [[100, 195], [140, 205], [180, 195]], bottom: [[100, 262], [180, 262]] };
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '二', seg }));
        expect(ok.status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!).seg).toEqual(seg);
        inbox.reset();
        expect((await fn.onRequestPost(post({ ...base, choice: 'cut', seg: { ...seg, extra: 1 } }))).status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!).seg.extra).toBeUndefined();   // 只留白名单键
        inbox.reset();
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '二' }));
        expect(JSON.parse(store.get(crKeys()[0])!).seg).toBeUndefined();
        for (const bad of [
            { ...seg, v: 2 }, { ...seg, space: 'raw' }, { ...seg, mode: 'x' }, { ...seg, from: 'x' }, { ...seg, wh: [0, 10] },
            { ...seg, top: [[100, 300], [180, 300]] },                       // 上边在下边以下
            { ...seg, top: [[100, 195], [90, 205], [180, 195]] },            // x 不递增
            { ...seg, bottom: [[120, 262], [180, 262]] },                    // 左边不竖直
            { ...seg, top: [[100, -5], [180, -5]] },                         // 出页
            { ...seg, orig: null }, 'seg',
        ]) {
            expect((await fn.onRequestPost(post({ ...base, choice: 'char', char: '二', seg: bad }))).status).toBe(400);
        }
        expect((await fn.onRequestPost(post({ ...base, choice: 'ai_confirm_none', seg }))).status).toBe(400);
    });

    it('none 已停用：服务端拒收并提示刷新，不落票；「非字」发的 ai_confirm_none 照收，且不存字', async () => {
        const res = await fn.onRequestPost(post({ ...base, choice: 'none' }));
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).toContain('刷新');
        expect(crKeys().length).toBe(0);
        expect((await fn.onRequestPost(post({ ...base, choice: 'ai_confirm_none', char: '于之', pick_src: 'cand' }))).status).toBe(200);
        const rec = JSON.parse(store.get(crKeys()[0])!);
        expect(rec.choice).toBe('ai_confirm_none');
        expect(rec.char).toBeUndefined();
        expect(rec.pick_src).toBeUndefined();
    });

    it('八档里除 char 外都不必带 char；也都能同时带一个字（用户 10-21：切分错了也先给字），带的字须恰好一个', async () => {
        for (const choice of ['unsure', 'cut', 'jiazhu', 'main', 'damaged']) {
            const ok = await fn.onRequestPost(post({ ...base, a: `1:1:${choice.length}`, choice }));
            expect(ok.status).toBe(200);
        }
        for (const choice of ['unsure', 'cut', 'jiazhu', 'main', 'damaged']) {
            const withChar = await fn.onRequestPost(post({ ...base, a: `2:1:${choice.length}`, choice, char: '于', pick_src: 'cand', pick_rank: 2 }));
            expect(withChar.status).toBe(200);
            const rec = JSON.parse(store.get(crKeys().find((k) => k.includes(itemFor(`2:1:${choice.length}`)))!)!);
            expect(rec).toMatchObject({ choice, char: '于', pick_src: 'cand', pick_rank: 2 });
            const bad = await fn.onRequestPost(post({ ...base, a: '3:1:1', choice, char: '于之' }));
            expect(bad.status).toBe(400);
        }
    });

    it('page_sha（条目出卡时的页状态戳）：形状对就原样存进票；形状不对当没带，不拒票', async () => {
        const sha = '3f9a0c11+@alt7+77ab';
        expect((await fn.onRequestPost(post({ ...base, a: '5:1:1', choice: 'char', char: '于', page_sha: sha }))).status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!).page_sha).toBe(sha);
        for (const [i, bad] of ['', ' ', 'x'.repeat(201), '带中文', 7, { a: 1 }].entries()) {
            const a = `6:1:${i + 1}`;
            expect((await fn.onRequestPost(post({ ...base, a, choice: 'char', char: '于', page_sha: bad }))).status).toBe(200);
            expect(JSON.parse(store.get(crKeys().find((k) => k.includes(itemFor(a)))!)!).page_sha).toBeUndefined();
        }
    });

    it('choice=unrec（认不出的字，char v0.5 unk）：不带字、可带 unk（trim、空不存）；带了 char 也丢掉；unk 太长或不是字符串 400', async () => {
        const ok = await fn.onRequestPost(post({ ...base, a: '77:9:15', choice: 'unrec', unk: ' 左王右旦 ', char: '旦', pick_src: 'cand' }));
        expect(ok.status).toBe(200);
        const rec = JSON.parse(store.get(crKeys()[0])!);
        expect(rec).toMatchObject({ choice: 'unrec', unk: '左王右旦', a: '77:9:15' });
        expect(rec.char).toBeUndefined();
        expect(rec.pick_src).toBeUndefined();
        expect((await fn.onRequestPost(post({ ...base, choice: 'unrec' }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ ...base, choice: 'unrec', unk: 'x'.repeat(61) }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...base, choice: 'unrec', unk: 5 }))).status).toBe(400);
    });

    it('choice=figure（是图形，不是字，GUJI-742）：不带字、可带 alt（trim、空不存）；带了 char 也丢掉；alt 太长或不是字符串 400', async () => {
        const ok = await fn.onRequestPost(post({ ...base, a: '148:2:14', choice: 'figure', alt: ' 左半圈连一实点 ', char: '于', pick_src: 'cand' }));
        expect(ok.status).toBe(200);
        const rec = JSON.parse(store.get(crKeys()[0])!);
        expect(rec).toMatchObject({ choice: 'figure', alt: '左半圈连一实点', a: '148:2:14' });
        expect(rec.char).toBeUndefined();
        expect(rec.pick_src).toBeUndefined();
        // 不带 alt／空 alt：照收，不存 alt 键
        inbox.reset();
        for (const alt of [undefined, '', '   ']) {
            expect((await fn.onRequestPost(post({ ...base, choice: 'figure', alt }))).status).toBe(200);
            expect(JSON.parse(store.get(crKeys()[0])!).alt).toBeUndefined();
        }
        // 不是 figure 的档带 alt 忽略
        inbox.reset();
        expect((await fn.onRequestPost(post({ ...base, choice: 'unsure', alt: 'x' }))).status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!).alt).toBeUndefined();
        expect((await fn.onRequestPost(post({ ...base, choice: 'figure', alt: 'x'.repeat(61) }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...base, choice: 'figure', alt: 5 }))).status).toBe(400);
    });

    it('非法 choice、缺 item、char 缺失／不止一个字／空白、非法坐标均 400', async () => {
        const cases: Array<Record<string, unknown>> = [
            { choice: 'bogus' },
            { choice: 'char' },
            { choice: 'char', char: '于之' },
            { choice: 'char', char: ' ' },
            { choice: 'char', char: '于', item: undefined },
            { choice: 'char', char: '于', item: 'pi_zzz' },
            { choice: 'char', char: '于', a: '12:3' },
            { choice: 'char', char: '于', a: '12:3:7:x' },
            { choice: 'char', char: '于', book: 'a/b' },
            { choice: 'char', char: '于', aid: 'x' },
            { choice: 'unsure', note: 'x'.repeat(501) },
        ];
        for (const c of cases) {
            const res = await fn.onRequestPost(post({ ...base, ...c }));
            expect(res.status).toBe(400);
        }
        expect(crKeys()).toHaveLength(0);
    });

    it('cands_by：点 cands 候选时原样存；带控制字符／超长 400；没带字的档不存', async () => {
        const by = 'cv0.9.12 a=… c=r5@… ctx=siku@bb25260d/w0.005 fuse=f1';
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '弊', pick_src: 'cand', pick_rank: 2, cands_by: by }));
        expect(ok.status).toBe(200);
        const rec = JSON.parse(store.get(crKeys()[0])!);
        expect(rec).toMatchObject({ pick_src: 'cand', pick_rank: 2, cands_by: by });
        for (const bad of [{ cands_by: 'a\nb' }, { cands_by: 'x'.repeat(121) }, { cands_by: 5 }]) {
            const res = await fn.onRequestPost(post({ ...base, a: '2:2:2', choice: 'char', char: '于', pick_src: 'cand', ...bad }));
            expect(res.status).toBe(400);
        }
        await fn.onRequestPost(post({ ...base, a: '3:3:3', choice: 'unsure', pick_src: 'cand', pick_rank: 1, cands_by: by }));
        expect(JSON.parse(store.get(crKeys().find((k) => k.includes(itemFor('3:3:3')))!)!).cands_by).toBeUndefined();
    });

    it('pick_shown：布尔原样存；非布尔 400；没带字的档不存', async () => {
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '弊', pick_src: 'cand', pick_rank: 4, pick_shown: false }));
        expect(ok.status).toBe(200);
        expect(JSON.parse(store.get(crKeys()[0])!)).toMatchObject({ pick_shown: false });
        const bad = await fn.onRequestPost(post({ ...base, a: '4:4:4', choice: 'char', char: '弊', pick_src: 'cand', pick_rank: 1, pick_shown: 'yes' }));
        expect(bad.status).toBe(400);
    });

    it('选字来源 pick_src／pick_rank／pivot：合法的原样存；非法 400；没带字的档带了不存；不带照常收', async () => {
        const ok = await fn.onRequestPost(post({ ...base, choice: 'char', char: '弊', pick_src: 'alt', pick_rank: 3, pivot: '𡚁' }));
        expect(ok.status).toBe(200);
        const rec = JSON.parse(store.get(crKeys()[0])!);
        expect(rec).toMatchObject({ choice: 'char', char: '弊', pick_src: 'alt', pick_rank: 3, pivot: '𡚁' });
        for (const bad of [{ pick_src: 'zitools' }, { pick_src: 'alt', pick_rank: 0 }, { pick_src: 'alt', pick_rank: 1.5 }, { pick_src: 'alt', pick_rank: 100 }, { pick_src: 'alt', pivot: '弊病' }]) {
            const res = await fn.onRequestPost(post({ ...base, a: '2:2:2', choice: 'char', char: '于', ...bad }));
            expect(res.status).toBe(400);
        }
        await fn.onRequestPost(post({ ...base, a: '3:3:3', choice: 'unsure', pick_src: 'cand', pick_rank: 1 }));
        const none = JSON.parse(store.get(crKeys().find((k) => k.includes(itemFor('3:3:3')))!)!);
        expect(none.pick_src).toBeUndefined();
        expect(none.pick_rank).toBeUndefined();
        await fn.onRequestPost(post({ ...base, a: '4:4:4', choice: 'char', char: '于' }));
        const plain = JSON.parse(store.get(crKeys().find((k) => k.includes(itemFor('4:4:4')))!)!);
        expect(plain.pick_src).toBeUndefined();
    });

    it('零宽字符、控制符、全角空格不算字', async () => {
        for (const ch of ['\u200b', '\u200d', '\ufeff', '\u007f', '\u0085', '\u3000']) {
            const res = await fn.onRequestPost(post({ ...base, choice: 'char', char: ch }));
            expect(res.status).toBe(400);
        }
    });

    it('配了 CELLREVIEW_IP_KEY：记录带 iph（HMAC，不是明文／裸 sha256）：同 IP 换 aid 可事后去重', async () => {
        g.CELLREVIEW_IP_KEY = 'k1';
        try {
            await fn.onRequestPost(post({ ...base, choice: 'unsure' }));
            await fn.onRequestPost(post({ ...base, aid: 'aid_another_0001', choice: 'unsure' }));
            const recs = crKeys().map((k) => JSON.parse(store.get(k)!));
            expect(recs).toHaveLength(2);
            expect(recs[0].iph).toMatch(/^[0-9a-f]{16}$/);
            expect(recs[0].iph).toBe(recs[1].iph);
            expect(recs[0].voter).not.toBe(recs[1].voter);
            const { createHash } = await import('crypto');
            expect(recs[0].iph).not.toBe(createHash('sha256').update('1.2.3.4').digest('hex').slice(0, 16));
        } finally { delete g.CELLREVIEW_IP_KEY; }
    });

    it('没配 CELLREVIEW_IP_KEY：不存 iph，提交照常', async () => {
        const res = await fn.onRequestPost(post({ ...base, choice: 'unsure' }));
        expect(res.status).toBe(200);
        expect('iph' in JSON.parse(store.get(crKeys()[0])!)).toBe(false);
    });

    it('BMP 外的单字（𠮷）算一个字', async () => {
        const res = await fn.onRequestPost(post({ ...base, choice: 'char', char: '𠮷' }));
        expect(res.status).toBe(200);
    });

    it('坏 JSON 回 400', async () => {
        const request = new Request('https://x/api/cellreview', { method: 'POST', body: '{oops' });
        expect((await fn.onRequestPost({ request })).status).toBe(400);
    });
});

describe('同格同来源覆盖', () => {
    it('同 aid＋同 IP 重复提交只留一票（最后一次）；换 aid 才是另一票', async () => {
        await fn.onRequestPost(post({ ...base, choice: 'char', char: '于' }));
        await fn.onRequestPost(post({ ...base, choice: 'unsure' }));
        expect(crKeys()).toHaveLength(1);
        expect(JSON.parse(store.get(crKeys()[0])!).choice).toBe('unsure');
        await fn.onRequestPost(post({ ...base, aid: 'aid_another_0001', choice: 'unsure' }));
        expect(crKeys()).toHaveLength(2);
    });

    it('同一 aid 换 IP 是另一票（voter＝sha256(aid+ip)）', async () => {
        await fn.onRequestPost(post({ ...base, choice: 'unsure' }, '1.1.1.1'));
        await fn.onRequestPost(post({ ...base, choice: 'unsure' }, '2.2.2.2'));
        expect(crKeys()).toHaveLength(2);
    });

    it('不同书同条目 id 互不覆盖', async () => {
        await fn.onRequestPost(post({ ...base, choice: 'unsure' }));
        await fn.onRequestPost(post({ ...base, book: 'd59f2hl0cmio', choice: 'unsure' }));
        expect(crKeys()).toHaveLength(2);
    });
});

describe('GET 只开管理读（旧 rev 票只读）', () => {
    beforeEach(async () => {
        seedLegacy(REV, '12:3:7', { choice: 'char', char: '于' });
        seedLegacy(REV, '12:3:8');
        seedLegacy('vol02-r1', '12:3:7');
    });

    it('没凭证 401，错 token 401，不返回任何票', async () => {
        const r1 = await fn.onRequestGet(get(`rev=${REV}`));
        expect(r1.status).toBe(401);
        expect(await r1.text()).not.toContain('12:3:7');
        const r2 = await fn.onRequestGet(get(`rev=${REV}`, { Authorization: 'Bearer wrong' }));
        expect(r2.status).toBe(401);
    });

    it('没配管理 token 时 fail-closed 503', async () => {
        delete g.FEEDBACK_ADMIN_TOKEN;
        const res = await fn.onRequestGet(get(`rev=${REV}`, ADMIN));
        expect(res.status).toBe(503);
    });

    it('?token= 查询串不认', async () => {
        const res = await fn.onRequestGet(get(`rev=${REV}&token=right`));
        expect(res.status).toBe(401);
    });

    it('旧票：管理读按 rev 前缀导出，只列该 rev，且读 D1 带的是 cr:<rev>: 前缀（不全库扫）', async () => {
        const res = await fn.onRequestGet(get(`rev=${REV}`, ADMIN));
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const body = await json(res);
        expect(body.items.map((i: { a: string }) => i.a).sort()).toEqual(['12:3:7', '12:3:8']);
        expect(body.hasMore).toBe(false);
        expect(inboxGets().every((u) => u.searchParams.get('prefix') === `cr:${REV}:`)).toBe(true);
    });

    it('limit 超过 256 按 256 收', async () => {
        await fn.onRequestGet(get(`rev=${REV}&limit=500`, ADMIN));
        expect(inboxGets().pop()!.searchParams.get('limit')).toBe('256');
    });

    it('缺 rev 400（旧票读法）；limit 翻页靠 cursor', async () => {
        expect((await fn.onRequestGet(get('', ADMIN))).status).toBe(400);
        const p1 = await json(await fn.onRequestGet(get(`rev=${REV}&limit=1`, ADMIN)));
        expect(p1.items).toHaveLength(1);
        expect(p1.hasMore).toBe(true);
        const p2 = await json(await fn.onRequestGet(get(`rev=${REV}&limit=1&cursor=${encodeURIComponent(p1.cursor)}`, ADMIN)));
        expect(p2.items).toHaveLength(1);
        expect(p2.items[0].a).not.toBe(p1.items[0].a);
    });
});

describe('按条目记票（待审条目化）', () => {
    const ITEM = 'pi_0123456789ab';
    it('叠格格号（char v0.8 的 .1–.9 后缀）：照常收，一格一条目一票；后缀不合法的拒', async () => {
        const r1 = await fn.onRequestPost(post({ ...base, a: '27:7:5.1', choice: 'char', char: '十' }));
        expect(r1.status).toBe(200);
        const r2 = await fn.onRequestPost(post({ ...base, a: '27:7:5a.2', choice: 'char', char: '五' }));
        expect(r2.status).toBe(200);
        expect(crKeys()).toHaveLength(2);
        expect(crKeys().map((k) => JSON.parse(store.get(k)!).a).sort()).toEqual(['27:7:5.1', '27:7:5a.2']);
        for (const a of ['27:7:5.0', '27:7:5.10', '27:7:5.', '27:7:5.1.2']) {
            const r = await fn.onRequestPost(post({ ...base, a, choice: 'char', char: '十' }));
            expect(r.status).toBe(400);
        }
    });

    it('带 item／ver：key 是 cr:i:<book>:<item>:<voter>，记录带 item、ver；格号变了同一人覆盖同一票；旧页面带的 rev 忽略、不存', async () => {
        expect((await fn.onRequestPost(post({ ...base, rev: 'vol01-r1', item: ITEM, ver: 3, choice: 'char', char: '于' }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ ...base, rev: 'vol01-r2', a: '12:3:9', item: ITEM, ver: 4, choice: 'unsure' }))).status).toBe(200);
        const keys = crKeys();
        expect(keys).toHaveLength(1);
        expect(keys[0]).toMatch(new RegExp(`^cr:i:d59f2870u874:${ITEM}:[0-9a-f]{16}$`));
        expect(JSON.parse(store.get(keys[0])!)).toMatchObject({ item: ITEM, ver: 4, choice: 'unsure', a: '12:3:9' });
        expect(JSON.parse(store.get(keys[0])!).rev).toBeUndefined();
    });
    it('坏 item／ver 400；不带 item 一律拒（不再有按 rev 记的路径）；a 可以不带', async () => {
        expect((await fn.onRequestPost(post({ ...base, item: 'pi_xyz', choice: 'unsure' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...base, item: ITEM, ver: 0, choice: 'unsure' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...base, item: undefined, choice: 'unsure' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ book: base.book, vol: base.vol, aid: base.aid, item: ITEM, choice: 'unsure' }))).status).toBe(200);
        expect(crKeys()[0]).toMatch(/^cr:i:/);
    });
    it('管理读 ?items=1&book= 按 cr:i:<book>: 前缀列；缺 book 400', async () => {
        // 12-13 起新票存 text_decision（不进 web_inbox）；这里只读得到 web_inbox 里还没迁走的旧按条目票
        const key = `cr:i:d59f2870u874:${ITEM}:aaaaaaaaaaaaaaaa`;
        const value = { v: 1, book: 'd59f2870u874', vol: '001', a: '12:3:7', item: ITEM, choice: 'unsure', voter: 'aaaaaaaaaaaaaaaa', ts: Date.now() };
        inbox.rows.set(`cellreview\u0000${key}`, { kind: 'cellreview', key, value, ts: value.ts, seq: 2000 });
        seedLegacy(REV, '12:3:7');
        const body = await json(await fn.onRequestGet(get('items=1&book=d59f2870u874', ADMIN)));
        expect(body.items.map((i: { item: string }) => i.item)).toEqual([ITEM]);
        expect(inboxGets().pop()!.searchParams.get('prefix')).toBe('cr:i:d59f2870u874:');
        expect((await fn.onRequestGet(get('items=1', ADMIN))).status).toBe(400);
    });
});

describe('普通精校票存 text_decision（12-13）', () => {
    const ITEM = 'pi_0123456789ab';
    it('POST 走 Worker /v1/web/vote（整张票，含 role、voter、ts），不写 web_inbox；放行错判／参校复核等别的票种仍写 web_inbox', async () => {
        const res = await fn.onRequestPost(post({ ...base, item: ITEM, choice: 'char', char: '于', u: 969 }));
        expect(res.status).toBe(200);
        expect(inbox.ballots).toHaveLength(1);
        expect(inbox.ballots[0].vote).toMatchObject({ book: 'd59f2870u874', vol: '001', item: ITEM, choice: 'char', char: '于', u: 969, role: 'anon' });
        expect(typeof inbox.ballots[0].vote.voter).toBe('string');
        expect(typeof inbox.ballots[0].vote.ts).toBe('number');
        expect(inbox.calls.filter((c: { method: string; url: string }) => c.method === 'POST' && c.url.endsWith('/v1/web/inbox'))).toHaveLength(0);
        expect(crKeys()).toEqual([inbox.ballots[0].key]);
        const rw = await fn.onRequestPost(post({ ...base, item: undefined, kind: 'released_wrong', u: 969, choice: 'char', char: '于' }));
        expect(rw.status).toBe(400); // 放行错判 12-15 下线
        expect(inbox.calls.filter((c: { method: string; url: string }) => c.method === 'POST' && c.url.endsWith('/v1/web/inbox'))).toHaveLength(0);
        expect(inbox.ballots).toHaveLength(1);
    });
    it('Worker 写不成回 500（读者端会排队重试）', async () => {
        const real = g.fetch as typeof fetch;
        g.fetch = async () => new Response('{}', { status: 503 });
        try {
            const res = await fn.onRequestPost(post({ ...base, item: ITEM, choice: 'unsure' }));
            expect(res.status).toBe(500);
        } finally { g.fetch = real; }
    });
});

describe('点选时刻 t、cands_shown、web_ver（12-22，以时间最新的人裁为准）', () => {
    const ITEM = 'pi_0123456789ab';
    const sent = async (extra: Record<string, unknown>) => {
        const res = await fn.onRequestPost(post({ ...base, item: ITEM, choice: 'char', char: '于', u: 969, ...extra }));
        expect(res.status).toBe(200);
        return inbox.ballots[inbox.ballots.length - 1].vote;
    };
    it('t 在合理范围：t_client 原样留，t＝点选时刻，ts＝收到时刻，t 不晚于 ts', async () => {
        const tc = Date.now() - 90_000;
        const v = await sent({ t: tc });
        expect(v.t_client).toBe(tc);
        expect(v.t).toBe(tc);
        expect(v.ts).toBeGreaterThanOrEqual(v.t);
        expect(v.t_clamped).toBeUndefined();
    });
    it('客户端钟快（t 比服务器收到时刻晚）：t 压回收到时刻，t_clamped=true，t_client 留原值', async () => {
        const tc = Date.now() + 3_600_000;
        const v = await sent({ t: tc });
        expect(v.t_client).toBe(tc);
        expect(v.t).toBe(v.ts);
        expect(v.t_clamped).toBe(true);
    });
    it('t 比收到时刻早过 7 天、或不是毫秒整数：不带 t（下游用 ts），票照收', async () => {
        for (const t of [Date.now() - 8 * 24 * 3600 * 1000, 12345, 'now', 1.5e12 + 0.5, null]) {
            const v = await sent({ t });
            expect(v.t).toBeUndefined();
            expect(v.ts).toEqual(expect.any(Number));
        }
    });
    it('旧页面不带 t、cands_shown、web_ver：照常收，也不凭空多出这些键', async () => {
        const v = await sent({});
        for (const k of ['t', 't_client', 'cands_shown', 'web_ver', 't_clamped']) expect(v[k]).toBeUndefined();
    });
    it('cands_shown（≤8 字、无空白）与 web_ver（字母数字._-、≤40）原样记；格式不对丢掉不拒票', async () => {
        const ok = await sent({ cands_shown: '於于扵', web_ver: 'a1b2c3d4e5f6' });
        expect(ok.cands_shown).toBe('於于扵');
        expect(ok.web_ver).toBe('a1b2c3d4e5f6');
        const bad = await sent({ cands_shown: '一二三四五六七八九', web_ver: 'has space' });
        expect(bad.cands_shown).toBeUndefined();
        expect(bad.web_ver).toBeUndefined();
        const sp = await sent({ cands_shown: '於 于' });
        expect(sp.cands_shown).toBeUndefined();
    });
    it('effectiveClickTime：边界', () => {
        const now = 1_800_000_000_000;
        expect(fn.effectiveClickTime(now - 1000, now)).toEqual({ t: now - 1000, clamped: false });
        expect(fn.effectiveClickTime(now + 1, now)).toEqual({ t: now, clamped: true });
        expect(fn.effectiveClickTime(now - fn.T_MAX_AGE_MS, now)).toEqual({ t: now - fn.T_MAX_AGE_MS, clamped: false });
        expect(fn.effectiveClickTime(now - fn.T_MAX_AGE_MS - 1, now)).toBeNull();
        expect(fn.effectiveClickTime(undefined, now)).toBeNull();
    });
});

describe('限速', () => {
    it('同 IP 超过窗口上限回 429＋Retry-After；换 IP 不受影响；取不到 IP 不限速', async () => {
        for (let i = 0; i < 120; i += 1) {
            const res = await fn.onRequestPost(post({ ...base, a: `1:1:${i + 1}`, choice: 'unsure' }));
            expect(res.status).toBe(200);
        }
        const over = await fn.onRequestPost(post({ ...base, a: '2:2:2', choice: 'unsure' }));
        expect(over.status).toBe(429);
        expect(Number(over.headers.get('Retry-After'))).toBeGreaterThan(0);
        const other = await fn.onRequestPost(post({ ...base, a: '2:2:3', choice: 'unsure' }, '9.9.9.9'));
        expect(other.status).toBe(200);
        const noIp = await fn.onRequestPost(post({ ...base, a: '2:2:4', choice: 'unsure' }, null));
        expect(noIp.status).toBe(200);
    });

    it('提交只写 D1 一次，限速计数不进 D1', async () => {
        await fn.onRequestPost(post({ ...base, choice: 'unsure' }));
        expect(inbox.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
        expect(crKeys()).toHaveLength(1);
        expect([...store.keys()].filter((k) => k.startsWith('ratelimit:cr:'))).toHaveLength(0);
    });
});

describe('批量提交 votes（同字归并整组确认，12-22）', () => {
    const vote = (n: number, extra: Record<string, unknown> = {}) => ({ book: 'd59f2870u874', vol: 'vol01', a: `3:1:${n}`, item: `pi_${String(n).padStart(12, '0')}`, choice: 'char', char: '曰', t: Date.now() - 1000, via: 'group', ...extra });
    const postBatch = (body: unknown, ip: string | null = '1.2.3.4') => {
        const request = new Request('https://x/api/cellreview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (ip !== null) (request as unknown as { eo: unknown }).eo = { clientIp: ip };
        return { request };
    };
    const AID = 'aid_abcdefgh1234';

    it('一个请求交多票：每票各写一行（同一个 voter、各自 ts／t／via），逐票回结果', async () => {
        const res = await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1), vote(2), vote(3, { cands_shown: '曰日' })] }));
        expect(res.status).toBe(200);
        const j = await json(res);
        expect(j).toEqual({ success: true, results: [{ ok: true }, { ok: true }, { ok: true }] });
        expect(inbox.ballots).toHaveLength(3);
        expect(new Set(inbox.ballots.map(b => b.vote.voter)).size).toBe(1);
        // 有可信点选时刻的票：ts＝点选时刻 t（同一张票重发＝同一个票 id，不多出行）
        expect(inbox.ballots.every(b => b.vote.ts === b.vote.t)).toBe(true);
        expect(inbox.ballots.every(b => b.vote.via === 'group' && b.vote.role === 'anon' && typeof b.vote.t === 'number')).toBe(true);
        expect(inbox.ballots.map(b => b.vote.item).sort()).toEqual(['pi_000000000001', 'pi_000000000002', 'pi_000000000003']);
    });

    it('没有点选时刻的票（老前端）：ts 取收到时刻＋下标，各票错开不撞', async () => {
        const res = await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1, { t: undefined }), vote(2, { t: undefined }), vote(3, { t: undefined })] }));
        expect((await json(res)).success).toBe(true);
        expect(new Set(inbox.ballots.map(b => b.vote.ts)).size).toBe(3);
    });

    it('同一批原样重发（点选时刻不变）：票 id 相同，不多出行', async () => {
        const votes = [vote(1), vote(2), vote(3)];
        await fn.onRequestPost(postBatch({ aid: AID, votes }));
        await new Promise(r => setTimeout(r, 5));
        await fn.onRequestPost(postBatch({ aid: AID, votes }));
        const ids = inbox.ballots.map(b => `${b.vote.item}~${b.vote.ts}`);
        expect(ids).toHaveLength(6);
        expect(new Set(ids).size).toBe(3);
    });

    it('批量不收切分调整 seg（逐格卡才有编辑）', async () => {
        const res = await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1), vote(2, { seg: { v: 1 } })] }));
        const j = await json(res);
        expect(j.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false]);
        expect(j.results[1].error).toMatch(/seg/);
    });

    it('某票校验不过只影响它自己；顶层 aid 代每票的 aid；via 只认 group', async () => {
        const res = await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1), vote(2, { item: 'bad' }), vote(3, { via: 'other' })] }));
        const j = await json(res);
        expect(j.success).toBe(false);
        expect(j.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false, true]);
        expect(j.results[1].error).toMatch(/item/);
        expect(inbox.ballots).toHaveLength(2);
        expect(inbox.ballots.find(b => b.vote.item === 'pi_000000000003')!.vote.via).toBeUndefined();
    });

    it('字对整簇票：via=pair 带簇键、展示数、展示的格；格式不对的簇字段丢掉不拒票', async () => {
        const res = await fn.onRequestPost(postBatch({ aid: AID, votes: [
            vote(1, { via: 'pair', grp: '蘇蓆', grp_n: 3, grp_shown: '3:1:1,3:1:2,3:1:3' }),
            vote(2, { via: 'pair', grp: '蘇蓆蘓', grp_n: 0, grp_shown: 'a b' }),
            vote(3, { via: 'group', grp: '蘇蓆', grp_n: 3 })] }));
        expect((await json(res)).success).toBe(true);
        const v = (n: number) => inbox.ballots.find(b => b.vote.item === `pi_${String(n).padStart(12, '0')}`)!.vote;
        expect(v(1)).toMatchObject({ via: 'pair', grp: '蘇蓆', grp_n: 3, grp_shown: '3:1:1,3:1:2,3:1:3' });
        expect(v(2).via).toBe('pair'); expect(v(2).grp).toBeUndefined(); expect(v(2).grp_n).toBeUndefined(); expect(v(2).grp_shown).toBeUndefined();
        expect(v(3)).toMatchObject({ via: 'group', grp: '蘇蓆', grp_n: 3 });   // 12-24 同字逐图确认组：via=group 带 grp 照记录
    });

    it('撤销整簇票：via=pair_undo（unsure）带簇信息照收', async () => {
        const res = await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1, { via: 'pair_undo', choice: 'unsure', char: undefined, note: '撤销整簇点选', grp: '蘇蓆', grp_n: 2, grp_shown: '1:1:1,2:1:1' })] }));
        expect((await json(res)).success).toBe(true);
        expect(inbox.ballots[0].vote).toMatchObject({ via: 'pair_undo', choice: 'unsure', grp: '蘇蓆', grp_n: 2 });
    });

    it('票数 0 或超过上限、补描述等特殊票、aid 不一致：拒', async () => {
        expect((await fn.onRequestPost(postBatch({ aid: AID, votes: [] }))).status).toBe(400);
        expect((await fn.onRequestPost(postBatch({ aid: AID, votes: Array.from({ length: 9 }, (_, i) => vote(i + 1)) }))).status).toBe(400);   // 12-24：一请求写超过 8 票会 524，服务端只收 8 票内
        expect(inbox.ballots).toHaveLength(0);
        const j = await json(await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1), vote(2, { kind: 'unk_desc', u: 5 }), vote(3, { aid: 'aid_otherother9' })] })));
        expect(j.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false, false]);
        expect(inbox.ballots).toHaveLength(1);
    });

    it('限速按票数计：一批 N 票占 N 个名额；超了整批回 429、一票不写', async () => {
        for (let k = 0; k < 15; k += 1) {
            const r = await fn.onRequestPost(postBatch({ aid: AID, votes: Array.from({ length: 8 }, (_, i) => vote(i + 1 + k * 8)) }));
            expect(r.status).toBe(200);
        }
        expect(inbox.ballots).toHaveLength(120);
        const over = await fn.onRequestPost(postBatch({ aid: AID, votes: Array.from({ length: 8 }, (_, i) => vote(i + 1)) }));
        expect(over.status).toBe(429);
        expect(inbox.ballots).toHaveLength(120);
    });

    it('Worker 写某票失败：那票回错、别的照常', async () => {
        const real = g.fetch as typeof fetch;
        g.fetch = (async (url: unknown, init?: RequestInit) => {
            if (String(url).endsWith('/v1/web/vote') && JSON.parse(String(init?.body)).vote.item === 'pi_000000000002') return new Response('{}', { status: 503 });
            return real(url as never, init);
        }) as typeof fetch;
        try {
            const j = await json(await fn.onRequestPost(postBatch({ aid: AID, votes: [vote(1), vote(2), vote(3)] })));
            expect(j.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false, true]);
            expect(j.success).toBe(false);
        } finally { g.fetch = real; }
    });
});

describe('OPTIONS', () => {
    it('204 且允许 GET／POST', () => {
        const res = fn.onRequestOptions({ request: new Request('https://x/api/cellreview', { method: 'OPTIONS', headers: { origin: 'https://kaiyuanguji.com' } }) });
        expect(res.status).toBe(204);
        expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    });
});

describe('补描述（kind=unk_desc，GM4 PUA 流程）', () => {
    const ud = { ...base, kind: 'unk_desc', item: undefined, u: 12862 };
    const udKeys = () => [...store.keys()].filter((k) => k.startsWith('ud:'));
    it('unrec 带描述：不要 item，键 ud:<书>:<册>:<u>:<voter>，同人同格覆盖', async () => {
        const r1 = await fn.onRequestPost(post({ ...ud, choice: 'unrec', unk: ' 左王右旦 ' }));
        expect(r1.status).toBe(200);
        expect(udKeys()).toHaveLength(1);
        expect(udKeys()[0]).toMatch(/^ud:d59f2870u874:001:12862:[0-9a-f]{16}$/);
        expect(JSON.parse(store.get(udKeys()[0])!)).toMatchObject({ kind: 'unk_desc', choice: 'unrec', unk: '左王右旦', u: 12862, a: '12:3:7' });
        await fn.onRequestPost(post({ ...ud, choice: 'figure', alt: '印章' }));
        expect(udKeys()).toHaveLength(1);
        expect(JSON.parse(store.get(udKeys()[0])!)).toMatchObject({ choice: 'figure', alt: '印章' });
        expect(crKeys()).toHaveLength(0);
    });
    it('damaged（阙文）可收；char／none 不收；缺 u 或 a 不收；带 item 不收', async () => {
        expect((await fn.onRequestPost(post({ ...ud, choice: 'damaged' }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ ...ud, choice: 'char', char: '于' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...ud, choice: 'unsure' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...ud, u: undefined, choice: 'unrec' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...ud, a: undefined, choice: 'unrec' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...ud, item: itemFor('12:3:7'), choice: 'unrec' }))).status).toBe(400);
    });
});
