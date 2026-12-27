/** @jest-environment jsdom */
import { isCrawlerUa, isApiRequest, installCrawlerApiGuard, resetCrawlerApiGuardForTest } from '../crawler-api-guard';

// jsdom 没有 fetch 的 Response，补个最小实现（浏览器里都有）
if (typeof Response === 'undefined') {
    (globalThis as unknown as { Response: unknown }).Response = class {
        constructor(private b: string, private i: { status?: number } = {}) {}
        get status() { return this.i.status ?? 200; }
        async json() { return JSON.parse(this.b); }
    };
}

const META = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))';

describe('isCrawlerUa', () => {
    it('认搜索／AI 爬虫', () => {
        for (const ua of [META, 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; Baiduspider-render/2.0)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)', 'Claude-User/1.0']) expect(isCrawlerUa(ua)).toBe(true);
    });
    it('不认真人浏览器、HeadlessChrome、curl（我们自己的验收要用）', () => {
        for (const ua of ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36', 'curl/8.5.0', '']) expect(isCrawlerUa(ua)).toBe(false);
    });
});

describe('isApiRequest', () => {
    const o = 'https://www.openguji.com';
    it('同源 /api/ 与 /oauth/', () => {
        expect(isApiRequest('/api/pending?book=x', o)).toBe(true);
        expect(isApiRequest('https://www.openguji.com/api/search?q=a', o)).toBe(true);
        expect(isApiRequest(new URL('https://www.openguji.com/oauth/authorize'), o)).toBe(true);
    });
    it('其它不算：数据域名、页面、静态文件', () => {
        expect(isApiRequest('https://data.openguji.com/api/x', o)).toBe(false);
        expect(isApiRequest('/item/abc', o)).toBe(false);
        expect(isApiRequest('/_next/static/a.js', o)).toBe(false);
    });
});

describe('installCrawlerApiGuard', () => {
    beforeEach(() => resetCrawlerApiGuardForTest());
    const fakeWin = (ua: string, real: jest.Mock) => ({ fetch: real, navigator: { userAgent: ua }, location: { origin: 'https://www.openguji.com' } }) as unknown as Window & typeof globalThis;
    it('爬虫：/api 回 503 且不出网，其它请求照常放行', async () => {
        const real = jest.fn(async () => new Response('ok'));
        const w = fakeWin(META, real);
        expect(installCrawlerApiGuard(w)).toBe(true);
        const r = await w.fetch('/api/pending?book=a&vol=b');
        expect(r.status).toBe(503);
        expect(await r.json()).toEqual({ error: 'crawler' });
        expect(real).not.toHaveBeenCalled();
        await w.fetch('https://data.openguji.com/latest.json');
        expect(real).toHaveBeenCalledTimes(1);
    });
    it('真人浏览器：不动 fetch', () => {
        const real = jest.fn();
        const w = fakeWin('Mozilla/5.0 (Windows NT 10.0) Chrome/159.0.0.0 Safari/537.36', real);
        expect(installCrawlerApiGuard(w)).toBe(false);
        expect(w.fetch).toBe(real);
    });
});
