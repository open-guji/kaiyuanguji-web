/**
 * 旧地址 /book-index 的页面内跳转（12-23 起中间件整个退出，原来的服务端 308 改成浏览器里换算后 location.replace）。
 * 服务端只回 200，要看浏览器最终落在哪，所以放在有浏览器的 ui 用例里（contract 任务没有浏览器）。
 * 规则与单测见 nextjs/src/lib/book-index-redirect.ts。
 */
import { test, expect } from '../fixtures/test';
import { ANCHORS, TARGET } from '../fixtures/anchors';
import { SITE } from '../fixtures/site-profile';
import { requireNewTextData, requireUiVersion } from '../fixtures/preconditions';

test.describe('旧地址 /book-index 页面里自己跳', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有 /item/ 与阅读页路由`);

    test('?id=<正式 id> 站外来访：跳到 /item/<id>', async ({ page }) => {
        const id = ANCHORS.work.id;
        await page.goto(`${TARGET}/book-index?id=${id}`);
        await expect(page).toHaveURL(new RegExp(`/item/${id}$`), { timeout: 30_000 });
    });

    test('带白名单参数（tab/juan…）：跳到 /item/<id> 且参数原样带上（web#389）', async ({ page }) => {
        const id = ANCHORS.work.id;
        await page.goto(`${TARGET}/book-index?id=${id}&tab=books&juan=2`);
        await expect(page).toHaveURL(new RegExp(`/item/${id}\\?`), { timeout: 30_000 });
        const u = new URL(page.url());
        expect(u.searchParams.get('tab')).toBe('books');
        expect(u.searchParams.get('juan')).toBe('2');
    });

    test('无 id：跳到 /index，检索词带过去', async ({ page }) => {
        await page.goto(`${TARGET}/book-index?q=${encodeURIComponent('史記')}`);
        await expect(page).toHaveURL(new RegExp(`/index\\?q=${encodeURIComponent('史記')}$`), { timeout: 30_000 });
        await page.goto(`${TARGET}/book-index`);
        await expect(page).toHaveURL(/\/index$/, { timeout: 30_000 });
    });

    test('旧页签 ?tab=collated：读 manifest 一步跳到新阅读页地址，保留章号', async ({ page, request }) => {
        await requireUiVersion(request, '0.28.1', '统一阅读器 TextReader');
        const C = ANCHORS.collated;
        await requireNewTextData(request, C.id, '旧入口重定向');
        await page.goto(`${TARGET}/book-index?id=${C.id}&tab=collated&juan=${encodeURIComponent('juan/011.json')}`);
        // 整理本是 default 不列，落到维基版时地址带版本 key（/wikisource/011），所以 key 可有可无
        await expect(page).toHaveURL(new RegExp(`/read/${C.id}/(?:[a-z0-9-]+/)?011$`), { timeout: 30_000 });
    });

    // 詩序考（d59f2pra0vsw）：Work，条目 JSON 里没有 has_collated／has_text。旧页签地址不能跳只会 404 的阅读页：
    // 页面里读 manifest，没有文本就跳条目页（原来中间件 308 /item/<id>）
    const NO_CONTENT = 'd59f2pra0vsw';
    for (const tab of ['collated', 'fulltext']) {
        test(`条目没有这类内容：?id=${NO_CONTENT}&tab=${tab} → 条目页`, async ({ page }) => {
            await page.goto(`${TARGET}/book-index?id=${NO_CONTENT}&tab=${tab}`);
            await expect(page).toHaveURL(new RegExp(`/item/${NO_CONTENT}$`), { timeout: 30_000 });
        });
    }
});
