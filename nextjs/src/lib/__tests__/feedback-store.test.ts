/**
 * @jest-environment node
 *
 * 反馈存储层：KV 记录 ↔ feedback 表行的映射、reply／comments 与 discuss_reply 的互转、d1 档的读写删列。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let S: any;
beforeAll(async () => {
    S = await import('../../../../edge-functions/api/feedback-store.js');
});

const ID = 'fb_1795000000000_ab12';
const rec = (o = {}) => ({
    id: ID, type: 'bug', content: '第三页错字', pageUrl: '/read/x', resourceId: 'book1', createdAt: '2026-12-11T08:00:00.000Z', status: 'pending', reply: '站方回复',
    comments: [{ id: 'a', at: 'x', text: 'c' }], contact: 'a@b.cn', member: 'M1234567', ownerHash: 'a1'.repeat(16), category: 'typo', ...o,
});

describe('toFeedbackRow', () => {
    it('字段映射；reply／comments 不进', () => {
        const r = S.toFeedbackRow(rec({ updatedAt: '2026-12-11T09:00:00.000Z', updatedBy: 'x@y.cn', routedIssue: 'GUJI-1', u: 12, test: true }));
        expect(r).toMatchObject({ id: ID, type: 'bug', status: 'pending', content: '第三页错字', page_url: '/read/x', resource_id: 'book1', contact: 'a@b.cn', member: 'M1234567', owner_hash: 'a1'.repeat(16), category: 'typo', visibility: 'public', test: 1, u: 12, routed_issue: 'GUJI-1', updated_by: 'x@y.cn' });
        expect(r.created_ms).toBe(Date.parse('2026-12-11T08:00:00.000Z'));
        expect(r.updated_ms).toBe(Date.parse('2026-12-11T09:00:00.000Z'));
        expect(JSON.stringify(r)).not.toContain('站方回复');
        expect(r).not.toHaveProperty('reply');
        expect(r).not.toHaveProperty('comments');
    });
    it('没有 createdAt 取 id 里的毫秒；不合规的值落 extra 不丢；未知字段进 extra', () => {
        const r = S.toFeedbackRow(rec({ createdAt: undefined, type: '怪', status: '怪', member: 'a-b', duplicateOf: 'zzz', futureField: 7 }));
        expect(r.created_ms).toBe(1795000000000);
        expect(r).toMatchObject({ type: 'other', status: 'pending', member: '', duplicate_of: '' });
        expect(JSON.parse(r.extra)).toEqual({ futureField: 7, type: '怪', status: '怪', member: 'a-b', duplicateOf: 'zzz' });
    });
    it('revisions 存 JSON；visibility hidden 保留', () => {
        const r = S.toFeedbackRow(rec({ visibility: 'hidden', revisions: [{ at: 'x', content: '旧' }] }));
        expect(r.visibility).toBe('hidden');
        expect(JSON.parse(r.revisions)).toEqual([{ at: 'x', content: '旧' }]);
    });
});

const cryptoHex = async (t: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))), (b) => b.toString(16).padStart(2, '0')).join('');

describe('fromFeedbackRow / planReplySync', () => {
    it('往返：记录 → 行 → 记录，字段一致（reply／comments 由 discuss_reply 拼回）', () => {
        const r = rec({ updatedAt: '2026-12-11T09:00:00.000Z', updatedBy: 'x@y.cn', visibility: 'hidden', images: [{ type: 'image/png', size: 3 }], futureField: 7 });
        const item = { ...S.toFeedbackRow(r), images: [{ idx: 0, mime: 'image/png', size: 3 }], test: false };
        const back = S.fromFeedbackRow(item, [
            { id: 'dr_aaaaaaaaaaaa', text: '站方回复', ts: Date.parse('2026-12-11T10:00:00.000Z'), staff: true },
            { id: 'dr_bbbbbbbbbbbb', text: '读者评论', ts: Date.parse('2026-12-11T11:00:00.000Z'), staff: false },
        ]);
        expect(back).toMatchObject({ id: ID, type: 'bug', content: '第三页错字', pageUrl: '/read/x', resourceId: 'book1', status: 'pending', contact: 'a@b.cn', member: 'M1234567', ownerHash: 'a1'.repeat(16), category: 'typo', visibility: 'hidden', updatedBy: 'x@y.cn', futureField: 7, reply: '站方回复' });
        expect(back.createdAt).toBe('2026-12-11T08:00:00.000Z');
        expect(back.images).toEqual([{ type: 'image/png', size: 3 }]);
        expect(back.comments).toEqual([{ id: 'dr_bbbbbbbbbbbb', at: '2026-12-11T11:00:00.000Z', text: '读者评论' }]);
        const none = S.fromFeedbackRow(item, []);
        expect(none.reply).toBe('');
        expect(none).not.toHaveProperty('comments');
    });
    it('planReplySync：新回复＝加站方行；改回复＝改最后一条；清空＝删；评论只加新的（已知 id 不重复）', () => {
        const C = 'c'.repeat(32);
        expect(S.planReplySync(rec({ comments: [] }), [], C).map((o: { op: string; staff?: boolean }) => [o.op, o.staff])).toEqual([['add', true]]);
        const ex = [{ id: 'dr_aaaaaaaaaaaa', text: '站方回复', staff: true, member: 'M7654321' }, { id: 'dr_bbbbbbbbbbbb', text: '旧评论', staff: false }];
        expect(S.planReplySync(rec({ reply: '站方回复', comments: [{ id: 'dr_bbbbbbbbbbbb', at: 'x', text: '旧评论' }] }), ex, C)).toEqual([]);
        expect(S.planReplySync(rec({ reply: '改了', comments: [] }), ex, C)).toEqual([{ op: 'edit', id: 'dr_aaaaaaaaaaaa', text: '改了', member: 'M7654321', cred_hash: C }]);
        expect(S.planReplySync(rec({ reply: '', comments: [] }), ex, C)).toEqual([{ op: 'delete', id: 'dr_aaaaaaaaaaaa', member: 'M7654321', cred_hash: C }]);
        const add = S.planReplySync(rec({ reply: '站方回复', comments: [{ id: 'k1', at: '2026-12-11T08:30:00.000Z', text: '新评论' }] }), ex, C);
        expect(add).toHaveLength(1);
        expect(add[0]).toMatchObject({ op: 'add', ref_kind: 'feedback', ref_id: ID, text: '新评论', cred_hash: 'a1'.repeat(16), ts: Date.parse('2026-12-11T08:30:00.000Z') });
    });
});

function fakeKv() {
    const m = new Map<string, string>();
    return { m, get: jest.fn(async (k: string, t?: string) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)!) : m.get(k)) : null)), put: jest.fn(async (k: string, v: string) => { m.set(k, v); }), delete: jest.fn(async (k: string) => { m.delete(k); }), list: jest.fn(async () => ({ keys: [{ key: 'kv-only' }] })) };
}

/** 内存版 Worker：feedback、feedback_image、discuss_reply 三张表的最小行为 */
function fakeWorker({ expand = true } = {}) {
    const fb = new Map<string, any>(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const imgs = new Map<string, any[]>(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const replies: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    let n = 0;
    const calls: string[] = [];
    const f = jest.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
        const u = new URL(url);
        const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push(`${init.method || 'GET'} ${u.pathname}${body?.op ? ':' + body.op : ''}`);
        if (u.pathname === '/v1/web/feedback' && init.method === 'POST') {
            if (body.op === 'put') {
                fb.set(body.record.id, { ...body.record, test: !!body.record.test });
                if (body.images) imgs.set(body.record.id, body.images);
                return j({ ok: true });
            }
            if (body.op === 'delete') {
                if (!fb.has(body.id)) return j({ error: 'not_found' }, 404);
                fb.delete(body.id); imgs.delete(body.id);
                for (let i = replies.length - 1; i >= 0; i--) if (replies[i].ref_id === body.id) replies.splice(i, 1);
                return j({ ok: true });
            }
        }
        if (u.pathname === '/v1/web/feedback') {
            if (u.searchParams.get('ids') === '1') return j({ ids: [...fb.keys()].sort() });
            const exp = u.searchParams.get('expand') === '1';
            if (u.searchParams.get('public') === '1' || exp) {
                const vis = !exp || (expand && u.searchParams.get('visible') === '1'); // expand=false＝旧版 Worker：两个参数都不认
                const lim = Number(u.searchParams.get('limit') || 50);
                const before = u.searchParams.get('before') || '';
                const all = [...fb.values()].filter((r) => !vis || (r.visibility !== 'hidden' && !r.test && r.type !== 'contact')).sort((x, y) => (x.id < y.id ? 1 : -1)).filter((r) => !before || r.id < before.split(':')[1]);
                const full = (r: { id: string }) => ({ ...r, images: (imgs.get(r.id) || []).map((x, i) => ({ idx: i, mime: x.mime, size: x.size })), replies: replies.filter((x) => x.ref_id === r.id) });
                const items = all.slice(0, lim).map((r) => (exp && expand ? full(r) : r));
                return j({ items, next: all.length > lim ? `0:${items[items.length - 1].id}` : null });
            }
            const id = u.searchParams.get('id')!;
            if (!fb.has(id)) return j({ error: 'not_found' }, 404);
            return j({ item: { ...fb.get(id), images: (imgs.get(id) || []).map((x, i) => ({ idx: i, mime: x.mime, size: x.size })) }, replies: replies.filter((r) => r.ref_id === id) });
        }
        if (u.pathname === '/v1/web/feedback-image') {
            const im = (imgs.get(u.searchParams.get('id')!) || [])[Number(u.searchParams.get('idx'))];
            return im ? j({ mime: im.mime, size: im.size, data: im.data }) : j({ error: 'not_found' }, 404);
        }
        if (u.pathname === '/v1/web/discuss-reply' && init.method === 'POST') {
            if (body.op === 'add') replies.push({ id: body.id || `dr_${String(++n).padStart(12, '0')}`, ref_id: body.ref_id, text: body.text, ts: body.ts || 1, staff: !!body.staff, member: body.member || '', cred: body.cred_hash });
            if (body.op === 'edit') replies.find((r) => r.id === body.id).text = body.text;
            if (body.op === 'delete') replies.splice(replies.findIndex((r) => r.id === body.id), 1);
            return j({ ok: true });
        }
        return j({}, 404);
    });
    return { f, fb, imgs, replies, calls };
}

describe('withFeedbackD1', () => {
    const mk = (kv: ReturnType<typeof fakeKv>, w: ReturnType<typeof fakeWorker>) => S.withFeedbackD1(kv, { base: 'https://w', token: 't', fetchImpl: w.f, sha256Hex: cryptoHex });
    it('写入后读回：记录、截图（先写图后写记录）、站方回复与评论都完整；KV 里一行也没动', async () => {
        const kv = fakeKv(); const w = fakeWorker(); const s = mk(kv, w);
        await s.put(`fbimg:${ID}:0`, JSON.stringify({ type: 'image/png', data: 'AAEC' }));
        await s.put(ID, JSON.stringify(rec({ images: [{ type: 'image/png', size: 3 }], comments: [{ id: 'k1', at: '2026-12-11T08:30:00.000Z', text: '补充一句' }] })));
        const back = await s.get(ID, 'json');
        expect(back).toMatchObject({ id: ID, content: '第三页错字', reply: '站方回复', contact: 'a@b.cn' });
        expect(back.images).toEqual([{ type: 'image/png', size: 3 }]);
        expect(back.comments.map((c: { text: string }) => c.text)).toEqual(['补充一句']);
        expect(await s.get(`fbimg:${ID}:0`, 'json')).toEqual({ type: 'image/png', data: 'AAEC' });
        expect(kv.m.size).toBe(0);
        expect(kv.put).not.toHaveBeenCalled();
    });
    it('改状态的 put 不重复写回复；改回复只改那一条；清空回复删掉站方行', async () => {
        const kv = fakeKv(); const w = fakeWorker(); const s = mk(kv, w);
        await s.put(ID, JSON.stringify(rec({ comments: [] })));
        const first = (await s.get(ID, 'json'));
        await s.put(ID, JSON.stringify({ ...first, status: 'resolved' }));
        expect(w.replies).toHaveLength(1);
        await s.put(ID, JSON.stringify({ ...first, reply: '改过了' }));
        expect(w.replies.map((r) => r.text)).toEqual(['改过了']);
        await s.put(ID, JSON.stringify({ ...first, reply: '' }));
        expect(w.replies).toHaveLength(0);
        expect((await s.get(ID, 'json')).status).toBe('pending');
    });
    it('listPublicIds 只列公开可见的 id，分页取全', async () => {
        const kv = fakeKv(); const w = fakeWorker(); const s = mk(kv, w);
        w.fb.set('fb_1700000000001_aaaa', { id: 'fb_1700000000001_aaaa', type: 'bug', visibility: 'public' });
        w.fb.set('fb_1700000000002_bbbb', { id: 'fb_1700000000002_bbbb', type: 'bug', visibility: 'hidden' });
        w.fb.set('fb_1700000000003_cccc', { id: 'fb_1700000000003_cccc', type: 'contact', visibility: 'public' });
        w.fb.set('fb_1700000000004_dddd', { id: 'fb_1700000000004_dddd', type: 'bug', visibility: 'public', test: true });
        w.fb.set('fb_1700000000005_eeee', { id: 'fb_1700000000005_eeee', type: 'bug', visibility: 'public' });
        expect((await s.listPublicIds()).sort()).toEqual(['fb_1700000000001_aaaa', 'fb_1700000000005_eeee']);
    });
    it('公开列表：一次请求取回，内容与逐条读完全一样，不带私有字段；旧版 Worker 自动退回逐条读', async () => {
        const { onRequestGet } = await import('../../../../edge-functions/api/feedback.js');
        const g = globalThis as unknown as Record<string, unknown>;
        const read = async (w: ReturnType<typeof fakeWorker>) => {
            const s = mk(fakeKv(), w);
            await s.put('fbimg:fb_1700000000001_aaaa:0', JSON.stringify({ type: 'image/png', data: 'AAEC' }));
            await s.put('fb_1700000000001_aaaa', JSON.stringify(rec({ id: 'fb_1700000000001_aaaa', images: [{ type: 'image/png', size: 3 }], comments: [{ id: 'k1', at: '2026-12-11T08:30:00.000Z', text: '补充，邮箱 x@y.cn' }], authorName: '甲' })));
            await s.put('fb_1700000000002_bbbb', JSON.stringify(rec({ id: 'fb_1700000000002_bbbb', visibility: 'hidden' })));
            await s.put('fb_1700000000003_cccc', JSON.stringify(rec({ id: 'fb_1700000000003_cccc', type: 'contact' })));
            await s.put('fb_1700000000004_dddd', JSON.stringify(rec({ id: 'fb_1700000000004_dddd', reply: '', comments: [] })));
            w.calls.length = 0;
            delete g.__kygFeedbackListCache;
            const res = await onRequestGet({ request: new Request('https://www.openguji.com/api/feedback?limit=50'), env: { FEEDBACK_KV: s } });
            delete g.__kygFeedbackListCache;
            return { body: await res.json(), calls: [...w.calls] };
        };
        const fresh = await read(fakeWorker());
        const old = await read(fakeWorker({ expand: false }));
        expect(fresh.body.items.map((i: { id: string }) => i.id)).toEqual(['fb_1700000000004_dddd', 'fb_1700000000001_aaaa']);
        expect(fresh.body).toEqual(old.body);
        expect(fresh.calls).toEqual(['GET /v1/web/feedback']);
        expect(old.calls.length).toBeGreaterThan(2);
        for (const i of fresh.body.items) for (const k of ['contact', 'member', 'ownerHash', 'updatedBy', 'authorName', 'revisions']) expect(i).not.toHaveProperty(k);
        expect(fresh.body.items[1]).toMatchObject({ author: '甲', imageCount: 1, reply: '站方回复', comments: [{ text: '补充，邮箱 ***@***' }] });
    });
    it('get 不存在回 null；delete 硬删（含回复）且 404 不报错；单张截图 delete 是空操作', async () => {
        const kv = fakeKv(); const w = fakeWorker(); const s = mk(kv, w);
        expect(await s.get(ID, 'json')).toBeNull();
        await s.put(ID, JSON.stringify(rec()));
        await s.delete(`fbimg:${ID}:0`);
        expect(w.fb.has(ID)).toBe(true);
        await s.delete(ID);
        expect(w.fb.size).toBe(0);
        expect(w.replies).toHaveLength(0);
        await expect(s.delete(ID)).resolves.toBeUndefined();
    });
    it('list：fb_ 前缀从 Worker 取（升序、cursor 翻页）；其它前缀与键走 KV', async () => {
        const kv = fakeKv(); const w = fakeWorker(); const s = mk(kv, w);
        for (const id of ['fb_1795000002000_cc', 'fb_1795000000000_aa', 'fb_1795000001000_bb']) await s.put(id, JSON.stringify(rec({ id, comments: [], reply: '' })));
        const p1 = await s.list({ prefix: 'fb_', limit: 2 });
        expect(p1.keys.map((k: { key: string }) => k.key)).toEqual(['fb_1795000000000_aa', 'fb_1795000001000_bb']);
        expect(p1.complete).toBe(false);
        const p2 = await s.list({ prefix: 'fb_', limit: 2, cursor: p1.cursor });
        expect(p2.keys.map((k: { key: string }) => k.key)).toEqual(['fb_1795000002000_cc']);
        expect((await s.list({ prefix: 'member:' })).keys).toEqual([{ key: 'kv-only' }]);
        await s.put('ratelimit:x', '{}');
        expect(kv.m.get('ratelimit:x')).toBe('{}');
        expect(w.fb.has('ratelimit:x')).toBe(false);
    });
});
