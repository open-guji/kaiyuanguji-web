/**
 * 搜索类接口的「走上海失败就改走边缘函数」兜底（2027-01-01）。
 *
 * 背景：免费 zone 上有一条规则，把大陆访客的 /api/search、/api/fulltext 直接回源到上海搜索机（不经边缘函数，省函数用量）。
 * 个别大陆网络（实测成都、宁波）到上海机偶发连接超时，EdgeOne 10 秒后回 522。这里在浏览器端兜底：
 * 首次请求超过 primaryTimeoutMs 没回、或直接报网络错误、或回 502／520～526 这类「回源失败」，就把同一个请求发到同功能的
 * 备用路径（`/api/search-fb`、`/api/fulltext-fb`，边缘函数 edge-functions/api/*-fb.js 原样转发），备用路径不在那条规则里，走边缘函数。
 *
 * 只认这几种失败：函数自己回的 400／429／503／504 是业务结果（参数不对、限流、开关关了、上游慢），换路径没用，照常往上抛。
 * 调用方传进来的 signal 是总的取消／总超时，兜底请求仍受它约束。
 */

export const FALLBACK_SUFFIX = '-fb';
const FALLBACK_PATHS = new Set(['/api/search', '/api/fulltext']);
/** 回源失败类状态：502 网关错误、520～526 是 EdgeOne／Cloudflare 风格的回源错误（522＝连接超时） */
export function isOriginFailure(status: number): boolean {
    return status === 502 || (status >= 520 && status <= 526);
}

/** 主路径 → 备用路径；不是搜索类接口返回 null（不兜底）。保留域名、查询串。 */
export function fallbackUrl(url: string): string | null {
    let u: URL;
    try { u = new URL(url, 'http://local.invalid'); } catch { return null; }
    if (!FALLBACK_PATHS.has(u.pathname)) return null;
    const relative = !/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith('//');
    u.pathname += FALLBACK_SUFFIX;
    return relative ? u.pathname + u.search + u.hash : u.toString();
}

export interface EdgeFallbackOptions {
    /** 主路径等多久算超时，默认 3 秒（正常走上海 100～300 毫秒；全文较慢可传 5000） */
    primaryTimeoutMs?: number;
    fetchImpl?: typeof fetch;
}

/** 行为同 fetch；主路径失败按上面的规则改走备用路径。 */
export async function fetchWithEdgeFallback(url: string, init: RequestInit = {}, opts: EdgeFallbackOptions = {}): Promise<Response> {
    const f = opts.fetchImpl ?? fetch;
    const fb = fallbackUrl(url);
    if (!fb) return f(url, init);
    const outer = init.signal ?? undefined;
    const ctrl = new AbortController();
    const relay = () => ctrl.abort(outer?.reason);
    if (outer?.aborted) relay(); else outer?.addEventListener('abort', relay, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(new DOMException('primary timeout', 'TimeoutError')); }, opts.primaryTimeoutMs ?? 3000);
    try {
        const res = await f(url, { ...init, signal: ctrl.signal });
        if (!isOriginFailure(res.status)) return res;
    } catch (e) {
        if (outer?.aborted) throw e;            // 调用方自己取消／总超时：不兜底
        if (!timedOut && !(e instanceof TypeError)) throw e; // 非网络类错误照常抛
    } finally {
        clearTimeout(timer);
        outer?.removeEventListener('abort', relay);
    }
    return f(fb, init);
}
