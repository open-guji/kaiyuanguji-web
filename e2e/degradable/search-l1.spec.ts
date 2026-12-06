/**
 * 搜索 L1 探活 —— 独立 project，**不阻断部署验收**。
 *
 * L1 = 站点 /api/search 边缘代理 → 上海搜索机 search-api（Postgres，search-pg/）。
 * Meili 2026-11-30 下线，原来直连 Meili 的探活每次都红，2026-12-06 改成走站点自己的 /api/search。
 *
 * L1 是**可降级依赖**：它挂了前端自动切到 L2（ui/search.spec.ts、contract/search-backend.spec.ts 是硬门禁），
 * 所以这一组仍然跑、仍然报告，但不把一次部署判为失败（verify.yml 里步骤级 continue-on-error）。
 *
 * 判读：
 *   L1 红 + L2 绿 + ui/search 绿  → 搜索走降级路径，用户无感，择机修
 *   L1 红 + L2 红                → 搜索真的要挂了，紧急
 */
import { test, expect } from '../fixtures/test';
import { TARGET, SEARCH_QUERIES, ANCHORS } from '../fixtures/anchors';

const INDEXES = ['works', 'books', 'collections', 'entities'] as const;

/** 加随机后缀的查询绕开边缘缓存（缓存命中时源站挂了也是 200）：后缀用空格隔开，不影响召回 */
const fresh = (q: string) => `${q} ${Date.now() % 100000}`;

test.describe('搜索 L1 — /api/search → search-api（可降级，不阻断部署）', () => {
    for (const { q, label } of SEARCH_QUERIES) {
        test(`${label}查询「${q}」能召回结果`, async ({ request }) => {
            const res = await request.get(`${TARGET}/api/search`, {
                params: { q, index: 'works', limit: '5', _: String(Date.now()) },
                timeout: 15_000,
            });
            expect(res.status(), `/api/search 返回 ${res.status()}；503=search-api 不可用或没配 SEARCH_PG_URL`).toBe(200);
            expect(res.headers()['x-search-backend']).toBe('pg');
            const body = await res.json();
            expect(body.results?.[0]?.hits?.length ?? 0, `「${q}」召回 0 条`).toBeGreaterThan(0);
        });
    }

    test('四类索引一次查询都能答（缓存外）', async ({ request }) => {
        const res = await request.get(`${TARGET}/api/search`, {
            params: { q: fresh(ANCHORS.work.title), limit: '1' },
            timeout: 15_000,
        });
        expect(res.status(), `/api/search 返回 ${res.status()}`).toBe(200);
        const cache = res.headers()['x-search-cache'];
        expect(['MISS', 'HIT', 'STALE']).toContain(cache);
        const { results = [] } = await res.json();
        expect(results.map((r: { indexUid: string }) => r.indexUid)).toEqual([...INDEXES]);
    });

    /**
     * 排序契约：搜书名不会报错，只会把正主排到后面——比报错更难发现。
     * 用史記锚：同名《史記》有六部，司馬遷那部必须在前 5。
     */
    for (const { q, label } of [
        { q: ANCHORS.work.title, label: '繁体' },
        { q: ANCHORS.work.titleSimplified, label: '简体' },
    ]) {
        test(`${label}搜「${q}」时 ${ANCHORS.work.author} 本排在首屏`, async ({ request }) => {
            const res = await request.get(`${TARGET}/api/search`, {
                params: { q, index: 'works', limit: '5' },
                timeout: 15_000,
            });
            expect(res.status(), `搜索返回 ${res.status()}`).toBe(200);
            const { results = [] } = await res.json();
            const hits = results[0]?.hits ?? [];
            expect(hits.length, `「${q}」召回 0 条`).toBeGreaterThan(0);
            expect(
                hits.some((h: { id: string }) => h.id === ANCHORS.work.id),
                `「${q}」前 5 条里没有 ${ANCHORS.work.author}《${ANCHORS.work.title}》（${ANCHORS.work.id}），实得：`
                + hits.map((h: { title?: string; author?: string }) => `${h.title}/${h.author || '?'}`).join('、'),
            ).toBeTruthy();
        });
    }
});
