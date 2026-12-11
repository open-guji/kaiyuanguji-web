/**
 * @jest-environment node
 *
 * 读者改／删／追加评论自己的反馈（edge-functions/api/feedback-owner.js）：
 * 提交时给一次 editKey（库里只存哈希）；凭它才算「自己的」；处理完的不能改不能删，但能追加评论；公开读带评论、不带哈希与旧稿。
 */

export {};

function makeKv() {
    const store = new Map<string, string>();
    return {
        store,
        async get(k: string, t?: string) {
            const v = store.get(k);
            if (v === undefined) return null;
            return t === 'json' ? JSON.parse(v) : v;
        },
        async put(k: string, v: string) { store.set(k, v); },
        async delete(k: string) { store.delete(k); },
        async list(opts: { prefix?: string } = {}) {
            const keys = [...store.keys()].filter((k) => k.startsWith(opts.prefix || '')).sort().map((key) => ({ key }));
            return { keys, complete: true, cursor: '' };
        },
    };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let fb: any;
let owner: any;
let kv: ReturnType<typeof makeKv>;
let env: Record<string, unknown>;

beforeAll(async () => {
    fb = await import('../../../../edge-functions/api/feedback.js');
    owner = await import('../../../../edge-functions/api/feedback-owner.js');
});
beforeEach(() => {
    delete (globalThis as Record<string, unknown>).__kygFeedbackListCache;
    kv = makeKv();
    env = { FEEDBACK_KV: kv, FEEDBACK_ADMIN_TOKEN: 'right' };
});

function ctx(url: string, body: unknown, ip = '1.2.3.4') {
    const request = new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    (request as any).eo = { clientIp: ip };
    return { env, request, waitUntil: () => {} };
}
const submit = async (content = '字体不是默认黑体') => {
    const res = await fb.onRequestPost(ctx('https://x/api/feedback', { type: 'suggestion', content }));
    return (await res.json()) as { id: string; editKey: string };
};
const act = async (body: Record<string, unknown>, ip?: string) => {
    const res = await owner.onRequestPost(ctx('https://x/api/feedback-owner', body, ip));
    return { status: res.status, json: (await res.json()) as any };
};
const stored = (id: string) => JSON.parse(kv.store.get(id)!);

describe('提交', () => {
    it('响应给一次 editKey，库里只存哈希', async () => {
        const { id, editKey } = await submit();
        expect(editKey).toMatch(/^[0-9a-z]{24}$/);
        const rec = stored(id);
        expect(rec.ownerHash).toHaveLength(32);
        expect(JSON.stringify(rec)).not.toContain(editKey);
    });
});

describe('修改', () => {
    it('凭 editKey 改正文：旧稿进 revisions，记 editedAt', async () => {
        const { id, editKey } = await submit('旧');
        const r = await act({ action: 'edit', id, editKey, content: '新写的' });
        expect(r.status).toBe(200);
        const rec = stored(id);
        expect(rec.content).toBe('新写的');
        expect(rec.editedAt).toBeTruthy();
        expect(rec.revisions.map((x: any) => x.content)).toEqual(['旧']);
    });

    it('没有 editKey、editKey 不对：404（与不存在同答复），正文不变', async () => {
        const { id } = await submit('旧');
        expect((await act({ action: 'edit', id, content: '改' })).status).toBe(404);
        expect((await act({ action: 'edit', id, editKey: 'x'.repeat(24), content: '改' })).status).toBe(404);
        expect(stored(id).content).toBe('旧');
    });

    it('空内容、超 2000 字：400', async () => {
        const { id, editKey } = await submit();
        expect((await act({ action: 'edit', id, editKey, content: '  ' })).status).toBe(400);
        expect((await act({ action: 'edit', id, editKey, content: 'a'.repeat(2001) })).status).toBe(400);
    });

    it('已处理完（resolved）的不能改，409', async () => {
        const { id, editKey } = await submit('旧');
        kv.store.set(id, JSON.stringify({ ...stored(id), status: 'resolved' }));
        expect((await act({ action: 'edit', id, editKey, content: '改' })).status).toBe(409);
        expect(stored(id).content).toBe('旧');
    });

    it('改回原样不记旧稿', async () => {
        const { id, editKey } = await submit('旧');
        await act({ action: 'edit', id, editKey, content: '旧' });
        expect(stored(id).revisions).toBeUndefined();
    });
});

describe('追加评论', () => {
    it('追加后公开读能看到（脱敏），看不到 ownerHash 与旧稿', async () => {
        const { id, editKey } = await submit('旧');
        await act({ action: 'edit', id, editKey, content: '新' });
        const r = await act({ action: 'comment', id, editKey, text: '补充：联系我 a@b.com' });
        expect(r.status).toBe(200);
        const list = await fb.onRequestGet({ env, request: new Request('https://x/api/feedback?limit=50&fresh=1') });
        const item = (await list.json()).items.find((i: any) => i.id === id);
        expect(item.comments).toHaveLength(1);
        expect(item.comments[0].text).toBe('补充：联系我 ***@***');
        expect(item.ownerHash).toBeUndefined();
        expect(item.revisions).toBeUndefined();
        expect(item.editedAt).toBeTruthy();
    });

    it('处理完的反馈仍可追加评论；超过 20 条或空评论被拒', async () => {
        const { id, editKey } = await submit();
        kv.store.set(id, JSON.stringify({ ...stored(id), status: 'resolved' }));
        expect((await act({ action: 'comment', id, editKey, text: '谢谢' })).status).toBe(200);
        expect((await act({ action: 'comment', id, editKey, text: '' })).status).toBe(400);
        kv.store.set(id, JSON.stringify({ ...stored(id), comments: Array.from({ length: 20 }, (_, i) => ({ id: String(i), at: 'x', text: 't' })) }));
        expect((await act({ action: 'comment', id, editKey, text: '再来' })).status).toBe(400);
    });
});

describe('删除', () => {
    it('凭 editKey 删掉整条（含截图）', async () => {
        const { id, editKey } = await submit();
        kv.store.set(`fbimg:${id}:0`, '{}');
        expect((await act({ action: 'delete', id, editKey })).status).toBe(200);
        expect(kv.store.has(id)).toBe(false);
        expect(kv.store.has(`fbimg:${id}:0`)).toBe(false);
    });

    it('别人删不了；已处理完的删不了', async () => {
        const a = await submit('甲');
        const b = await submit('乙');
        expect((await act({ action: 'delete', id: a.id, editKey: b.editKey })).status).toBe(404);
        expect(kv.store.has(a.id)).toBe(true);
        kv.store.set(a.id, JSON.stringify({ ...stored(a.id), status: 'wontfix' }));
        expect((await act({ action: 'delete', id: a.id, editKey: a.editKey })).status).toBe(409);
        expect(kv.store.has(a.id)).toBe(true);
    });
});

describe('输入与限速', () => {
    it('无效操作／无效 id：400', async () => {
        expect((await act({ action: 'x', id: 'fb_1_a' })).status).toBe(400);
        expect((await act({ action: 'delete', id: 'nope' })).status).toBe(400);
    });

    it('同一 IP 超过 30 次：429', async () => {
        const { id, editKey } = await submit();
        let last = 0;
        for (let i = 0; i < 31; i += 1) last = (await act({ action: 'comment', id, editKey, text: `c${i}` }, '9.9.9.9')).status;
        expect(last).toBe(429);
    });
});
