import sample from '../fulltext/__fixtures__/sample_response.json';
import { fetchFulltext, fetchFulltextStatus, buildFulltextUrl, isFulltextResponse, hitReaderHref, wrapFlat } from '../fulltext/fulltext-client';

const resp = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
    ({
        status, ok: status >= 200 && status < 300,
        headers: { get: (k: string) => headers[k] ?? null },
        json: async () => { if (body === undefined) throw new Error('no json'); return body; },
    }) as unknown as Response;
const withFetch = (fn: (...a: any[]) => any) => ({ fetchImpl: fn as unknown as typeof fetch });

describe('fulltext-client', () => {
    it('样例响应通过形态检查，字段集合与样例一致', async () => {
        expect(isFulltextResponse(sample)).toBe(true);
        const r = await fetchFulltext({ q: '學而時習之' }, withFetch(async () => resp(200, sample)));
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(Object.keys(r.data).sort()).toEqual(Object.keys(sample).sort());
            expect(r.data.groups[0].title).toBe('論語注疏（武英殿本）');
            expect(r.data.groups[0].hits[0].label).toBe('卷一');
            expect(r.data.groups[1].hits[0].label).toBeNull();
        }
    });
    it('URL：只带给定参数，q 被编码；mode=plain 不写', () => {
        const u = buildFulltextUrl({ q: '學 而&x', mode: 'exact', limit: 20.7, books: ['abc12345', 'def67890'], cursor: 'c1' });
        expect(u).toBe('/api/fulltext?q=%E5%AD%B8+%E8%80%8C%26x&mode=exact&books=abc12345%2Cdef67890&limit=20&cursor=c1');
        expect(buildFulltextUrl({ q: 'a', mode: 'plain', group: 'none' })).toBe('/api/fulltext?q=a&group=none');
    });
    it('平铺响应包成一组；阅读页链接只取本站路径', async () => {
        const flat = { ...sample, groups: undefined, hits: sample.groups[0].hits.map((h) => ({ ...h, title: '某書' })) };
        delete (flat as any).groups;
        const w = wrapFlat(flat) as any;
        expect(isFulltextResponse(w)).toBe(true);
        expect(w.groups).toHaveLength(1);
        expect(w.groups[0]).toMatchObject({ book_id: 'd59df01bxyz1', title: '某書', hit_count: sample.total.passages });
        const r = await fetchFulltext({ q: 'a', group: 'none' }, withFetch(async () => resp(200, flat)));
        expect(r.ok && r.data.groups[0].hits.length).toBe(2);
        expect(hitReaderHref(sample.groups[0].hits[0])).toBe('/read/d59df01bxyz1/001?ft=001%3A4-9&ftq=%E5%AD%B8&ftc=%E5%A4%AB%E5%AD%90%E5%98%97%E8%A8%80');
        expect(hitReaderHref({ url: 'javascript:alert(1)', book_id: 'b', chapter: '002' })).toBe('/read/b/002');
        expect(hitReaderHref({ book_id: 'b', chapter: '002' })).toBe('/read/b/002');
        // 带片段时补 ftc（命中前几个字），阅读页靠它认准同章里是哪一处
        expect(hitReaderHref({ url: '/read/b/002?ft=002%3A4-6&ftq=%E5%A4%A9', book_id: 'b', chapter: '002', snippet: '…甲乙<mark>天</mark>' }))
            .toBe('/read/b/002?ft=002%3A4-6&ftq=%E5%A4%A9&ftc=%E7%94%B2%E4%B9%99');
    });
    it('400 / 429(Retry-After) / 503 / 504', async () => {
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(400)))).toEqual({ ok: false, kind: 'bad_query', status: 400 });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(400, { error: 'bad_query', message: '太长' })))).toEqual({ ok: false, kind: 'bad_query', status: 400, message: '太长' });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(429, undefined, { 'Retry-After': '30' }))))
            .toEqual({ ok: false, kind: 'rate_limited', status: 429, retryAfterSec: 30 });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(429)))).toMatchObject({ kind: 'rate_limited', retryAfterSec: null });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(503)))).toEqual({ ok: false, kind: 'unavailable', status: 503 });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(504)))).toEqual({ ok: false, kind: 'timeout', status: 504 });
    });
    it('上游 504（冷查询超预算）：还有时间就悄悄再试一次，第二次成功即返回结果；只重试一次', async () => {
        let n = 0;
        const ok = await fetchFulltext({ q: 'a' }, withFetch(async () => (++n === 1 ? resp(504) : resp(200, sample))));
        expect(n).toBe(2);
        expect(ok.ok).toBe(true);
        let m = 0;
        await fetchFulltext({ q: 'a' }, withFetch(async () => { m++; return resp(504); }));
        expect(m).toBe(2);
    });
    it('客户端超时 → timeout；网络错误 → offline', async () => {
        const hang = (_u: string, init: RequestInit) => new Promise((_res, rej) => {
            init.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
        });
        expect(await fetchFulltext({ q: 'a' }, { ...withFetch(hang), timeoutMs: 20 })).toEqual({ ok: false, kind: 'timeout' });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => { throw new TypeError('Failed to fetch'); }))).toEqual({ ok: false, kind: 'offline' });
    });
    it('坏 JSON / 形态不对 / 其他状态码 → bad_response，不抛', async () => {
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(200)))).toMatchObject({ ok: false, kind: 'bad_response' });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(200, { q: 'a', groups: [{ entry: 1 }] })))).toMatchObject({ kind: 'bad_response' });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(500)))).toMatchObject({ kind: 'bad_response', status: 500 });
    });
    it('503 {error:disabled}（全局开关关了）→ disabled；其余 503（busy／warming／无 JSON）→ unavailable', async () => {
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(503, { error: 'disabled' })))).toEqual({ ok: false, kind: 'disabled', status: 503 });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(503, { error: 'busy' })))).toEqual({ ok: false, kind: 'unavailable', status: 503 });
        expect(await fetchFulltext({ q: 'a' }, withFetch(async () => resp(503)))).toEqual({ ok: false, kind: 'unavailable', status: 503 });
    });
});

describe('fetchFulltextStatus（运行时开关）', () => {
    it('请求 /api/fulltext?op=status；enabled:true → 开', async () => {
        const f = jest.fn(async () => resp(200, { enabled: true }));
        expect(await fetchFulltextStatus(withFetch(f))).toEqual({ enabled: true });
        expect((f.mock.calls[0] as unknown[])[0]).toBe('/api/fulltext?op=status');
    });
    it('enabled:false 带 reason → 关并带 reason', async () => {
        expect(await fetchFulltextStatus(withFetch(async () => resp(200, { enabled: false, reason: '维护' })))).toEqual({ enabled: false, reason: '维护' });
    });
    it('非 200 时丢掉响应体（否则大 404 页让浏览器永远到不了 networkidle）', async () => {
        const cancel = jest.fn(async () => {});
        const f = jest.fn(async () => ({ ok: false, status: 404, body: { cancel } }) as unknown as Response);
        expect(await fetchFulltextStatus(withFetch(f))).toEqual({ enabled: false });
        expect(cancel).toHaveBeenCalledTimes(1);
    });
    it('任何失败都当关：非 200、坏 JSON、形状不对、网络错、超时', async () => {
        expect(await fetchFulltextStatus(withFetch(async () => resp(500, { enabled: true })))).toEqual({ enabled: false });
        expect(await fetchFulltextStatus(withFetch(async () => resp(200)))).toEqual({ enabled: false });
        expect(await fetchFulltextStatus(withFetch(async () => resp(200, { enabled: 'true' })))).toEqual({ enabled: false });
        expect(await fetchFulltextStatus(withFetch(async () => { throw new TypeError('Failed to fetch'); }))).toEqual({ enabled: false });
        const hang = (_u: string, init: RequestInit) => new Promise((_res, rej) => {
            init.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
        });
        expect(await fetchFulltextStatus({ ...withFetch(hang), timeoutMs: 20 })).toEqual({ enabled: false });
    });
});
