/**
 * 验收用例里的搜索接口桩（12-26，减少边缘函数调用）。
 *
 * 为什么：/api/search 与 /api/fulltext 是边缘函数，免费套餐的 CPU 额度按调用算。每次发版／数据发布的 verify 都要把它们打几十次
 * （a11y、中文简繁、首页输入联想……），这些用例只是借「搜索结果页长什么样」，不是在验搜索后端。
 *
 * 做法：默认把 /api/search 换成录好的真实响应（search-fixture.json，史記，各索引 5 条），/api/fulltext?op=status 回「关」（现有用例的断言按关写；开着时的界面由 fulltext.spec 自带的桩验）；
 * 真要验搜索的用例（search.spec、search-suggest.spec）在文件里 `test.use({ realSearch: true })`，照旧打真接口。
 * 后端本身由 contract/search-backend.spec.ts 每次真测，所以每次验收仍至少真实走到一次搜索。
 */
import type { BrowserContext, Route } from '@playwright/test';
import { readFileSync } from 'node:fs';

type Result = Record<string, unknown>;
const FIX = JSON.parse(readFileSync(new URL('./search-fixture.json', import.meta.url), 'utf8')) as Record<string, Result>;
const ALL = ['works', 'books', 'collections', 'entities'];

function wantedIndexes(url: URL, post: unknown): string[] {
    const q = post as { queries?: { indexUid?: string }[] } | undefined;
    if (q?.queries?.length) return q.queries.map((x) => x.indexUid || 'works');
    const one = url.searchParams.get('index');
    if (one) return [one];
    const many = url.searchParams.get('indexes');
    return many ? many.split(',') : ALL;
}

export async function stubSearchApi(context: BrowserContext): Promise<void> {
    await context.route('**/api/search**', async (route: Route) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.continue();
        const url = new URL(req.url());
        let post: unknown;
        try { post = req.method() === 'POST' ? JSON.parse(req.postData() || '{}') : undefined; } catch { post = undefined; }
        // 输入联想（不带 index／indexes 的四类分组请求）回空：和「搜索 L1 没结果」一样，不弹候选下拉，免得盖住提交按钮
        const suggest = !post && !url.searchParams.get('index') && !url.searchParams.get('indexes');
        const results = wantedIndexes(url, post).map((i) => (!suggest && FIX[i]) || { indexUid: i, hits: [], estimatedTotalHits: 0, limit: 5, offset: 0 });
        await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-search-cache': 'E2E-STUB' }, body: JSON.stringify({ results }) });
    });
    // 12-27 起前端读数据域名上的开关文件（不进边缘函数），旧的 /api/fulltext?op=status 一并桩掉
    await context.route('**/fulltext/switch.json*', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ enabled: false, reason: 'e2e-stub' }) }));
    await context.route('**/api/fulltext?op=status*', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false, reason: 'e2e-stub' }) }));
}
