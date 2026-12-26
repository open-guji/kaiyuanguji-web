/**
 * 正文搜索探活 —— 与 search-l1.spec.ts 同一层（degradable），不阻断部署验收。
 *
 * 12-26 起 ui 用例把 /api/fulltext?op=status 换成桩（减少边缘函数调用，见 fixtures/search-stub.ts），
 * 所以每次验收真打正文接口的只剩这里：开关 ＋ 一条固定热查询（共 2 次调用）。
 * 正文搜索挂了不影响书目检索，所以只报告、不挡发版。
 */
import { test, expect } from '../fixtures/test';
import { TARGET } from '../fixtures/anchors';

const Q = '學而時習之';

test.describe('正文搜索 — /api/fulltext → 上海 Manticore（可降级，不阻断部署）', () => {
    test('开关开着，热查询能召回正文段', async ({ request }) => {
        const st = await request.get(`${TARGET}/api/fulltext`, { params: { op: 'status', _: String(Date.now()) }, timeout: 15_000 });
        expect(st.status(), `op=status 返回 ${st.status()}`).toBe(200);
        const sj = await st.json();
        test.skip(sj?.enabled !== true, `正文搜索开关关着（${sj?.reason ?? '无原因'}），不验查询`);

        const res = await request.get(`${TARGET}/api/fulltext`, { params: { q: Q, mode: 'plain', group: 'book', limit: '3', per_book: '1' }, timeout: 30_000 });
        expect(res.status(), `/api/fulltext 返回 ${res.status()}；503=搜索机不可用，504=超时`).toBe(200);
        const body = await res.json();
        expect(body?.total?.passages ?? 0, `「${Q}」召回 0 段`).toBeGreaterThan(0);
        expect(body?.groups?.[0]?.title, '结果缺书名（读 titles.json 失败时没有）').toBeTruthy();
    });
});
