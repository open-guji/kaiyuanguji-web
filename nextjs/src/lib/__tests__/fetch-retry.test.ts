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
