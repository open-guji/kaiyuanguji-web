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
    it('单次尝试超时后换一次请求（522 要 10 秒才回，不能等满）', async () => {
        const f = jest.fn<typeof fetch>()
            .mockImplementationOnce((_u, init) => new Promise((_r, rej) => {
                (init?.signal as AbortSignal).addEventListener('abort', () => rej(new DOMException('timeout', 'TimeoutError')));
            }))
            .mockResolvedValueOnce(resp(200));
        globalThis.fetch = f as unknown as typeof fetch;
        const t0 = Date.now();
        const r = await fetchRetry('u', undefined, 2, 1, 50);
        expect(r.status).toBe(200);
        expect(f).toHaveBeenCalledTimes(2);
        expect(Date.now() - t0).toBeLessThan(2000);
    });
});
