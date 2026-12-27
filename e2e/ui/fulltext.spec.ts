/**
 * 正文搜索前端 —— mock 版验收（/search 页、阅读页 /read?q=、首页两个按钮）。
 *
 * 不依赖搜索后端：`/api/fulltext` 全部用 page.route 拦成固定响应（形状同 guji-text-search 规范 v1），
 * 运行时开关 `/api/fulltext?op=status` 也拦成 enabled:true，所以搜索机没上线时也能跑。
 * 只验前端：结果渲染与转义、点命中跳阅读页并出定位提示、续翻、空结果、错误文案、入口按钮。
 * 构建期总闸 NEXT_PUBLIC_FULLTEXT_TAB=0 时页面只出「即将开放」，整组跳过。
 */
import { test, expect, type Page } from '../fixtures/test';
import type { Route } from '@playwright/test';
import { ANCHORS, TARGET } from '../fixtures/anchors';
import { SITE } from '../fixtures/site-profile';

const C = ANCHORS.collated;
const Q = '王弼輔嗣';

function body(over: Record<string, unknown> = {}) {
    return {
        query: { q: Q, mode: 'plain', normalized: '王弼辅嗣', truncated: false, near_active: false },
        total: { passages: 1, books: 1, capped: false },
        groups: [{
            book_id: C.id,
            title: '示例書名<img src=x onerror=window.__xss=1>',
            hit_count: 1,
            group_capped: false,
            hits: [{
                id: `guji:${C.id}.default:001.1`,
                book_id: C.id,
                chapter: '001',
                seq: 1,
                label: '卷一',
                length: 40,
                matches: [{ start: 3, end: 7 }],
                snippet: '易類<script>window.__xss=1</script>，<mark>王弼輔嗣</mark>注。',
                url: `https://site.example/read/${C.id}/001?ft=001%3A3-7&ftq=${encodeURIComponent(Q)}`,
            }],
        }],
        next_cursor: null,
        ...over,
    };
}

/** 运行时开关（GET /api/fulltext?op=status）一律回开；返回 true 表示这次请求已答 */
function answerStatus(route: Route): boolean {
    if (new URL(route.request().url()).searchParams.get('op') !== 'status') return false;
    void route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true }) });
    return true;
}

async function mockFulltext(page: Page, status: number, json: unknown, headers: Record<string, string> = {}) {
    await page.route('**/api/fulltext*', (route) => {
        if (answerStatus(route)) return;
        return route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(json) });
    });
}

test.describe('正文搜索前端（mock）', () => {
    // 12-27 起前端读数据域名上的开关文件 fulltext/switch.json（不再打 /api/fulltext?op=status），一律回开
    test.beforeEach(async ({ page }) => {
        await page.route('**/fulltext/switch.json*', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ enabled: true }) }));
    });
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，不验正文搜索`);

    /** 总闸关 ⇒ 只有「即将开放」⇒ 跳过（不是失败） */
    async function openSearch(page: Page, path = `/search?q=${encodeURIComponent(Q)}`) {
        await page.goto(`${TARGET}${path}`);
        const off = await page.getByText(/即將開放|即将开放/).waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false);
        test.skip(off, '构建期总闸 NEXT_PUBLIC_FULLTEXT_TAB=0，正文搜索不渲染');
    }

    test('命中按书分组渲染，正文只有 <mark> 生效，标题与片段里的标签被转义', async ({ page }) => {
        await mockFulltext(page, 200, body());
        await openSearch(page);
        await expect(page.locator('mark', { hasText: Q })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText('示例書名<img', { exact: false })).toBeVisible();
        expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
        await expect(page.locator('main img[src="x"], main script')).toHaveCount(0);
    });

    test('命中链接留在本站、带 ft/ftq；点进阅读页后出现定位提示并可关闭', async ({ page }) => {
        await mockFulltext(page, 200, body());
        await openSearch(page);
        const link = page.locator(`a[href^="/read/${C.id}/001?ft="]`).first();
        await expect(link).toHaveAttribute('href', new RegExp(`/read/${C.id}/001\\?ft=001(:|%3A)3-7&ftq=`), { timeout: 30_000 });
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/read/${C.id}/001\\?.*ft=001(:|%3A)3-7`), { timeout: 30_000 });
        const hint = page.getByRole('status').filter({ hasText: /全文搜索/ });
        await expect(hint).toBeVisible({ timeout: 30_000 });
        await expect(hint).toContainText(Q);
        await hint.getByRole('button', { name: /關閉|关闭/ }).click();
        await expect(hint).toBeHidden();
    });

    test('next_cursor 时「再显示」带游标再取一次', async ({ page }) => {
        const cursors: string[] = [];
        await page.route('**/api/fulltext*', (route) => {
            if (answerStatus(route)) return;
            const u = new URL(route.request().url());
            cursors.push(u.searchParams.get('cursor') ?? '');
            const first = cursors.length === 1;
            route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body({ next_cursor: first ? 'C2' : null })) });
        });
        await openSearch(page);
        await page.getByRole('button', { name: /再顯示|再显示/ }).click();
        await expect.poll(() => cursors.length).toBe(2);
        expect(cursors[1]).toBe('C2');
    });

    test('无结果显示空状态文案', async ({ page }) => {
        await mockFulltext(page, 200, body({ groups: [], total: { passages: 0, books: 0, capped: false } }));
        await openSearch(page);
        await expect(page.getByText(/正文中沒有找到|正文中没有找到/)).toBeVisible({ timeout: 30_000 });
    });

    for (const [status, re, extra] of [
        [400, /換個字句|换个字句/, {}],
        [429, /搜索太頻繁|搜索太频繁/, { 'retry-after': '7' }],
        [503, /暫不可用|暂不可用/, {}],
    ] as const) {
        test(`接口 ${status} 给出对应提示，不白屏`, async ({ page }) => {
            await mockFulltext(page, status, { error: String(status) }, extra);
            await openSearch(page);
            await expect(page.getByRole('alert').filter({ hasText: re })).toBeVisible({ timeout: 30_000 });
        });
    }

    test('阅读页 /read?q=：检索框下方出结果，有「搜正文」「搜书目」两个按钮', async ({ page }) => {
        await mockFulltext(page, 200, body());
        await openSearch(page, `/read?q=${encodeURIComponent(Q)}`);
        await expect(page.locator('mark', { hasText: Q })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByRole('button', { name: /搜正文/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /搜書目|搜书目/ })).toBeVisible();
    });

    test('首页：「搜正文」去 /search', async ({ page }) => {
        await mockFulltext(page, 200, body());
        await page.goto(`${TARGET}/`);
        const btn = page.getByRole('button', { name: /搜正文/ });
        const shown = await btn.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
        test.skip(!shown, '构建期总闸关，首页只有一个「搜索」');
        await page.getByLabel('搜索古籍索引').fill('學而');
        await btn.click();
        await expect(page).toHaveURL(/\/search\?q=/, { timeout: 30_000 });
    });
});
