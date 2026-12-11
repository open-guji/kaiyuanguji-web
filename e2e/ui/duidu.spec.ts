/**
 * 图文对读 /read/96mid1ogzk/002（overview#389 A7）：点字高亮书影、滚动翻页、悬停专名出摘要卡并跳条目。
 *
 * 只在全栈站跑；前端须 >= 对读版 book-index-ui。
 * 数据（新结构文本，章条目声明 char_file／cord_file，对应 002.char.json、002.cord.json 等）没上线时整组跳过。
 * 书影来自数据域名（新旧两个都算，manifest 里的图片地址仍是旧数据域名）的 IIIF（overview#388），页序见 cord 每页的 canvas（overview#425）。
 */
import { test, expect, type Page } from '../fixtures/test';
import { TARGET } from '../fixtures/anchors';
import { DATA_ORIGIN, LEGACY_DATA_ORIGIN, hostOf } from '../../config/hosts.mjs';
import { SITE } from '../fixtures/site-profile';
import { ensureProperNamesFull, requireChapterCord, requireNewTextData, requireUiVersion, setReaderSettings } from '../fixtures/preconditions';

const BOOK = '96mid1ogzk';
const PATH = `${TARGET}/read/${BOOK}/02`;   // 册号两位（12-09 数据改名，旧的 002 会被阅读页改写成 02）
/** 带书影翻页／缩放（overview#425）的 book-index-ui 版本；bim 实际发版号定了以后核对这里 */
const MIN_UI = '0.45.0';

/** 当前书影页（书影区标牌「第 N 頁」上的 data-warp-page） */
const warpPage = (page: Page) => page.locator('[data-warp-page]').first();

async function openDuidu(page: Page) {
    // 12-08 起书影图源改探测 Commons：CI（美国 runner）连得上 Commons 就读 Commons，下面「来自数据域名」的断言会红；
    // 这里固定读本站图（存的偏好 og_facsimile_src=own）。要测 Commons 路径的用例自己带 ?img=commons
    await page.addInitScript(() => { try { localStorage.setItem('og_facsimile_src', 'own'); } catch { /* ignore */ } });
    await page.goto(PATH);
    await expect(page.locator('[data-char-id]').first()).toBeVisible({ timeout: 60_000 });
    // 专名线在章节有专名数据时默认开（ui 0.47.2），没按下才点，免得点成关；对读正文的实体标注跟着它走
    await setReaderSettings(page, true);   // 专名线、标点在右侧「阅读设置」侧栏里（overview#463）
    await ensureProperNamesFull(page);
    await setReaderSettings(page, false);
}

test.describe('图文对读', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有阅读页路由`);
    test.beforeEach(async ({ request }) => {
        await requireUiVersion(request, MIN_UI, '图文对读');
        await requireNewTextData(request, BOOK, '图文对读（新结构文本）');
        // 对读与否看数据层上有没有这章的 cord（线上文本在 h1 哈希寻址里，不能读站内 /data/items/...）
        await requireChapterCord(request, BOOK, 2, '图文对读（第 2 章的 cord）');
    });

    test('点字：书影上出现高亮框，书影页＝该字所在页', async ({ page }) => {
        await openDuidu(page);
        const ch = page.locator('[data-char-id^="20:"]').first();
        await ch.scrollIntoViewIfNeeded();
        await ch.click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', '20');
        await expect(page.locator('svg rect[data-selected="true"]').first()).toBeVisible();
    });

    test('正文滚到下一页，书影页码跟着变', async ({ page }) => {
        await openDuidu(page);
        const before = Number(await warpPage(page).getAttribute('data-warp-page'));
        const target = page.locator(`[data-char-id^="${before + 3}:"]`).first();
        await target.scrollIntoViewIfNeeded();
        await expect.poll(async () => Number(await warpPage(page).getAttribute('data-warp-page')), { timeout: 15_000 })
            .toBeGreaterThan(before);
    });

    test('书影翻页按钮：翻一页，书影页码加一，正文滚到该页开头', async ({ page }) => {
        await openDuidu(page);
        const before = Number(await warpPage(page).getAttribute('data-warp-page'));
        await page.getByTestId('facsimile-next').click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(before + 1));
        // 该页首字在视口上部（页首已被滚到参考线上方不远处），而不是只改了书影。
        // 看首字不看页 section：分叶线关（ui 0.59.0 起默认）时该页首段并进上一页，section 顶边在并走的段落之后
        await expect.poll(async () => page.locator(`[data-char-id^="${before + 1}:"]`).first().evaluate((el) => {
            const top = el.getBoundingClientRect().top;
            return top >= -2 && top <= 200;
        }), { timeout: 10_000 }).toBe(true);
        // 反方向
        await page.getByTestId('facsimile-prev').click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(before));
    });

    test('键盘翻页只在书影区聚焦时响应，正文区的方向键不翻页', async ({ page }) => {
        await openDuidu(page);
        const before = Number(await warpPage(page).getAttribute('data-warp-page'));
        await page.locator('[data-char-id]').first().click();
        await page.keyboard.press('ArrowRight');
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(before));
        await page.getByTestId('facsimile-panel').focus();
        await page.keyboard.press('ArrowRight');
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(before + 1));
        await page.keyboard.press('ArrowLeft');
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(before));
    });

    test('Ctrl＋滚轮缩放后：拖动不选字，点字框仍能定位正文；双击复位', async ({ page }) => {
        await openDuidu(page);
        const box = page.locator('.bim-zp');
        await expect(box).toHaveAttribute('data-zoom', '1.00');
        const b = (await box.boundingBox())!;
        const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        await page.mouse.move(cx, cy);
        // 不带 Ctrl 的滚轮不缩放（只管换页／滚动）；Ctrl＋滚轮才缩放
        await page.mouse.wheel(0, -600);
        await expect(box).toHaveAttribute('data-zoom', '1.00');
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -600);
        await page.keyboard.up('Control');
        await expect.poll(async () => Number(await box.getAttribute('data-zoom'))).toBeGreaterThan(1.5);
        // 拖动：平移，不触发选字
        await page.mouse.down();
        await page.mouse.move(cx - 60, cy - 40, { steps: 6 });
        await page.mouse.up();
        await expect(page.locator('svg rect[data-selected="true"]')).toHaveCount(0);
        // 点一个落在书影区内的字框 → 选中并定位正文
        const pt = await page.evaluate(() => {
            const area = document.querySelector('.bim-zp')!.getBoundingClientRect();
            for (const r of Array.from(document.querySelectorAll('.bim-zp svg rect'))) {
                const q = r.getBoundingClientRect();
                const x = q.x + q.width / 2, y = q.y + q.height / 2;
                if (q.width > 4 && x > area.x + 10 && x < area.right - 10 && y > area.y + 10 && y < area.bottom - 10) return { x, y };
            }
            return null;
        });
        expect(pt).not.toBeNull();
        await page.mouse.click(pt!.x, pt!.y);
        await expect(page.locator('svg rect[data-selected="true"]').first()).toBeVisible();
        await expect(page.locator('.guji-text-char.is-selected').first()).toBeVisible();
        // 双击复位
        await page.mouse.dblclick(cx, cy);
        await expect(box).toHaveAttribute('data-zoom', '1.00');
    });

    test('书影来自数据域名，不读站内 /facsimiles/', async ({ page }) => {
        const imgs: string[] = [];
        page.on('request', (r) => { if (r.resourceType() === 'image') imgs.push(r.url()); });
        await openDuidu(page);
        await expect.poll(() => imgs.some((u) => [DATA_ORIGIN, LEGACY_DATA_ORIGIN].some((o) => u.includes(`${hostOf(o)}/iiif/`)))).toBe(true);
        expect(imgs.filter((u) => u.includes('/facsimiles/'))).toEqual([]);
    });

    test('悬停已收录的专名出摘要卡；点字只高亮不跳，Ctrl 点击才进条目页', async ({ page }) => {
        await openDuidu(page);
        const link = page.locator('a.bim-et[href^="/item/"]').first();
        await link.scrollIntoViewIfNeeded();
        await link.hover();
        await expect(page.getByRole('tooltip')).toBeVisible();
        const href = await link.getAttribute('href');
        // 点专名里的字：照常点字，留在阅读页
        await link.locator('[data-char-id]').first().click();
        await expect(page).toHaveURL(PATH);
        await expect(warpPage(page)).toBeVisible();
        // Ctrl 点击：条目页在新标签页打开，阅读页不动
        const popup = page.context().waitForEvent('page');
        await link.locator('[data-char-id]').first().click({ modifiers: ['Control'] });
        const np = await popup;
        await expect.poll(() => np.url(), { timeout: 15_000 }).toMatch(new RegExp(`${href}$`));
        await expect(page).toHaveURL(PATH);
    });
});
