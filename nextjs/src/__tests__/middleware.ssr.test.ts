/**
 * @jest-environment node
 *
 * W2-2 中间件：/book-index?id=<正式 id> → 308 /item/<id>，其余一律放过。
 * 12-21：/item、/read 的被并／升格跳转不再在中间件里现查（改由页面出提示页），这里只测不查数据的换算。
 * N5b／overview#307 E 块：旧阅读入口（?tab=、/item/<id>/read、/read/<id>?kind=…）→ 308 新路径式地址（版本与章号按该条目的 manifest 换算），站内请求也跳。
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { NextRequest } from 'next/server';
import type { ItemFetchResult, PromotionLookup } from '../lib/server/item-data';

const mockGetItem = jest.fn<(id: string) => Promise<ItemFetchResult | null>>();
const mockResolvePromotion = jest.fn<(id: string) => Promise<PromotionLookup>>();
/** current/ 下的 JSON（阅读页旧地址换算要读 items/<id>/manifest.json） */
const mockGetCurrentJson = jest.fn<(rel: string) => Promise<unknown>>();

const mockCreateItemFetcher = jest.fn((_opts: Record<string, unknown>) => ({ getItem: mockGetItem, resolvePromotion: mockResolvePromotion, getCurrentJson: mockGetCurrentJson }));

jest.mock('../lib/server/item-data', () => ({
    createItemFetcher: (opts: Record<string, unknown>) => mockCreateItemFetcher(opts),
    defaultItemDataBase: () => 'https://data.example.com',
    edgeFetcherOptions: () => ({ base: 'https://data.example.com', retries: 0 }),
}));

// jest.mock 与从 @jest/globals 引入的 jest 同用时不会被提升到 import 之前，中间件改为用到时再引
async function run(path: string, headers: Record<string, string> = {}) {
    const { middleware } = await import('../middleware.ssr');
    const res = await middleware(new NextRequest(`https://staging.kaiyuanguji.com${path}`, { headers }));
    return {
        status: res.status,
        location: res.headers.get('location'),
        all: res.headers.get('location')?.split(',') ?? [],
        reason: res.headers.get('x-kyg-item-redirect'),
        cacheControl: res.headers.get('cache-control'),
        edgeCache: res.headers.get('eo-cdn-cache-control'),
        serverTiming: res.headers.get('server-timing'),
    };
}

describe('middleware.ssr：Server-Timing', () => {
    beforeEach(() => { mockGetItem.mockReset(); mockResolvePromotion.mockReset(); mockGetCurrentJson.mockReset(); });
    it('/item 与 /read 的响应带 mw 耗时；别的路径不带', async () => {
        mockGetItem.mockResolvedValue({ entry: { id: 'd59f20aowb9c' } } as unknown as ItemFetchResult);
        expect((await run('/item/d59f20aowb9c')).serverTiming).toMatch(/^mw;dur=\d+$/);
        expect((await run('/read/d59f20aowb9c')).serverTiming).toMatch(/^mw;dur=\d+$/);
        expect((await run('/index')).serverTiming).toBeNull();
    });
});

describe('middleware.ssr：/book-index', () => {
    it('只有一个正式 id → 308 /item/<id>', async () => {
        const r = await run('/book-index?id=d59f20aowb9c');
        expect({ status: r.status, location: r.location }).toEqual({
            status: 308,
            location: 'https://staging.kaiyuanguji.com/item/d59f20aowb9c',
        });
    });
    it('带详情状态参数的旧链接（tab／juan／page）→ 308 /item/<id>?同参数', async () => {
        expect((await run('/book-index?id=d59f20aowb9c&tab=lineage')).location).toBe('https://staging.kaiyuanguji.com/item/d59f20aowb9c?tab=lineage');
        expect((await run('/book-index?id=d59f20aowb9c&tab=info&page=3')).location).toBe('https://staging.kaiyuanguji.com/item/d59f20aowb9c?tab=info&page=3');
    });
    it('边缘运行时 URLSearchParams 的 for…of 会抛错（staging 545 回归，#392）：白名单参数改写仍须 308，不得抛出', async () => {
        // 把 URLSearchParams 的迭代器换成抛错，模拟边缘运行时；改回 for…of 写法时这里会变红
        const original = URLSearchParams.prototype[Symbol.iterator];
        Object.defineProperty(URLSearchParams.prototype, Symbol.iterator, {
            configurable: true,
            writable: true,
            value: () => { throw new TypeError('URLSearchParams iterator unavailable'); },
        });
        try {
            const r = await run('/book-index?id=d59f20aowb9c&tab=lineage');
            expect({ status: r.status, location: r.location }).toEqual({
                status: 308,
                location: 'https://staging.kaiyuanguji.com/item/d59f20aowb9c?tab=lineage',
            });
        } finally {
            Object.defineProperty(URLSearchParams.prototype, Symbol.iterator, { configurable: true, writable: true, value: original });
        }
    });
    it('没有 id 的 /book-index（旧元数据首页／检索页）→ 308 /index，查询串原样带过去，站内请求也跳', async () => {
        expect(await run('/book-index')).toMatchObject({ status: 308, location: 'https://staging.kaiyuanguji.com/index' });
        expect((await run('/book-index?q=%E5%8F%B2%E8%AE%B0&tab=work')).location).toBe('https://staging.kaiyuanguji.com/index?q=%E5%8F%B2%E8%AE%B0&tab=work');
        expect((await run('/book-index', { referer: 'https://staging.kaiyuanguji.com/' })).status).toBe(308);
    });
    it('/index 改写到物理页 /index-home，不跳转（地址栏保持 /index）', async () => {
        const { middleware } = await import('../middleware.ssr');
        for (const path of ['/index', '/index/', '/index?q=%E5%8F%B2%E8%AE%B0']) {
            const res = await middleware(new NextRequest(`https://staging.kaiyuanguji.com${path}`));
            expect(res.status).toBe(200);
            expect(res.headers.get('location')).toBeNull();
            expect(res.headers.get('x-middleware-rewrite')).toMatch(/^https:\/\/staging\.kaiyuanguji\.com\/index-home\/?(\?q=.*)?$/);
        }
    });
    it.each([
        '/book-index?id=d59f20aowb9c&q=史記', // 带列表参数：不是详情链接，放过
        '/book-index?id=1evgpgqsis9hc', // 草稿 id：交给客户端查升格表
        '/book-index?id=1evgpgqsis9hc&redirected_from=x',
        '/book-index?id=bad..id',
    ])('放过：%s', async (path) => {
        expect((await run(path)).location).toBeNull();
    });

    it('站外入口（无 Referer、或 Referer 是别的站）→ 308', async () => {
        expect((await run('/book-index?id=d59f20aowb9c', { referer: 'https://www.google.com/' })).status).toBe(308);
        expect((await run('/book-index?id=d59f20aowb9c', { 'sec-fetch-dest': 'document' })).status).toBe(308);
    });
    it.each<[Record<string, string>, string]>([
        [{ referer: 'https://staging.kaiyuanguji.com/item/988fbiuha8' }, '站内点击（面包屑等）'],
        [{ referer: 'https://staging.kaiyuanguji.com/book-index', 'sec-fetch-dest': 'empty' }, 'RSC 预取'],
        [{ 'sec-fetch-dest': 'empty' }, '非整页请求'],
    ])('站内请求放过：%j（%s）', async (headers) => {
        expect((await run('/book-index?id=d59f20aowb9c', headers)).location).toBeNull();
    });
});

describe('middleware.ssr：/item/<id>（12-21：不再现查条目，被并／升格由页面出提示页）', () => {
    const MERGED = 'd59f2q8ge0ap';
    const DRAFT = '1j96hewiuieps';

    beforeEach(() => {
        mockGetItem.mockReset();
        mockResolvePromotion.mockReset();
    });

    it('被并条目、已升格草稿 id 的整页请求：中间件一律放过，不查数据、不跳（跳转交给页面的提示页）', async () => {
        for (const id of [MERGED, DRAFT]) {
            const r = await run(`/item/${id}`, { 'sec-fetch-dest': 'document' });
            expect({ id, status: r.status, location: r.location, reason: r.reason }).toEqual({ id, status: 200, location: null, reason: null });
        }
        expect(mockGetItem).not.toHaveBeenCalled();
        expect(mockResolvePromotion).not.toHaveBeenCalled();
        expect(mockCreateItemFetcher).not.toHaveBeenCalled();
    });

    it('RSC 导航与预取：同样放过', async () => {
        const r = await run(`/item/${MERGED}`, { 'sec-fetch-dest': 'empty', rsc: '1' });
        expect(r.status).toBe(200);
        expect(r.location).toBeNull();
        expect(mockGetItem).not.toHaveBeenCalled();
    });

    it('不合法的 id 不动', async () => {
        expect((await run('/item/BAD..id')).location).toBeNull();
        expect(mockGetItem).not.toHaveBeenCalled();
    });
});

describe('middleware.ssr：/item/<id>?多余参数 → 308 干净地址（overview#280 S1）', () => {
    const ID = 'd59f2evs8ni8';
    const MERGED = 'd59f2q8ge0ap';
    const hit = (entry: Record<string, unknown>): ItemFetchResult => ({ entry, source: 'h1', version: 'h1:r' });

    beforeEach(() => {
        mockGetItem.mockReset();
        mockResolvePromotion.mockReset();
        mockGetItem.mockResolvedValue(hit({ title: '史記' }));
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('utm／fbclid／spm 等一律去掉，Location 只有一个值', async () => {
        for (const q of ['utm_source=x&utm_medium=y', 'fbclid=abc', 'spm=1.2.3', 'x=1&y=2', 'q=']) {
            const r = await run(`/item/${ID}?${q}`);
            expect({ q, status: r.status, all: r.all }).toEqual({ q, status: 308, all: [`https://staging.kaiyuanguji.com/item/${ID}`] });
        }
    });

    it('去查询串的 308 带边缘缓存头（11-30：同一个带参 URL 不再每次进边缘函数）', async () => {
        const r = await run(`/item/${ID}?utm_source=x`);
        expect(r.status).toBe(308);
        expect(r.cacheControl).toBe('public, max-age=0, s-maxage=86400');
        expect(r.edgeCache).toBe('s-maxage=86400');
    });

    it('白名单里的参数保留（顺序、值不变），只去掉多余的', async () => {
        expect((await run(`/item/${ID}?utm_source=x&tab=lineage&fbclid=1&page=2`)).location)
            .toBe(`https://staging.kaiyuanguji.com/item/${ID}?tab=lineage&page=2`);
        expect((await run(`/item/${ID}?collection=abc&mode=graph&x=1`)).location)
            .toBe(`https://staging.kaiyuanguji.com/item/${ID}?collection=abc&mode=graph`);
    });

    it('只有白名单参数（或没有参数）→ 放过', async () => {
        for (const q of ['', '?tab=lineage', '?tab=lineage&page=2&mode=graph', '?redirected_from=1j96hewiuieps', '?no_redirect=true']) {
            const r = await run(`/item/${ID}${q}`);
            expect({ q, location: r.location }).toEqual({ q, location: null });
        }
    });

    it('被并条目带参数：只去掉多余参数，308 到同 id 的干净地址（被并的跳转由页面的提示页做）', async () => {
        const r = await run(`/item/${MERGED}?utm_source=x`);
        expect(r.all).toEqual([`https://staging.kaiyuanguji.com/item/${MERGED}`]);
    });

    it('取数出错也照跳（与数据无关）；RSC 导航与预取不动；不合法 id 不动', async () => {
        mockGetItem.mockRejectedValue(new Error('network down'));
        expect((await run(`/item/${ID}?utm_source=x`)).location).toBe(`https://staging.kaiyuanguji.com/item/${ID}`);
        expect((await run(`/item/${ID}?utm_source=x`, { 'sec-fetch-dest': 'empty' })).location).toBeNull();
        expect((await run('/item/BAD..id?utm_source=x')).location).toBeNull();
    });

    it('旧阅读入口 ?tab=fulltext 仍先按阅读入口跳，不被去参数抢走', async () => {
        mockGetCurrentJson.mockResolvedValue({ versions: [{ key: 'default', kind: 'transcription', source: 'wikisource' }] });
        expect((await run(`/item/${ID}?tab=fulltext&utm_source=x`)).location).toContain(`/read/${ID}`);
    });
});

const manifest = (...v: [key: string, kind: string, source: string][]) => ({ id: 'x', versions: v.map(([key, kind, source]) => ({ key, kind, source })) });
const COLLATED_DEFAULT = manifest(['default', 'collated', 'collated'], ['wikisource', 'transcription', 'wikisource'], ['kanripo', 'transcription', 'kanripo']);
const WIKI_DEFAULT = manifest(['default', 'transcription', 'wikisource'], ['kanripo', 'transcription', 'kanripo']);
const SITE = 'https://staging.kaiyuanguji.com';

describe('middleware.ssr：旧阅读入口 → 新路径式地址（N5b；overview#307 E 块）', () => {
    const ZHIZHAI = 'd59f2htm01du';
    const BOOK = '988fbiuha8';

    beforeEach(() => {
        mockGetItem.mockReset();
        mockGetCurrentJson.mockReset();
    });

    it.each<[string, ReturnType<typeof manifest>, string]>([
        // 条目页页签：章号补成三位，版本按 manifest
        [`/book-index?tab=fulltext&id=${BOOK}&juan=003`, manifest(['default', 'transcription', 'wikisource']), `/read/${BOOK}/003`],
        [`/book-index?id=${ZHIZHAI}&tab=collated&juan=juan%2F011.json`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/011`],
        [`/item/${ZHIZHAI}?tab=collated`, COLLATED_DEFAULT, `/read/${ZHIZHAI}`],
        // 整理本是 default、维基是另一份：旧的全文 tab 进 /wikisource
        [`/item/${ZHIZHAI}?tab=fulltext&juan=2`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/wikisource/002`],
        [`/item/${ZHIZHAI}?tab=fulltext`, WIKI_DEFAULT, `/read/${ZHIZHAI}`],
    ])('%s → 308 %s', async (from, m, to) => {
        mockGetCurrentJson.mockResolvedValue(m);
        const r = await run(from);
        expect(r.status).toBe(308);
        expect(r.all).toEqual([`${SITE}${to}`]);
        expect(mockGetCurrentJson).toHaveBeenCalledWith(`items/${from.includes('id=') ? from.match(/id=([0-9a-z]+)/)![1] : from.match(/\/item\/([0-9a-z]+)/)![1]}/manifest.json`);
    });

    it('站内点击与 RSC 导航也跳（条目页的 tab 仍往 /book-index 推）', async () => {
        mockGetCurrentJson.mockResolvedValue(COLLATED_DEFAULT);
        const inSite = { referer: `${SITE}/item/${ZHIZHAI}`, 'sec-fetch-dest': 'empty' };
        expect((await run(`/book-index?id=${ZHIZHAI}&tab=collated`, inSite)).status).toBe(308);
        expect((await run(`/item/${ZHIZHAI}?tab=collated`, inSite)).status).toBe(308);
    });

    it('条目没有文本（没有 manifest）→ 308 条目页，不跳只会 404 的阅读页；站内请求也一样', async () => {
        mockGetCurrentJson.mockResolvedValue(null);
        expect((await run(`/item/${ZHIZHAI}?tab=fulltext`)).all).toEqual([`${SITE}/item/${ZHIZHAI}`]);
        expect((await run(`/book-index?id=${BOOK}&tab=fulltext&juan=003`)).all).toEqual([`${SITE}/item/${BOOK}`]);
        const inSite = { referer: `${SITE}/item/${ZHIZHAI}`, 'sec-fetch-dest': 'empty' };
        expect((await run(`/book-index?id=${ZHIZHAI}&tab=collated`, inSite)).all).toEqual([`${SITE}/item/${ZHIZHAI}`]);
    });

    it('取数出错：不替页面下结论，放过（交给页面）', async () => {
        mockGetCurrentJson.mockRejectedValue(new Error('HTTP 502'));
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const r = await run(`/book-index?id=${ZHIZHAI}&tab=collated`);
        expect(r.location).toBe(`${SITE}/item/${ZHIZHAI}?tab=collated`); // 阅读换算失败，仍只做 /book-index → /item 这一步，余下交给条目页
        warn.mockRestore();
    });

    it('条目类型没有阅读页（人物）、别的 tab、升格横幅往返：不动', async () => {
        expect((await run('/book-index?id=hixhd2h9bk4b&tab=fulltext')).location).toBe(`${SITE}/item/hixhd2h9bk4b?tab=fulltext`); // 只做 /book-index → /item
        for (const path of [`/item/${ZHIZHAI}?tab=lineage`, `/item/${ZHIZHAI}?tab=fulltext&redirected_from=x`]) {
            expect((await run(path)).status).toBe(200);
        }
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
    });
});

describe('middleware.ssr：阅读页地址（overview#267／#307）', () => {
    const ZHIZHAI = 'd59f2htm01du';
    const BOOK = '988fbiuha8';

    beforeEach(() => {
        mockGetItem.mockReset();
        mockGetCurrentJson.mockReset();
    });

    it.each<[string, ReturnType<typeof manifest>, string]>([
        // 上一版地址 /item/<id>/read?…：旧查询串按 manifest 换算成新路径（其余参数丢掉）
        [`/item/${ZHIZHAI}/read?kind=collated&juan=011`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/011`],
        [`/item/${BOOK}/read?kind=fulltext&key=wikisource-01&juan=001&x=1`, WIKI_DEFAULT, `/read/${BOOK}/001`],
        [`/item/${ZHIZHAI}/read/?kind=fulltext&key=wikisource-01&juan=1`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/wikisource/001`],
        [`/item/${ZHIZHAI}/read?kind=collated&juan=juan%2F011.json`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/011`],
        [`/item/${ZHIZHAI}/read?juan=juan%2F003.json`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/003`],
        // 这一版（/read/<id>?kind=…）的查询串形式
        [`/read/${ZHIZHAI}?kind=fulltext&key=kanripo-01&juan=12`, COLLATED_DEFAULT, `/read/${ZHIZHAI}/kanripo/012`],
        [`/read/${ZHIZHAI}?kind=collated`, COLLATED_DEFAULT, `/read/${ZHIZHAI}`],
    ])('%s → 308 %s，只有一个 Location，站内请求也跳', async (from, m, to) => {
        mockGetCurrentJson.mockResolvedValue(m);
        for (const headers of [{}, { 'sec-fetch-dest': 'empty', referer: `${SITE}/` }] as Record<string, string>[]) {
            const r = await run(from, headers);
            expect(r.status).toBe(308);
            expect(r.all).toEqual([`${SITE}${to}`]);
        }
    });

    it('/item/<id>/read 没带旧参数：/read/<id>，不查数据；带了旧参数但条目没有文本：条目页', async () => {
        const r = await run(`/item/${ZHIZHAI}/read`);
        expect(r.all).toEqual([`${SITE}/read/${ZHIZHAI}`]);
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
        mockGetCurrentJson.mockResolvedValue(null);
        expect((await run(`/item/${ZHIZHAI}/read?kind=collated&juan=011`)).all).toEqual([`${SITE}/item/${ZHIZHAI}`]);
    });

    it.each<[string, string]>([
        [`/read/${ZHIZHAI}/default`, `/read/${ZHIZHAI}`],
        [`/read/${ZHIZHAI}/default/003`, `/read/${ZHIZHAI}/003`],
        [`/read/${BOOK}/default/`, `/read/${BOOK}`],
    ])('主版本地址里写了 default：%s → 308 %s（只换算字符串，不查数据）', async (from, to) => {
        const r = await run(from);
        expect(r.status).toBe(308);
        expect(r.all).toEqual([`${SITE}${to}`]);
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
    });

    it.each([
        `/read/${ZHIZHAI}`,
        `/read/${ZHIZHAI}/003`,
        `/read/${ZHIZHAI}/wikisource`,
        `/read/${ZHIZHAI}/wikisource-2/003`,
        `/read/${ZHIZHAI}/Bad_Key`, // 形态不对：交给页面出真 404
        `/read/${ZHIZHAI}/a/b/c`,
        `/read/${ZHIZHAI}?utm_source=x`, // 没有旧的 kind／key／juan
    ])('不跳：%s', async (from) => {
        const r = await run(from);
        expect(r.status).toBe(200);
        expect(r.location).toBeNull();
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
    });

    it('/read/<id>?kind=… 但取 manifest 出错：307 条目页（阅读页是 ISR、不读查询串，不能交给页面，overview#322）', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        mockGetCurrentJson.mockRejectedValue(new Error('cos down'));
        const r = await run(`/read/${ZHIZHAI}?kind=collated&juan=011`);
        expect(r.status).toBe(307);
        expect(r.all).toEqual([`${SITE}/item/${ZHIZHAI}`]);
    });

    it('被并条目／草稿 id 的阅读页：中间件不查数据，放过（跳转由页面的提示页做）', async () => {
        const r = await run(`/read/${ZHIZHAI}/wikisource/003`, { 'sec-fetch-dest': 'document' });
        expect(r.status).toBe(200);
        expect(r.location).toBeNull();
        const d = await run('/read/11sjo49td25mt/wikisource/003', { 'sec-fetch-dest': 'document' });
        expect(d.status).toBe(200);
        expect(mockGetItem).not.toHaveBeenCalled();
        expect(mockResolvePromotion).not.toHaveBeenCalled();
    });

    it('阅读页的条目取数出错：放过交给页面', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        mockGetItem.mockRejectedValue(new Error('network down'));
        const r = await run(`/read/${ZHIZHAI}/003`);
        expect(r.status).toBe(200);
        expect(r.location).toBeNull();
    });

    it.each([
        ['/read/assistant', '/read/md/assistant'],
        ['/read/assistant.md', '/read/md/assistant'],
        ['/read/roadmap_overview.md', '/read/md/roadmap_overview'],
        ['/read/typesetting?x=1', '/read/md/typesetting'],
    ])('旧的说明页地址 %s → 308 %s', async (from, to) => {
        const r = await run(from);
        expect(r.status).toBe(308);
        expect(r.all).toEqual([`${SITE}${to}`]);
    });

    it('说明页新地址、不是说明页的名字都不动', async () => {
        for (const path of ['/read/md/assistant', '/read/md', '/read/not-a-page']) {
            const r = await run(path);
            expect(r.status).toBe(200);
        }
    });
});

describe('middleware.ssr：旧域名 → 新域名 301（overview#275）', () => {
    async function runOn(host: string, path: string, method = 'GET') {
        const { middleware } = await import('../middleware.ssr');
        const res = await middleware(new NextRequest(`https://${host}${path}`, { method, headers: { host } }));
        return { status: res.status, location: res.headers.get('location') };
    }
    it('旧域名任意页面 → 301 新域名同一路径，查询串保留，带横幅片段', async () => {
        expect(await runOn('www.kaiyuanguji.com', '/item/d59f20aowb9c?tab=lineage')).toEqual({
            status: 301,
            location: 'https://www.openguji.com/item/d59f20aowb9c?tab=lineage#from-kaiyuanguji',
        });
        expect((await runOn('www.kaiyuanguji.com', '/')).status).toBe(301);
        expect((await runOn('kaiyuanguji.com', '/robots.txt')).location).toBe('https://www.openguji.com/robots.txt#from-kaiyuanguji');
    });
    it('新域名裸域 → 301 www，不带片段', async () => {
        expect(await runOn('openguji.com', '/about')).toEqual({ status: 301, location: 'https://www.openguji.com/about' });
    });
    it('旧域名的接口与登录不跳；非 GET 不跳', async () => {
        expect((await runOn('www.kaiyuanguji.com', '/api/feedback')).status).toBe(200);
        expect((await runOn('www.kaiyuanguji.com', '/oauth/token', 'POST')).status).toBe(200);
        expect((await runOn('www.kaiyuanguji.com', '/about', 'POST')).status).toBe(200);
    });
    it('规范主机与测试站的普通页面放过，且条目／阅读处理的范围没变（首页带 ?id= 不被当成 /book-index）', async () => {
        expect((await runOn('www.openguji.com', '/about')).status).toBe(200);
        expect((await runOn('staging.kaiyuanguji.com', '/?id=d59f20aowb9c')).status).toBe(200);
    });
});
