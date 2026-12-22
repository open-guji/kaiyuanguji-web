/**
 * 图文对读 /read/96mid1ogzk/003（四庫總目 vol03，overview#421）：点字高亮书影、滚动翻页、悬停专名出摘要卡并跳条目。
 *
 * 只在全栈站跑；前端须 >= 对读版 book-index-ui。
 * 数据（新结构文本，章条目声明 char_file／cord_file，对应 003.char.json、003.cord.json 等）没上线时整组跳过。
 * 书影来自数据域名（新旧两个都算，manifest 里的图片地址仍是旧数据域名）的 IIIF（overview#388），页序见 cord 每页的 canvas（overview#425）。
 */
import { test, expect, type Page } from '../fixtures/test';
import { TARGET } from '../fixtures/anchors';
import { DATA_ORIGIN, LEGACY_DATA_ORIGIN, hostOf } from '../../config/hosts.mjs';
import { SITE } from '../fixtures/site-profile';
import { ensureProperNamesFull, requireChapterCord, requireNewTextData, requireUiVersion, setReaderSettings } from '../fixtures/preconditions';

const BOOK = '96mid1ogzk';
const PATH = `${TARGET}/read/${BOOK}/03`;   // 册号两位（12-09 数据改名，旧的 003 会被阅读页改写成 03）
/** 带书影翻页／缩放（overview#425）的 book-index-ui 版本；bim 实际发版号定了以后核对这里 */
const MIN_UI = '0.45.0';
/**
 * 003 的页序按殿本换图源后的新页表（siku-qiefen-v2，108 页，seq＝页号）：第 1 页就是卷首有字页，
 * 全册只有第 56 页（原书空白页）无字。换源前（99 册上线前）的旧页表多出书脊签、封面签条两页，页号整体差 2。
 */
const FIRST_TEXT_PAGE = '1';
/** 全册唯一无字页 */
const BLANK_PAGE = 56;
/** 无字页进书影翻页（bim#126）所在的 book-index-ui 版本 */
const NO_TEXT_PAGE_UI = '0.66.38';
/** 「标点」等按钮补 aria-pressed、起始页在渲染阶段定（bim#129）所在的版本；发版后按实际版本号核对 */
const ARIA_PRESSED_UI = '0.46.1';
/** 标点 pos=before 修复所在的 book-index-ui 版本（bim#124 发版后核对） */
const FIX_POS_UI = '0.45.1';

/** 当前书影页（书影区标牌「第 N 頁」上的 data-warp-page） */
const warpPage = (page: Page) => page.locator('[data-warp-page]').first();

async function openDuidu(page: Page) {
    // 12-08 起书影图源改探测 Commons：CI（美国 runner）连得上 Commons 就读 Commons，下面「来自数据域名」的断言会红；
    // 这里固定读本站图（存的偏好 og_facsimile_src=own）。要测 Commons 路径的用例自己带 ?img=commons
    await page.addInitScript(() => { try { localStorage.setItem('og_facsimile_src', 'own'); } catch { /* ignore */ } });
    await page.goto(PATH);
    await expect(page.locator('[data-char-id]').first()).toBeVisible({ timeout: 60_000 });
    // 起始页是第一个有字的页（第 3 页）：先等书影区定下来再往下做，不读开头那一瞬的过渡页号
    await expect(warpPage(page)).toHaveAttribute('data-warp-page', FIRST_TEXT_PAGE, { timeout: 30_000 });
    // 专名线在章节有专名数据时默认开（ui 0.47.2），没按下才点，免得点成关；对读正文的实体标注跟着它走
    await setReaderSettings(page, true);   // 专名线、标点在右侧「阅读设置」侧栏里（overview#463）
    await ensureProperNamesFull(page);
    await setReaderSettings(page, false);
    await settled(page);
}

/**
 * 等页面「静下来」：开专名线会让整章三万个字重画，主线程忙好几秒，这期间排版位移、滚动锚定、迟到的滚动事件
 * 都会改页码与滚动位置。后面的操作若紧跟着开线就做，在慢机器（CI）上偶发被这些迟到的事情带偏。
 * 判据：专名线已画出，且书影页码与滚动位置连续 600ms 不变。
 */
async function settled(page: Page) {
    await expect(page.locator('.bim-et').first()).toBeAttached({ timeout: 30_000 });
    let last = '';
    let since = Date.now();
    await expect.poll(async () => {
        const now = await page.evaluate(() => `${document.querySelector('[data-warp-page]')?.getAttribute('data-warp-page')}|${Math.round(scrollY)}`);
        if (now !== last) { last = now; since = Date.now(); }
        return Date.now() - since >= 600;
    }, { timeout: 30_000, intervals: [100] }).toBe(true);
}

/**
 * 书影真的画上了。书影画布是 WebGL，页面里读不了像素，只能截图：整幅一个颜色（图没加载成功、还是空画布）
 * 的 PNG 压缩后只有几百字节，一页古籍书影有几万字节以上。
 */
const PAINTED_MIN_BYTES = 8_000;
async function expectFacsimilePainted(page: Page) {
    await expect.poll(async () => (await page.locator('.bim-zp canvas').first().screenshot()).length, {
        timeout: 15_000,
        message: '书影画布上没有画出图像（截图几乎是纯色）',
    }).toBeGreaterThan(PAINTED_MIN_BYTES);
}

test.describe('图文对读（vol03）', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有阅读页路由`);
    test.beforeEach(async ({ request }) => {
        await requireUiVersion(request, MIN_UI, '图文对读');
        await requireNewTextData(request, BOOK, '图文对读（新结构文本）');
        // 对读与否看数据层上有没有这章的 cord（线上文本在 h1 哈希寻址里，不能读站内 /data/items/...）
        await requireChapterCord(request, BOOK, 3, '图文对读（第 3 章的 cord）');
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
        // 翻页后正文要滚到新页、书影与字体陆续到位，版面会挪几下；等页码与滚动位置静下来再按下一个键，
        // 并按「现在在哪页」算上一页，不假设一定停在 before+1（慢机器上偶发被迟到的滚动事件改回上一页）
        await settled(page);
        const cur = Number(await warpPage(page).getAttribute('data-warp-page'));
        await page.keyboard.press('ArrowLeft');
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(cur - 1));
    });

    test('第 1 页就有字：对读从第 1 页起，书影「上一页」不可用', async ({ page }) => {
        await openDuidu(page);
        await expect(page.getByTestId('facsimile-prev')).toBeDisabled();
        await expect(page.locator('[data-page-section="1"]')).toHaveCount(1);
        await expect(page.locator('[data-char-id^="1:"]').first()).toBeAttached();
    });

    test('「标点」「专名线」按钮带 aria-pressed，点一下状态跟着变', async ({ page, request }) => {
        await requireUiVersion(request, ARIA_PRESSED_UI, '标点按钮 aria-pressed');
        await openDuidu(page);
        await setReaderSettings(page, true);
        const punct = page.locator('button[title="切换外挂现代断句标点"]');
        await expect(punct).toHaveAttribute('aria-pressed', 'true');
        await punct.click();
        await expect(punct).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator('.guji-text-punct')).toHaveCount(0);
        await punct.click();
        await expect(punct).toHaveAttribute('aria-pressed', 'true');
        // 专名线：openDuidu 已经打开到「完整」档（ui ≥ 0.50.0 三档：不显示／精简／完整）
        const names = page.getByRole('group', { name: /^(专名线|專名線)$/ });
        const full = names.getByRole('button', { name: /^完整$/ });
        const off = names.getByRole('button', { name: /^(不显示|不顯示)$/ });
        await expect(full).toHaveAttribute('aria-pressed', 'true');
        await off.click();
        await expect(off).toHaveAttribute('aria-pressed', 'true');
        await expect(full).toHaveAttribute('aria-pressed', 'false');
    });

    test('空白页（第 56 页）：从有字页翻过去书影没有字框，正文滚到「暫無錄文」占位条；再翻到第 57 页正文滚过去', async ({ page, request }) => {
        await requireUiVersion(request, NO_TEXT_PAGE_UI, '无字页进书影翻页');
        await openDuidu(page);
        // 空白页前一页（第 55 页）只有页尾 2 个字，点它会被滚动定位带到后面的页；从再前一页点字、翻到第 55 页
        const ch = page.locator(`[data-char-id^="${BLANK_PAGE - 2}:"]`).first();
        await ch.scrollIntoViewIfNeeded();
        await ch.click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(BLANK_PAGE - 2));
        await page.getByTestId('facsimile-next').click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(BLANK_PAGE - 1));
        await settled(page);
        await page.getByTestId('facsimile-next').click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(BLANK_PAGE));
        await expect(page.locator('.bim-zp canvas')).toBeVisible();
        await expectFacsimilePainted(page);
        await expect(page.locator('.bim-zp svg rect')).toHaveCount(0);
        // 无字页在正文里是占位条（ui ≥ 0.66.38），书影翻到它正文跟着滚过去
        const stub = page.locator(`[data-page-section="${BLANK_PAGE}"][data-empty-page]`);
        await expect(stub).toHaveCount(1);
        await expect.poll(() => stub.evaluate((el) => Math.round(el.getBoundingClientRect().top)), { timeout: 10_000 }).toBeLessThan(300);
        await page.getByTestId('facsimile-next').click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(BLANK_PAGE + 1));
        await expect.poll(() => page.locator(`[data-char-id^="${BLANK_PAGE + 1}:"]`).first().evaluate((el) => Math.round(el.getBoundingClientRect().top)), { timeout: 10_000 }).toBeLessThan(300);
        // 翻回有字页：字框又有了
        for (let i = 0; i < 3; i++) await page.getByTestId('facsimile-prev').click();
        await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(BLANK_PAGE - 2));
        await page.locator(`[data-char-id^="${BLANK_PAGE - 2}:"]`).nth(5).click();
        await expect(page.locator('svg rect[data-selected="true"]').first()).toBeVisible();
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

    test('逐页点字 103–108：书影页码对、字框出现、画面是该页自己的 canvas（换源后一页一图，无 a–d 拆页）', async ({ page }) => {
        await openDuidu(page);
        const seen: string[] = [];
        // 一页一图（读本站阅读档）：地址里是 leaf 号；国内单版整页（bim:cos，srcbw/WYG-SKQS-0001-<页号>）：合扫的几页共用一张整页图，记 `sheet:<页号>`
        page.on('request', (r) => {
            const m = r.url().match(/iiif\/96mid1ogzk\/03\/(?:[a-z0-9]+\/)?(\d{4}[a-d]?)\/full/);
            if (m) seen.push(m[1]);
            const c = r.url().match(/iiif\/96mid1ogzk\/03\/srcbw\/[A-Z0-9-]+-(\d+)\/full/);
            if (c) seen.push(`sheet:${c[1]}`);
        });
        for (const pg of [103, 104, 105, 106, 107, 108]) {
            const ch = page.locator(`[data-char-id^="${pg}:5:"]`).first();
            await ch.scrollIntoViewIfNeeded();
            await ch.click();
            await expect(warpPage(page)).toHaveAttribute('data-warp-page', String(pg));
            await expect(page.locator('svg rect[data-selected="true"]').first()).toBeVisible();
        }
        // 页号＝canvas seq，画面按 cord 的 canvas 取
        // 单版整页下 103–106 共用整页图 176、107–108 用 177；每页仍各自一个 canvas（上面 data-warp-page 已断言）
        const perPage = ['0103', '0104', '0105', '0106', '0107', '0108'].every((id) => seen.includes(id));
        const wholeSheets = seen.includes('sheet:176') && seen.includes('sheet:177');
        expect(perPage || wholeSheets).toBe(true);
        // 没有合扫拆页的 a–d 后缀
        expect(seen.filter((id) => /[a-d]$/.test(id))).toEqual([]);
    });

    test('繁简切换：对读正文跟着转，锚点不变', async ({ page }) => {
        await openDuidu(page);
        const para = () => page.locator('[data-char-id="2:1:5"]').evaluate((e) => e.textContent);
        expect(await para()).toBe('时');
        // 顶栏快捷的字形三态「原｜繁｜简」（ui ≥ 0.52.1 取代原来的繁／简单键）
        await page.getByRole('group', { name: /^字形$/ }).getByRole('button', { name: /^通行繁[體体]$/ }).click();
        await expect.poll(para).toBe('時');
        await expect(page.locator('[data-char-id="2:1:5"]')).toHaveCount(1);
    });

    test('标点开关：关掉后没有标点，打开后回来', async ({ page }) => {
        await openDuidu(page);
        const punct = page.locator('.guji-text-punct');
        await expect.poll(() => punct.count()).toBeGreaterThan(100);
        await setReaderSettings(page, true);
        const btn = page.locator('button[title="切换外挂现代断句标点"]');
        await btn.click();
        await expect(punct).toHaveCount(0);
        await btn.click();
        await expect.poll(() => punct.count()).toBeGreaterThan(100);
    });

    test('专名线：人名、地名单线，书名波浪线（0.54.1 起地名不再双线，overview#503）', async ({ page, request }) => {
        await requireUiVersion(request, '0.54.1', '地名单线');
        await openDuidu(page);
        const style = (cls: string) => page.locator(`.bim-et-${cls}`).first().evaluate((e) => {
            const cs = getComputedStyle(e);
            return `${cs.textDecorationLine}/${cs.textDecorationStyle}`;
        });
        // ui 0.59.0 起书名默认用书名号、不画线；这里看波浪线，先切到「波浪线」（已是波浪线时点了不变）
        await setReaderSettings(page, true);
        await page.getByRole('group', { name: /^(书名样式|書名樣式)$/ }).getByRole('button', { name: /^(波浪线|波浪線)$/ }).click();
        await setReaderSettings(page, false);
        await expect.poll(() => style('people')).toBe('underline/solid');
        await expect.poll(() => style('place')).toBe('underline/solid');
        await expect.poll(() => style('work')).toBe('underline/wavy');
    });

    test('书名号位置：《 在书名第一个字之前，单字书名《彖》不是「彖《》」', async ({ page, request }) => {
        // 标点 pos=before 的修复（bim PR #124）发版后才有；版本号以实际发版为准
        await requireUiVersion(request, FIX_POS_UI, '标点 pos=before');
        await openDuidu(page);
        // ui 0.50.0–0.58.x 书名默认用波浪线、隐去《》（0.59.0 起默认书名号）；这里要看《》的位置，确保在「书名号」
        await setReaderSettings(page, true);
        await page.getByRole('group', { name: /^(书名样式|書名樣式)$/ }).getByRole('button', { name: /^(书名号|書名號)$/ }).click();
        await setReaderSettings(page, false);
        // 2:1:17 彖 的标点：《 pos=before、》 pos=after（003.punct.json）
        const para = await page.locator('[data-char-id="2:1:17"]').evaluate((e) => e.closest('p')!.textContent ?? '');
        expect(para).toContain('孔子《彖》、《象》传');
        expect(para).toContain('元苏天爵《文类》，明刘昌《中州文表》');
        // 1:6:14–15「元史」整词书名，《 在首字之前
        const p3 = await page.locator('[data-char-id="1:6:14"]').evaluate((e) => e.closest('p')!.textContent ?? '');
        expect(p3).toContain('具《元史》本传');
    });
});
