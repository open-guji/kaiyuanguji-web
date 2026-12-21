import { describe, it, expect, jest, afterEach } from '@jest/globals';
import { fetchRetry } from '../fetch-retry';

const resp = (status: number, headers: Record<string, string> = {}) => ({ status, ok: status < 400, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null } }) as unknown as Response;

describe('fetchRetry', () => {
    const orig = globalThis.fetch;
    afterEach(() => { globalThis.fetch = orig; });

    it('503 后重试成功', async () => {
        const f = jest.fn<typeof fetch>().mockResolvedValueOnce(resp(503)).mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        const r = await fetchRetry('u', undefined, 2, 1);
        expect(r.status).toBe(200);
        expect(f).toHaveBeenCalledTimes(2);
    });
    it('404 不重试', async () => {
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(404));
        globalThis.fetch = f as unknown as typeof fetch;
        expect((await fetchRetry('u', undefined, 2, 1)).status).toBe(404);
        expect(f).toHaveBeenCalledTimes(1);
    });
    it('用尽后返回最后一次响应', async () => {
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(525));
        globalThis.fetch = f as unknown as typeof fetch;
        expect((await fetchRetry('u', undefined, 2, 1)).status).toBe(525);
        expect(f).toHaveBeenCalledTimes(3);
    });
    it('网络错重试，用尽后抛出', async () => {
        const f = jest.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
        globalThis.fetch = f as unknown as typeof fetch;
        await expect(fetchRetry('u', undefined, 1, 1)).rejects.toThrow('Failed to fetch');
        expect(f).toHaveBeenCalledTimes(2);
    });
    /** 永不回响应头的请求：只在被中止时以中止原因失败 */
    const hang = (_u: unknown, init?: RequestInit) => new Promise<Response>((_r, rej) => {
        const sig = init?.signal as AbortSignal;
        sig.addEventListener('abort', () => rej(sig.reason));
    });

    it('等不到响应头就弃掉重发（522 要 5～10 秒才回，不能等满）', async () => {
        const f = jest.fn<typeof fetch>().mockImplementationOnce(hang as never).mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        const t0 = Date.now();
        const r = await fetchRetry('u', undefined, 2, 1, 50);
        expect(r.status).toBe(200);
        expect(f).toHaveBeenCalledTimes(2);
        expect(Date.now() - t0).toBeLessThan(2000);
    });
    it('时限只管到响应头：头到了以后信号不再因时限中止（正文下载不被掐断）', async () => {
        let seen: AbortSignal | undefined;
        const f = jest.fn<typeof fetch>().mockImplementationOnce(((_u: unknown, init?: RequestInit) => { seen = init?.signal as AbortSignal; return Promise.resolve(resp(200)); }) as never);
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry('u', undefined, 2, 1, 30);
        await new Promise(r => setTimeout(r, 80));
        expect(seen?.aborted).toBe(false);
    });
    it('最后一次不设时限：慢网照常等到', async () => {
        const signals: (AbortSignal | undefined)[] = [];
        const f = jest.fn<typeof fetch>()
            .mockImplementationOnce(((u: unknown, init?: RequestInit) => { signals.push(init?.signal as AbortSignal); return hang(u, init); }) as never)
            .mockImplementationOnce(((_u: unknown, init?: RequestInit) => {
                signals.push(init?.signal as AbortSignal | undefined);
                return new Promise<Response>(r => setTimeout(() => r(resp(200)), 120));
            }) as never);
        globalThis.fetch = f as unknown as typeof fetch;
        const r = await fetchRetry('u', undefined, 1, 1, 30);
        expect(r.status).toBe(200);
        expect(signals[0]).toBeDefined();
        expect(signals[1]).toBeUndefined();
    });
    it('时限按次放宽', async () => {
        const at: number[] = [];
        const t0 = Date.now();
        const f = jest.fn<typeof fetch>().mockImplementation(((u: unknown, init?: RequestInit) => {
            at.push(Date.now() - t0);
            return init?.signal ? hang(u, init) : Promise.resolve(resp(200));
        }) as never);
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry('u', undefined, 2, 1, [40, 160]);
        expect(f).toHaveBeenCalledTimes(3);
        expect(at[1] - at[0]).toBeLessThan(140);
        expect(at[2] - at[1]).toBeGreaterThanOrEqual(150);
    });
    it('调用方自己取消：不重试，原样抛出', async () => {
        const ctl = new AbortController();
        const f = jest.fn<typeof fetch>().mockImplementation(hang as never);
        globalThis.fetch = f as unknown as typeof fetch;
        const p = fetchRetry('u', { signal: ctl.signal }, 3, 1, 5000);
        setTimeout(() => ctl.abort(new DOMException('切章', 'AbortError')), 20);
        await expect(p).rejects.toThrow('切章');
        expect(f).toHaveBeenCalledTimes(1);
    });
});

describe('fetchRetry 海外镜像', () => {
    const orig = globalThis.fetch;
    const DATA = 'https://data.openguji.com';
    const MIRROR = 'https://bookdata.open-guji.com';
    afterEach(async () => {
        globalThis.fetch = orig;
        (await import('../data-mirror')).setMirrorOverride(null);
    });
    const on = async () => (await import('../data-mirror')).setMirrorOverride(true);

    it('海外：先问镜像，200 就用', async () => {
        await on();
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(`${DATA}/h1/entry/a.b.json`, undefined, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([`${MIRROR}/h1/entry/a.b.json`]);
    });
    it('镜像 404：立刻问主源，且主源的答复算数', async () => {
        await on();
        const f = jest.fn<typeof fetch>().mockResolvedValueOnce(resp(404)).mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        const r = await fetchRetry(`${DATA}/current/entry/x.json?v=k`, undefined, 2, 1);
        expect(r.status).toBe(200);
        expect(f.mock.calls.map(c => c[0])).toEqual([`${MIRROR}/current/entry/x.json?v=k`, `${DATA}/current/entry/x.json?v=k`]);
    });
    it('丢弃的响应要取消正文（否则浏览器一直当它在下载，页面等不到 networkidle）', async () => {
        await on();
        const cancel404 = jest.fn(() => Promise.resolve());
        const cancel503 = jest.fn(() => Promise.resolve());
        const withBody = (status: number, cancel: () => Promise<void>) => ({ ...resp(status), body: { cancel } }) as unknown as Response;
        // 镜像 404 → 主源 503（丢弃，重试）→ 镜像 200
        const f = jest.fn<typeof fetch>().mockResolvedValueOnce(withBody(404, cancel404)).mockResolvedValueOnce(withBody(503, cancel503)).mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        const r = await fetchRetry(`${DATA}/current/entry/x.json?v=k`, undefined, 3, 1);
        expect(r.status).toBe(200);
        expect(cancel404).toHaveBeenCalledTimes(1);
        expect(cancel503).toHaveBeenCalledTimes(1);
    });
    it('镜像 5xx：下一次尝试换主源', async () => {
        await on();
        const f = jest.fn<typeof fetch>().mockResolvedValueOnce(resp(522)).mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(`${DATA}/latest.json`, undefined, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([`${MIRROR}/latest.json`, `${DATA}/latest.json`]);
    });
    it('不在镜像范围的地址（iiif、测试站）只问主源', async () => {
        await on();
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(`${DATA}/iiif/x/manifest.json`, undefined, 2, 1);
        await fetchRetry(`${DATA}/staging/current/entry/x.json`, undefined, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([`${DATA}/iiif/x/manifest.json`, `${DATA}/staging/current/entry/x.json`]);
    });
    it('大陆读者：行为不变，只问主源', async () => {
        (await import('../data-mirror')).setMirrorOverride(false);
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(`${DATA}/latest.json`, undefined, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([`${DATA}/latest.json`]);
    });
});

describe('fetchRetry 页面已 preload 的地址', () => {
    const orig = globalThis.fetch;
    const DATA = 'https://data.openguji.com';
    const MIRROR = 'https://bookdata.open-guji.com';
    const URL_ = `${DATA}/current/items/a/default/002.char.reader.json?v=k`;
    afterEach(async () => {
        globalThis.fetch = orig;
        document.head.innerHTML = '';
        (await import('../data-mirror')).setMirrorOverride(null);
    });
    const addPreload = () => {
        const l = document.createElement('link');
        l.rel = 'preload';
        l.href = URL_;
        document.head.appendChild(l);
    };

    it('海外读者：第一次照原地址问主源接 preload，不改道镜像；no-cache 改成默认缓存', async () => {
        (await import('../data-mirror')).setMirrorOverride(true);
        addPreload();
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(URL_, { cache: 'no-cache' }, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([URL_]);
        expect((f.mock.calls[0][1] as RequestInit).cache).toBe('default');
    });
    it('preload 的那份失败（522）：重试改问镜像，不再带默认缓存改写', async () => {
        (await import('../data-mirror')).setMirrorOverride(true);
        addPreload();
        const f = jest.fn<typeof fetch>().mockResolvedValueOnce(resp(522)).mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(URL_, { cache: 'no-cache' }, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([URL_, URL_.replace(DATA, MIRROR)]);
        expect((f.mock.calls[1][1] as RequestInit).cache).toBe('no-cache');
    });
    it('没有 preload 的地址：行为不变（先问镜像、保持 no-cache）', async () => {
        (await import('../data-mirror')).setMirrorOverride(true);
        const f = jest.fn<typeof fetch>().mockResolvedValue(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        await fetchRetry(URL_, { cache: 'no-cache' }, 2, 1);
        expect(f.mock.calls.map(c => c[0])).toEqual([URL_.replace(DATA, MIRROR)]);
        expect((f.mock.calls[0][1] as RequestInit).cache).toBe('no-cache');
    });
});

