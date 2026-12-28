/**
 * 数据 CDN（EdgeOne→COS）偶发 429/5xx/525 或连接断开，隔几百毫秒再取多半就好。
 * 只对这类临时失败重试（最多再试 3 次，指数退避＋抖动，尊重 Retry-After 但最长 3 秒）；
 * 200、404 等确定的答复原样返回。重试用尽后返回最后一次的 Response，或抛出最后一次的网络错误。
 *
 * 海外读者另有一个镜像（data-mirror.ts）：数据站地址在镜像范围内且读者在大陆以外时，各次尝试在镜像与主源之间轮流，
 * 镜像答 404／403（可能还没同步到）立刻改问主源，不占重试次数；大陆读者与不在镜像范围的地址行为不变。
 *
 * 例外：页面里已有这个地址的 preload（阅读页的对读数据、目录）时，第一次尝试照原地址问主源去接那份 preload，不改道镜像；
 * 此时请求若带 `cache: 'no-cache'`（强制向服务器验证，会绕开 preload）就改用默认缓存——这些地址的 `?v=` 是版本键，同一地址内容不变。
 * preload 的那份失败了（522 等），后面的重试照常轮流问镜像与主源。
 *
 * 每次尝试另设「等响应头」的时限（docs/数据站522-排查与对策.md）：EdgeOne 海外节点回源 COS 连不上时，
 * 要等 5 或 10 秒才回 522；同一地址重发一次约六成直接成功。所以等不到响应头就弃掉重发，不干等。
 *   - 时限逐次放宽（HEADER_TIMEOUTS_MS），最后一次不设时限：网络本来就慢的读者最后一次照常等到，不会因为时限反而取不到。
 *   - 时限只管到响应头：头一到就撤掉定时器，正文下载不受它限制（大文件在慢网上下 4 秒以上是常事，不能中途掐断）。
 */
import { isPreloaded, mirrorUrlFor, preferMirror, reportMirrorFailure } from './data-mirror';
import { noteFetchStatus } from './error-report';

const RETRY_STATUS = new Set([425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526]);

/** 第 1、2、3 次尝试等响应头的时限；再往后（含最后一次）不设时限 */
export const HEADER_TIMEOUTS_MS = [2500, 4000, 6000];

/**
 * @param headerTimeoutsMs 各次尝试等响应头的时限，缺省 HEADER_TIMEOUTS_MS；传数字＝每次都用它（最后一次仍不设时限）
 */
export async function fetchRetry(url: string, init?: RequestInit, retries = 3, baseDelayMs = 200, headerTimeoutsMs: number | readonly number[] = HEADER_TIMEOUTS_MS): Promise<Response> {
    const mirror = preferMirror() ? mirrorUrlFor(url) : null;
    const preloaded = isPreloaded(url);
    for (let attempt = 0; ; attempt++) {
        let res: Response | null = null;
        let err: unknown = null;
        const last = attempt >= retries;
        const limit = last ? undefined : typeof headerTimeoutsMs === 'number' ? headerTimeoutsMs : headerTimeoutsMs[attempt];
        // 有 preload 时第一次（attempt 0）问主源，之后与原来一样轮流；没有 preload 与原来一样第一次先问镜像
        const useMirror = mirror !== null && attempt % 2 === (preloaded ? 1 : 0);
        const reqInit = preloaded && !useMirror && attempt === 0 && init?.cache === 'no-cache' ? { ...init, cache: 'default' as RequestCache } : init;
        try {
            res = await fetchHeaders(useMirror ? mirror : url, reqInit, limit);
            // 镜像还没同步到这个文件（发布中途）：立刻问主源，主源的答复算数
            if (useMirror && (res.status === 404 || res.status === 403)) { discard(res); res = await fetchHeaders(url, init, limit); }
            if (res.status === 567) noteFetchStatus(567); // 被 EdgeOne 拦了：之后的取数错误不上报
            if (!RETRY_STATUS.has(res.status)) return res;
            if (useMirror) reportMirrorFailure();
        } catch (e) {
            err = e;
            if (useMirror && !init?.signal?.aborted) reportMirrorFailure();
            // 调用方自己取消的（切章、卸载）：不是临时失败，不重试
            if (init?.signal?.aborted) throw e;
        }
        if (last) {
            if (res) return res;
            throw err;
        }
        if (res) discard(res); // 要重试的响应：正文不会再读，别让它悬着
        let delay = baseDelayMs * 2 ** attempt * (0.75 + Math.random() * 0.5);
        const ra = Number(res?.headers.get('retry-after'));
        if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra * 1000, 3000));
        await new Promise(r => setTimeout(r, delay));
    }
}

/**
 * 丢弃不会再读的响应：取消正文流。没读完也没取消的响应，浏览器会一直当它「还在下载」——
 * 页面的 networkidle 永远等不到（验收 detail-pages 版本页用例就是被镜像 404 的这条响应卡住 60 秒超时），连接也被占着。
 */
function discard(res: Response): void {
    try { void res.body?.cancel().catch(() => {}); } catch { /* 静默 */ }
}

/** 发一次请求，limitMs 内等不到响应头就中止并抛 TimeoutError；响应头到了就不再计时。调用方自带的 signal 照常生效。 */
async function fetchHeaders(url: string, init: RequestInit | undefined, limitMs: number | undefined): Promise<Response> {
    if (limitMs === undefined || typeof AbortController === 'undefined') return fetch(url, init);
    const ctl = new AbortController();
    const outer = init?.signal;
    const onOuterAbort = () => ctl.abort(outer?.reason);
    if (outer?.aborted) onOuterAbort();
    else outer?.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => ctl.abort(new DOMException(`等响应头超过 ${limitMs}ms`, 'TimeoutError')), limitMs);
    try {
        return await fetch(url, { ...init, signal: ctl.signal });
    } finally {
        // 只撤定时器；outer 的监听留着——正文还在下的时候调用方取消，仍要能传到这次请求
        clearTimeout(timer);
    }
}
