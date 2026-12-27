/**
 * 爬虫渲染页面时不打 /api/*（12-27 Sheldon 定：「挡 API，但不挡普通页面的抓取」）。
 *
 * /api/* 是 EdgeOne 边缘函数，每次调用都耗免费额度的 CPU；搜索／AI 爬虫会执行页面 JS，把讨论、待审、点票等接口各打一遍
 * （12-26 一天仅 meta-webindexer 就约 750 次，占函数调用近两成）。页面 HTML 仍照常给爬虫，只是爬虫端的 /api/ 请求在浏览器里
 * 就地回 503 `{error:'crawler'}`，不出网：各调用方本来就把 503 当「暂时读不到」处理（页面退回静态数据或空态）。
 *
 * 只认明确的爬虫 UA；HeadlessChrome／curl 等不算（我们自己的验收用得到，且它们不是「渲染页面的爬虫」）。
 * 接口服务端不认这个：直连 /api 的脚本不经过这里，由站点规则另行处理。
 */
export const CRAWLER_UA_RE = /bot\b|bot\/|spider|crawl|slurp|webindexer|externalagent|facebookexternalhit|bytespider|gptbot|claudebot|chatgpt-user|claude-user|claude-agent|perplexity/i;

export function isCrawlerUa(ua: string | undefined | null): boolean {
  return !!ua && CRAWLER_UA_RE.test(ua);
}

/** 同源且路径在 /api/ 或 /oauth/ 下 */
export function isApiRequest(input: unknown, origin: string): boolean {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
    if (!raw) return false;
    const u = new URL(raw, origin);
    return u.origin === origin && (u.pathname.startsWith('/api/') || u.pathname.startsWith('/oauth/'));
  } catch {
    return false;
  }
}

let installed = false;

/** 只在爬虫 UA 的浏览器里换掉 window.fetch；其它浏览器什么都不做。幂等。 */
export function installCrawlerApiGuard(win: Window & typeof globalThis | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (installed || !win || typeof win.fetch !== 'function') return false;
  if (!isCrawlerUa(win.navigator?.userAgent)) return false;
  const origin = win.location?.origin;
  if (!origin) return false;
  const real = win.fetch.bind(win);
  win.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (isApiRequest(input, origin)) {
      return Promise.resolve(new Response(JSON.stringify({ error: 'crawler' }), { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }));
    }
    return real(input, init);
  }) as typeof fetch;
  installed = true;
  return true;
}

/** 供测试复位 */
export function resetCrawlerApiGuardForTest(): void { installed = false; }

installCrawlerApiGuard();
