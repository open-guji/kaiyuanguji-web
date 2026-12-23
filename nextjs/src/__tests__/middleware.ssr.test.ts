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
    };
}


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

describe('middleware.ssr：旧域名 → 新域名 301（overview#275）', () => {
    async function runOn(host: string, path: string, method = 'GET') {
        const { middleware } = await import('../middleware.ssr');
        const res = await middleware(new NextRequest(`https://${host}${path}`, { method, headers: { host } }));
        return { status: res.status, location: res.headers.get('location') };
    }
    it('旧域名任意页面 → 301 新域名同一路径，查询串保留，带横幅片段', async () => {
        expect(await runOn('www.kaiyuanguji.com', '/index?tab=work')).toEqual({
            status: 301,
            location: 'https://www.openguji.com/index?tab=work#from-kaiyuanguji',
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
    it('规范主机与测试站的普通页面放过（首页带 ?id= 不被当成 /book-index）', async () => {
        expect((await runOn('www.openguji.com', '/about')).status).toBe(200);
        expect((await runOn('staging.kaiyuanguji.com', '/?id=d59f20aowb9c')).status).toBe(200);
    });
});

describe('middleware.ssr：匹配范围（12-23：/read、/item 退出中间件，每个请求少一次边缘函数调用）', () => {
    beforeEach(() => { mockGetItem.mockReset(); mockGetCurrentJson.mockReset(); });
    it('matcher 只含目录页、/index、sitemap，不含 /read 与 /item', async () => {
        const { config } = await import('../middleware.ssr');
        expect(config.matcher).toEqual(['/book-index', '/index', '/sitemap-index.xml', '/sitemaps/:name']);
    });
    it('/read、/item 即使直接交给中间件也原样放过（不再换算旧地址、不查数据）', async () => {
        for (const path of ['/item/d59f20aowb9c?tab=collated&x=1', '/read/d59f20aowb9c/default/003', '/read/d59f20aowb9c?kind=collated', '/read/assistant']) {
            const r = await run(path);
            expect({ path, status: r.status, location: r.location }).toEqual({ path, status: 200, location: null });
        }
        expect(mockGetItem).not.toHaveBeenCalled();
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
    });
});
