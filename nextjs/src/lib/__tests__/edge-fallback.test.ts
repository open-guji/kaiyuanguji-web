import { fallbackUrl, fetchWithEdgeFallback, isOriginFailure } from '../edge-fallback';

const ok = (body = '{}', status = 200) => ({ status, ok: status >= 200 && status < 300, text: async () => body, json: async () => JSON.parse(body || '{}') }) as unknown as Response;

describe('fallbackUrl', () => {
    it('搜索类路径加 -fb，保留查询串与域名', () => {
        expect(fallbackUrl('/api/search?q=%E5%8F%B2')).toBe('/api/search-fb?q=%E5%8F%B2');
        expect(fallbackUrl('/api/fulltext?op=fetch&id=1')).toBe('/api/fulltext-fb?op=fetch&id=1');
        expect(fallbackUrl('https://www.openguji.com/api/search?q=a')).toBe('https://www.openguji.com/api/search-fb?q=a');
    });
    it('别的接口不兜底', () => {
        expect(fallbackUrl('/api/pending?x=1')).toBeNull();
        expect(fallbackUrl('/api/search-fb')).toBeNull();
    });
});

describe('isOriginFailure', () => {
    it('只认回源失败类', () => {
        for (const s of [502, 520, 522, 526]) expect(isOriginFailure(s)).toBe(true);
        for (const s of [200, 400, 429, 503, 504, 404]) expect(isOriginFailure(s)).toBe(false);
    });
});

describe('fetchWithEdgeFallback', () => {
    it('主路径正常：只请求一次', async () => {
        const f = jest.fn().mockResolvedValue(ok());
        const r = await fetchWithEdgeFallback('/api/search?q=a', {}, { fetchImpl: f as any });
        expect(r.status).toBe(200);
        expect(f).toHaveBeenCalledTimes(1);
    });
    it('主路径回 522：改走 -fb', async () => {
        const f = jest.fn().mockResolvedValueOnce(ok('', 522)).mockResolvedValueOnce(ok('{"a":1}'));
        const r = await fetchWithEdgeFallback('/api/search?q=a', {}, { fetchImpl: f as any });
        expect(r.status).toBe(200);
        expect(f.mock.calls.map((c) => c[0])).toEqual(['/api/search?q=a', '/api/search-fb?q=a']);
    });
    it('主路径网络错误：改走 -fb', async () => {
        const f = jest.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(ok());
        const r = await fetchWithEdgeFallback('/api/fulltext?q=a', {}, { fetchImpl: f as any });
        expect(r.status).toBe(200);
        expect(f.mock.calls[1][0]).toBe('/api/fulltext-fb?q=a');
    });
    it('主路径超时：改走 -fb，且兜底请求不受主路径超时约束', async () => {
        jest.useFakeTimers();
        try {
            const f = jest.fn((url: string, init: RequestInit) => url.endsWith('-fb?q=a')
                ? Promise.resolve(ok())
                : new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason))));
            const p = fetchWithEdgeFallback('/api/search?q=a', {}, { fetchImpl: f as any, primaryTimeoutMs: 1000 });
            await jest.advanceTimersByTimeAsync(1001);
            expect((await p).status).toBe(200);
            expect(f).toHaveBeenCalledTimes(2);
        } finally { jest.useRealTimers(); }
    });
    it('业务状态（400／429／503／504）不兜底', async () => {
        for (const s of [400, 429, 503, 504]) {
            const f = jest.fn().mockResolvedValue(ok('', s));
            const r = await fetchWithEdgeFallback('/api/search?q=a', {}, { fetchImpl: f as any });
            expect(r.status).toBe(s);
            expect(f).toHaveBeenCalledTimes(1);
        }
    });
    it('调用方自己取消：不兜底，照常抛', async () => {
        const c = new AbortController();
        const f = jest.fn((_u: string, init: RequestInit) => new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason))));
        const p = fetchWithEdgeFallback('/api/search?q=a', { signal: c.signal }, { fetchImpl: f as any });
        c.abort(new DOMException('user', 'AbortError'));
        await expect(p).rejects.toBeDefined();
        expect(f).toHaveBeenCalledTimes(1);
    });
    it('非搜索接口：原样转给 fetch', async () => {
        const f = jest.fn().mockResolvedValue(ok('', 522));
        const r = await fetchWithEdgeFallback('/api/pending?x=1', {}, { fetchImpl: f as any });
        expect(r.status).toBe(522);
        expect(f).toHaveBeenCalledTimes(1);
    });
});
