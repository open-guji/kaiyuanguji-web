/**
 * 贡献榜的边缘调用护栏（12-31 Sheldon：边缘函数不能被每个开页用户、爬虫快速调用）：
 * - 匿名（没有 kyg_in）打开首页、阅读首页、目录页、贡献榜页：对 /api/contrib-me 的请求数必须是 0；
 * - 榜单本身由浏览器直接向数据域取，不经 /api/ 边缘函数；
 * - 有登录提示（kyg_in）打开贡献榜页：仍是 0，点「看我的名次」最多调 1 次（接口回 401 也不影响页面）。
 *
 * 只发 GET（没有 session cookie，/api/contrib-me 回 401，不读库）。
 */
import { test, expect } from '../fixtures/test';
import { TARGET } from '../fixtures/anchors';
import { SITE } from '../fixtures/site-profile';

test.describe('贡献榜：不引发多余的边缘调用', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站`);

    for (const path of ['/', '/read', '/discuss', '/discuss?board=rank']) {
        test(`匿名打开 ${path}：0 次 /api/contrib-me`, async ({ page }) => {
            const hits: string[] = [];
            page.on('request', (r) => { if (r.url().includes('/api/contrib-me')) hits.push(r.url()); });
            await page.goto(`${TARGET}${path}`, { waitUntil: 'load' });
            await page.waitForLoadState('networkidle');
            expect(hits).toEqual([]);
        });
    }

    test('有 kyg_in 打开贡献榜页：点之前 0 次，点「看我的名次」最多 1 次', async ({ page, context }) => {
        const host = new URL(TARGET).hostname;
        await context.addCookies([{ name: 'kyg_in', value: '1', domain: host, path: '/' }]);
        const hits: string[] = [];
        page.on('request', (r) => { if (r.url().includes('/api/contrib-me')) hits.push(r.url()); });
        await page.goto(`${TARGET}/discuss?board=rank`, { waitUntil: 'load' });
        const btn = page.getByRole('button', { name: '看我的名次' });
        await expect(btn).toBeVisible();
        await page.waitForLoadState('networkidle');
        expect(hits).toEqual([]);
        await btn.click();
        // 这里没有真实登录：顶栏核实身份得 401 时会清掉 kyg_in，点按钮就不再发请求（提示去登录）；没清掉则发一次、回 401。两种都合规，上限是 1 次
        await expect(page.getByTestId('contrib-my').locator('span, p').first()).toBeVisible();
        await page.waitForLoadState('networkidle');
        expect(hits.length).toBeLessThanOrEqual(1);
    });
});
