/**
 * 数据 CDN（EdgeOne→COS）偶发 429/5xx/525 或连接断开，隔几百毫秒再取多半就好。
 * 只对这类临时失败重试（最多再试 3 次，指数退避＋抖动，尊重 Retry-After 但最长 3 秒）；
 * 200、404 等确定的答复原样返回。重试用尽后返回最后一次的 Response，或抛出最后一次的网络错误。
 * 每次尝试另设 attemptTimeoutMs（默认 4 秒）：EdgeOne 回源 COS 连不上时要等约 10.5 秒才回 522，
 * 不设单次超时则 3 次尝试要等半分钟；超时当网络错误处理，换一次请求（多半落到别的回源连接）。
 */
const RETRY_STATUS = new Set([425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526]);
export async function fetchRetry(url: string, init?: RequestInit, retries = 3, baseDelayMs = 200, attemptTimeoutMs = 4000): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
        let res: Response | null = null;
        let err: unknown = null;
        try {
            const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal && !init?.signal
                ? AbortSignal.timeout(attemptTimeoutMs)
                : init?.signal ?? undefined;
            res = await fetch(url, signal ? { ...init, signal } : init);
            if (!RETRY_STATUS.has(res.status)) return res;
        } catch (e) {
            err = e;
        }
        if (attempt >= retries) {
            if (res) return res;
            throw err;
        }
        let delay = baseDelayMs * 2 ** attempt * (0.75 + Math.random() * 0.5);
        const ra = Number(res?.headers.get('retry-after'));
        if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra * 1000, 3000));
        await new Promise(r => setTimeout(r, delay));
    }
}
