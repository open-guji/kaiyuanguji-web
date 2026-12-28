/**
 * @jest-environment node
 *
 * GUJI-561：/api/charfix。校验（new_char 单字／组字式）、同来源覆盖、管理读按前缀、公开读被拒、限速（独立前缀）、专名意见。
 */

const g = globalThis as unknown as Record<string, unknown>;

import { installFakeInbox } from '../__fixtures__/fakeInbox';
const inbox = installFakeInbox(g);
const store = inbox.store;
const rl = new Map<string, string>();
const getPrefixes = () => inbox.calls.filter((c) => c.method === 'GET').map((c) => new URL(c.url).searchParams.get('prefix'));
const kv = {
    async get(k: string) { const v = rl.get(k); return v ? JSON.parse(v) : null; },
    async put(k: string, v: string) { rl.set(k, v); },
};

const fix = { book_id: 'd59f2870u874', volume: '002', text_version: '1.0.0', cell_id: '4:3:8a', old_char: '於', new_char: '于', basis: '宋本作于', aid: 'aid_abcdefgh1234' };
const ent = {
    kind: 'entity', book_id: 'd59f2870u874', volume: '002', chapter: '002', entity_id: 'e01384', entity_version: '1.8.12',
    anchor: { start: '4:3:8', end: '4:3:9' }, text: '紀昀', note: '應作紀曉嵐', aid: 'aid_abcdefgh1234',
};

function post(body: unknown, ip: string | null = '1.2.3.4') {
    const request = new Request('https://x/api/charfix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (ip !== null) (request as unknown as { eo: unknown }).eo = { clientIp: ip };
    return { request };
}
function get(qs: string, headers: Record<string, string> = {}) {
    return { request: new Request(`https://x/api/charfix?${qs}`, { headers }) };
}
const ADMIN = { Authorization: 'Bearer right' };
const keysOf = (p: string) => [...store.keys()].filter((k) => k.startsWith(p));
async function json(res: Response) {
    return JSON.parse(await res.text());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
beforeAll(async () => {
    g.FEEDBACK_KV = kv;
    fn = await import('../../../../edge-functions/api/charfix.js');
});
beforeEach(() => { inbox.reset(); inbox.install(); rl.clear(); g.FEEDBACK_ADMIN_TOKEN = 'right'; });
afterEach(() => { delete g.FEEDBACK_ADMIN_TOKEN; });
afterAll(() => inbox.restore());

describe('改字 POST', () => {
    it('写入 cf:<book>:<volume>:<text_version>:<cell_id>:<voter>，值不含 aid 与 IP，不带 mismatch', async () => {
        const res = await fn.onRequestPost(post(fix));
        expect(res.status).toBe(200);
        const keys = keysOf('cf:');
        expect(keys).toHaveLength(1);
        expect(keys[0]).toMatch(/^cf:d59f2870u874:002:1\.0\.0:4:3:8a:[0-9a-f]{16}$/);
        const rec = JSON.parse(store.get(keys[0])!);
        expect(rec).toMatchObject({ v: 1, kind: 'char', cell_id: '4:3:8a', old_char: '於', new_char: '于', basis: '宋本作于', entity_ids: [] });
        expect(rec).not.toHaveProperty('mismatch');
        expect(JSON.stringify(rec)).not.toContain('aid_abcdefgh1234');
        expect(JSON.stringify(rec)).not.toContain('1.2.3.4');
    });

    it('同来源对同一格再提：覆盖；换格或换来源：新增', async () => {
        await fn.onRequestPost(post(fix));
        await fn.onRequestPost(post({ ...fix, new_char: '乎' }));
        expect(keysOf('cf:')).toHaveLength(1);
        expect(JSON.parse(store.get(keysOf('cf:')[0])!).new_char).toBe('乎');
        await fn.onRequestPost(post({ ...fix, cell_id: '4:3:9' }));
        expect(keysOf('cf:')).toHaveLength(2);
        await fn.onRequestPost(post(fix, '5.6.7.8'));
        expect(keysOf('cf:')).toHaveLength(3);
    });

    it('new_char：单字（含扩展区）与 {{组字式}} 收，其余拒', async () => {
        for (const ok of ['于', '𠀀', '{{⿰虫斤}}', '{{虫+斤}}']) {
            const res = await fn.onRequestPost(post({ ...fix, cell_id: '1:1:1', new_char: ok }));
            expect(res.status).toBe(200);
        }
        for (const bad of ['', '于乎', ' ', '{{}}', '{{ 虫 }}', '{于}', '{{a}', 'ab', 5, null, '​', '{{' + 'x'.repeat(31) + '}}']) {
            const res = await fn.onRequestPost(post({ ...fix, new_char: bad }));
            expect(res.status).toBe(400);
        }
    });

    it('必填与格式：缺 book_id／volume／text_version／cell_id／new_char，或坐标非法都 400；建议字等于原字也拒', async () => {
        for (const k of ['book_id', 'volume', 'text_version', 'cell_id', 'new_char', 'aid']) {
            const b = { ...fix } as Record<string, unknown>;
            delete b[k];
            expect((await fn.onRequestPost(post(b))).status).toBe(400);
        }
        expect((await fn.onRequestPost(post({ ...fix, cell_id: '4:3' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...fix, cell_id: '4:3:8c' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...fix, new_char: fix.old_char }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...fix, basis: 'x'.repeat(501) }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...fix, kind: 'other' }))).status).toBe(400);
        expect(keysOf('cf:')).toHaveLength(0);
    });

    it('表格短行的 7 位列号也收（guji-format spec/12），8 位不收', async () => {
        expect((await fn.onRequestPost(post({ ...fix, cell_id: '111:1010101:4' }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ ...fix, cell_id: '111:10101011:4' }))).status).toBe(400);
    });

    it('GUJI-737「这是图形，不是字」：figure=true 不要 new_char，记 □ 与 figure、alt；alt 超长 400；原字是 □ 也能交', async () => {
        const { new_char: _n, ...noNew } = fix;
        const res = await fn.onRequestPost(post({ ...noNew, figure: true, alt: '圈中一点' }));
        expect(res.status).toBe(200);
        const rec = JSON.parse(store.get(keysOf('cf:')[0])!);
        expect(rec).toMatchObject({ new_char: '□', figure: true, alt: '圈中一点' });
        expect((await fn.onRequestPost(post({ ...noNew, cell_id: '1:1:1', figure: true, old_char: '□' }))).status).toBe(200);
        expect(JSON.parse(store.get(keysOf('cf:d59f2870u874:002:1.0.0:1:1:1')[0])!)).not.toHaveProperty('alt');
        expect((await fn.onRequestPost(post({ ...noNew, cell_id: '1:1:2', figure: true, alt: 'x'.repeat(61) }))).status).toBe(400);
        // figure 不是 true（如字符串）照普通改字处理：缺 new_char 就拒
        expect((await fn.onRequestPost(post({ ...noNew, cell_id: '1:1:3', figure: 'yes' }))).status).toBe(400);
        // 普通改字不带 figure／alt
        await fn.onRequestPost(post({ ...fix, cell_id: '1:1:4', alt: '无用' }));
        const plain = JSON.parse(store.get(keysOf('cf:d59f2870u874:002:1.0.0:1:1:4')[0])!);
        expect(plain).not.toHaveProperty('figure');
        expect(plain).not.toHaveProperty('alt');
    });

    it('old_char 可缺；entity_ids 去重，非法则拒', async () => {
        const { old_char: _o, ...noOld } = fix;
        expect((await fn.onRequestPost(post(noOld))).status).toBe(200);
        const res = await fn.onRequestPost(post({ ...fix, cell_id: '2:2:2', entity_ids: ['e00001', 'e00001', 'e00002'] }));
        expect(res.status).toBe(200);
        const rec = JSON.parse(store.get(keysOf('cf:').find((k) => k.includes(':2:2:2:'))!)!);
        expect(rec.entity_ids).toEqual(['e00001', 'e00002']);
        expect((await fn.onRequestPost(post({ ...fix, entity_ids: ['hixhd'] }))).status).toBe(400);
    });

    it('限速：每 IP 每 10 分钟 30 次，第 31 次 429；不占精校的 cellreview 名额', async () => {
        for (let i = 0; i < 30; i++) expect((await fn.onRequestPost(post({ ...fix, cell_id: `1:1:${i + 1}` }))).status).toBe(200);
        const res = await fn.onRequestPost(post(fix));
        expect(res.status).toBe(429);
        expect(res.headers.get('Retry-After')).toBeTruthy();
        expect([...rl.keys()].some((k) => k.startsWith('ratelimit:cf:'))).toBe(true);
        expect([...rl.keys()].some((k) => k.startsWith('ratelimit:cr:'))).toBe(false);
    });
});

describe('叠格格号（char v0.8 的 .n 后缀）', () => {
    it('改字 POST 认 cell_id 带 .1–.9；不合法的 400', async () => {
        expect((await fn.onRequestPost(post({ ...fix, cell_id: '27:7:5.1', old_char: '士', new_char: '十' }))).status).toBe(200);
        expect((await fn.onRequestPost(post({ ...fix, cell_id: '27:7:5a.2', old_char: '丑', new_char: '五' }))).status).toBe(200);
        for (const cell_id of ['27:7:5.0', '27:7:5.10', '27:7:5.']) expect((await fn.onRequestPost(post({ ...fix, cell_id }))).status).toBe(400);
    });
});

describe('专名意见 POST（kind=entity）', () => {
    it('写入 ce:<book>:<volume>:<entity_id>:<voter>，存 anchor／text／entity_version；target 单独一栏', async () => {
        const res = await fn.onRequestPost(post({ ...ent, target: { entity_id: 'hixhd3a1b2c' } }));
        expect(res.status).toBe(200);
        const keys = keysOf('ce:');
        expect(keys[0]).toMatch(/^ce:d59f2870u874:002:e01384:[0-9a-f]{16}$/);
        expect(JSON.parse(store.get(keys[0])!)).toMatchObject({
            kind: 'entity', volume: '002', chapter: '002', entity_id: 'e01384', entity_version: '1.8.12', anchor: { start: '4:3:8', end: '4:3:9' },
            text: '紀昀', note: '應作紀曉嵐', target: { entity_id: 'hixhd3a1b2c' },
        });
        // 同来源再提覆盖
        await fn.onRequestPost(post({ ...ent, note: '改了' }));
        expect(keysOf('ce:')).toHaveLength(1);
    });

    it('缺 entity_id／chapter／anchor／text／note／entity_version 或格式不对 400', async () => {
        for (const k of ['entity_id', 'chapter', 'entity_version', 'anchor', 'text', 'note']) {
            const b = { ...ent } as Record<string, unknown>;
            delete b[k];
            expect((await fn.onRequestPost(post(b))).status).toBe(400);
        }
        expect((await fn.onRequestPost(post({ ...ent, entity_id: 'hixhd3a1b2c' }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...ent, anchor: { start: 'x', end: '4:3:9' } }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...ent, target: { entity_id: 'e01384!' } }))).status).toBe(400);
    });

    it('GUJI-592：缺 entity_id／volume／chapter／anchor.start／anchor.end 任一项 400，并指明缺哪项；一条也不写', async () => {
        const cases: Array<[string, (b: Record<string, unknown>) => void, RegExp]> = [
            ['entity_id', (b) => { delete b.entity_id; }, /entity_id/],
            ['entity_id', (b) => { b.entity_id = ''; }, /entity_id/],
            ['volume', (b) => { delete b.volume; }, /缺 volume/],
            ['chapter', (b) => { delete b.chapter; }, /chapter/],
            ['chapter', (b) => { b.chapter = ''; }, /chapter/],
            ['anchor', (b) => { delete b.anchor; }, /anchor/],
            ['anchor.start', (b) => { b.anchor = { end: '4:3:9' }; }, /anchor\.start/],
            ['anchor.end', (b) => { b.anchor = { start: '4:3:8' }; }, /anchor\.end/],
            ['anchor.end', (b) => { b.anchor = { start: '4:3:8', end: '' }; }, /anchor\.end/],
        ];
        for (const [field, mutate, msg] of cases) {
            const b = JSON.parse(JSON.stringify(ent)) as Record<string, unknown>;
            mutate(b);
            const res = await fn.onRequestPost(post(b));
            expect(res.status).toBe(400);
            const out = await json(res);
            expect(out.success).toBe(false);
            expect(out.error).toMatch(msg);
            expect(out.field).toBe(field);
        }
        expect(keysOf('ce:')).toHaveLength(0);
    });

    it('GUJI-592：格式不对也指明是哪项——entity_id 须为册内 e\\d+（不收 hixhd… 正式 id）、锚点须为格位', async () => {
        const bad: Array<[Record<string, unknown>, string]> = [
            [{ entity_id: 'hixhd2h9bne6' }, 'entity_id'],
            [{ entity_id: 'E01384' }, 'entity_id'],
            [{ chapter: '../002' }, 'chapter'],
            [{ chapter: 2 }, 'chapter'],
            [{ anchor: ['4:3:8', '4:3:9'] }, 'anchor'],
            [{ anchor: { start: '4:3', end: '4:3:9' } }, 'anchor.start'],
            [{ anchor: { start: '4:3:8', end: '4:3:9c' } }, 'anchor.end'],
        ];
        for (const [patch, field] of bad) {
            const out = await json(await fn.onRequestPost(post({ ...ent, ...patch })));
            expect(out.field).toBe(field);
        }
        // 夹注格位（带 a／b）收
        expect((await fn.onRequestPost(post({ ...ent, anchor: { start: '4:3:8a', end: '4:3:9a' } }))).status).toBe(200);
        expect(JSON.parse(store.get(keysOf('ce:')[0])!).chapter).toBe('002');
    });
});

describe('GET 管理读', () => {
    beforeEach(async () => {
        await fn.onRequestPost(post(fix));
        await fn.onRequestPost(post({ ...fix, volume: '003', cell_id: '1:1:1' }));
        await fn.onRequestPost(post({ ...fix, text_version: '1.0.1', cell_id: '1:1:2' }));
        await fn.onRequestPost(post(ent));
    });

    it('没凭证 401，错 token 401，不返回任何记录', async () => {
        const r1 = await fn.onRequestGet(get('book=d59f2870u874'));
        expect(r1.status).toBe(401);
        expect(await r1.text()).not.toContain('于');
        expect((await fn.onRequestGet(get('book=d59f2870u874', { Authorization: 'Bearer wrong' }))).status).toBe(401);
    });

    it('按 book／volume／text_version 前缀列，不全库 list；kind=entity 另列', async () => {
        const all = await json(await fn.onRequestGet(get('book=d59f2870u874', ADMIN)));
        expect(all.items).toHaveLength(3);
        expect(getPrefixes()[0]).toBe('cf:d59f2870u874:');
        const v2 = await json(await fn.onRequestGet(get('book=d59f2870u874&volume=002', ADMIN)));
        expect(v2.items).toHaveLength(2);
        const v2v = await json(await fn.onRequestGet(get('book=d59f2870u874&volume=002&text_version=1.0.0', ADMIN)));
        expect(v2v.items).toHaveLength(1);
        expect(getPrefixes().slice(-1)[0]).toBe('cf:d59f2870u874:002:1.0.0:');
        const es = await json(await fn.onRequestGet(get('book=d59f2870u874&kind=entity', ADMIN)));
        expect(es.items).toHaveLength(1);
        expect(es.items[0].entity_id).toBe('e01384');
    });

    it('book 必填；text_version 须与 volume 同用；kind 无效 400；响应不缓存', async () => {
        expect((await fn.onRequestGet(get('volume=002', ADMIN))).status).toBe(400);
        expect((await fn.onRequestGet(get('book=d59f2870u874&text_version=1.0.0', ADMIN))).status).toBe(400);
        expect((await fn.onRequestGet(get('book=d59f2870u874&kind=x', ADMIN))).status).toBe(400);
        const ok = await fn.onRequestGet(get('book=d59f2870u874', ADMIN));
        expect(ok.headers.get('Cache-Control')).toBe('no-store');
    });
});

describe('一段有问题 POST／GET（kind=span）', () => {
    const span = {
        kind: 'span', book_id: 'd59f2870u874', volume: '002', text_version: '1.0.1', start: '4:3:8', end: '4:3:10a', sub: 'missing',
        old_text: '全總目', new_text: '全書總目', note: '漏「書」字', aid: 'aid_abcdefgh1234',
    };

    it('写入 cs:<book>:<volume>:<text_version>:<start>-<end>:<sub>:<voter>，值不含 aid 与 IP', async () => {
        const res = await fn.onRequestPost(post(span));
        expect(res.status).toBe(200);
        const keys = keysOf('cs:');
        expect(keys).toHaveLength(1);
        expect(keys[0]).toMatch(/^cs:d59f2870u874:002:1\.0\.1:4:3:8-4:3:10a:missing:[0-9a-f]{16}$/);
        const rec = JSON.parse(store.get(keys[0])!);
        expect(rec).toMatchObject({ v: 1, kind: 'span', start: '4:3:8', end: '4:3:10a', sub: 'missing', old_text: '全總目', new_text: '全書總目', note: '漏「書」字' });
        expect(JSON.stringify(rec)).not.toContain('aid_abcdefgh1234');
        // 同来源同段同类覆盖；换类新增
        await fn.onRequestPost(post({ ...span, note: '改了' }));
        expect(keysOf('cs:')).toHaveLength(1);
        await fn.onRequestPost(post({ ...span, sub: 'punct', new_text: '' }));
        expect(keysOf('cs:')).toHaveLength(2);
    });

    it('应作与说明至少一项；应作不能等于原文；类别、格位、版本不合法都 400，并给出 field', async () => {
        const bad = async (b: Record<string, unknown>, field?: string) => {
            const res = await fn.onRequestPost(post(b));
            expect(res.status).toBe(400);
            if (field) expect((await json(res)).field).toBe(field);
        };
        await bad({ ...span, new_text: '', note: '' }, 'note');
        await bad({ ...span, new_text: '全總目' }, 'new_text');
        await bad({ ...span, sub: 'x' }, 'sub');
        await bad({ ...span, sub: '__proto__' }, 'sub');
        await bad({ ...span, start: '4:3' }, 'start');
        await bad({ ...span, end: '4:3:8c' }, 'end');
        await bad({ ...span, text_version: '' }, 'text_version');
        await bad({ ...span, new_text: 'x'.repeat(65) }, 'new_text');
        await bad({ ...span, note: 'x'.repeat(501) }, 'note');
        expect(keysOf('cs:')).toHaveLength(0);
        // 只填说明、不填应作可以
        expect((await fn.onRequestPost(post({ ...span, new_text: undefined }))).status).toBe(200);
    });

    it('管理读 kind=span 按 cs: 前缀列，可带 volume／text_version；kind=__proto__ 拒', async () => {
        await fn.onRequestPost(post(span));
        await fn.onRequestPost(post(fix));
        const r = await json(await fn.onRequestGet(get('book=d59f2870u874&kind=span&volume=002&text_version=1.0.1', ADMIN)));
        expect(r.items).toHaveLength(1);
        expect(getPrefixes().slice(-1)[0]).toBe('cs:d59f2870u874:002:1.0.1:');
        expect((await fn.onRequestGet(get('book=d59f2870u874&kind=__proto__', ADMIN))).status).toBe(400);
        expect((await fn.onRequestGet(get('book=d59f2870u874&kind=entity&volume=002&text_version=1.0.1', ADMIN))).status).toBe(400);
    });
});

describe('isNewChar', () => {
    it('导出供前端同口径校验', () => {
        expect(fn.isNewChar('于')).toBe(true);
        expect(fn.isNewChar('{{⿰虫斤}}')).toBe(true);
        expect(fn.isNewChar('于乎')).toBe(false);
    });
});

describe('编辑正文 POST（kind=edit）', () => {
    const edit = {
        kind: 'edit', book_id: 'd59f2870u874', volume: '002', text_version: '1.0.0', punct_version: '1.2.3', aid: 'aid_abcdefgh1234',
        items: [
            { kind: 'char', cell_id: '4:3:8', u: 108, old_char: '說', new_char: '悅' },
            { kind: 'span', sub: 'missing', start: '4:3:9', end: '4:3:9', u_start: 109, u_end: 109, old_text: '說', new_text: '說樂' },
            { kind: 'span', sub: 'extra', start: '4:3:4', end: '4:3:4', old_text: '而', new_text: '' },
            { kind: 'span', sub: 'punct', start: '4:3:7', end: '4:3:8', old_text: '之，不', new_text: '之。不' },
        ],
    };

    it('逐条落成 cf:／cs: 记录，共用一个 edit 编号；标点线带 punct_version，文本线不带', async () => {
        const res = await fn.onRequestPost(post(edit));
        expect(res.status).toBe(200);
        const out = await json(res);
        expect(out).toMatchObject({ success: true, count: 4 });
        expect(out.edit).toMatch(/^ed[0-9a-z]+$/);
        expect(keysOf('cf:')).toHaveLength(1);
        expect(keysOf('cs:')).toHaveLength(3);
        const recs = [...keysOf('cf:'), ...keysOf('cs:')].map((k) => JSON.parse(store.get(k)!));
        for (const r of recs) {
            expect(r).toMatchObject({ v: 1, via: 'edit', edit: out.edit, text_version: '1.0.0' });
            expect(JSON.stringify(r)).not.toContain('aid_abcdefgh1234');
        }
        const punct = recs.find((r) => r.sub === 'punct');
        expect(punct.punct_version).toBe('1.2.3');
        expect(recs.find((r) => r.sub === 'missing')).not.toHaveProperty('punct_version');
        expect(recs.find((r) => r.sub === 'extra')).toMatchObject({ old_text: '而', new_text: '', note: '' });
        expect(recs.find((r) => r.kind === 'char')).toMatchObject({ cell_id: '4:3:8', u: 108, new_char: '悅' });
        // 一次请求写完（Worker 一次收 100 条）
        expect(inbox.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    });

    it('有一条不合格整批不收，报第几处', async () => {
        const bad = { ...edit, items: [...edit.items, { kind: 'span', sub: 'wrong', start: 'x', end: '4:3:1', old_text: 'a', new_text: 'b' }] };
        const res = await fn.onRequestPost(post(bad));
        expect(res.status).toBe(400);
        const out = await json(res);
        expect(out.error).toMatch(/^第 5 处/);
        expect(out.index).toBe(4);
        expect(store.size).toBe(0);
    });

    it('items 为空、超过上限、kind 不认识：拒', async () => {
        expect((await fn.onRequestPost(post({ ...edit, items: [] }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...edit, items: Array(201).fill(edit.items[0]) }))).status).toBe(400);
        expect((await fn.onRequestPost(post({ ...edit, items: [{ kind: 'entity' }] }))).status).toBe(400);
    });

    it('编辑正文一处可到 200 字；普通「这段有问题」仍限 64 字', async () => {
        const long = '甲'.repeat(150);
        const res = await fn.onRequestPost(post({ ...edit, items: [{ kind: 'span', sub: 'extra', start: '4:3:1', end: '5:1:1', old_text: long, new_text: '' }] }));
        expect(res.status).toBe(200);
        const one = { kind: 'span', book_id: 'd59f2870u874', volume: '002', text_version: '1.0.0', start: '4:3:1', end: '5:1:1', sub: 'wrong', old_text: long, new_text: '乙', aid: 'aid_abcdefgh1234' };
        expect((await fn.onRequestPost(post(one))).status).toBe(400);
    });

    it('删字只在编辑正文里可以不带改法与说明', async () => {
        const one = { kind: 'span', book_id: 'd59f2870u874', volume: '002', text_version: '1.0.0', start: '4:3:1', end: '4:3:1', sub: 'extra', old_text: '而', aid: 'aid_abcdefgh1234' };
        expect((await fn.onRequestPost(post(one))).status).toBe(400);
    });

    it('一次编辑占一个限速名额', async () => {
        for (let i = 0; i < 30; i++) expect((await fn.onRequestPost(post(edit))).status).toBe(200);
        expect((await fn.onRequestPost(post(edit))).status).toBe(429);
    });
});

describe('一段有问题：标点类带 punct_version', () => {
    const base = { kind: 'span', book_id: 'd59f2870u874', volume: '002', text_version: '1.0.0', start: '4:3:1', end: '4:3:2', old_text: '之不', new_text: '之。不', aid: 'aid_abcdefgh1234' };
    it('punct 记下，wrong 不记；不合口径拒', async () => {
        await fn.onRequestPost(post({ ...base, sub: 'punct', punct_version: '1.7.24' }));
        await fn.onRequestPost(post({ ...base, sub: 'wrong', punct_version: '1.7.24' }));
        const recs = keysOf('cs:').map((k) => JSON.parse(store.get(k)!));
        expect(recs.find((r) => r.sub === 'punct').punct_version).toBe('1.7.24');
        expect(recs.find((r) => r.sub === 'wrong')).not.toHaveProperty('punct_version');
        expect((await fn.onRequestPost(post({ ...base, sub: 'punct', punct_version: '1 2' }))).status).toBe(400);
    });
});

export {};
