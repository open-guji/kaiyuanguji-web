/**
 * @jest-environment node
 *
 * 邊緣調用護栏（12-31 Sheldon：邊緣函數不能被每個開頁用戶、爬蟲快速調用）：
 *  - /api/contrib-me 這個地址只許出現在 lib/contrib.ts；
 *  - lib/contrib.ts（榜單、我的名次的客戶端）只許被貢獻榜相關的幾個組件引用，頁眉、佈局、首頁、閱讀頁、條目頁、目錄頁都不許碰。
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const SRC = join(__dirname, '..');
function walk(dir: string, out: string[] = []): string[] {
    for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'node_modules') walk(p, out); }
        else if (/\.(ts|tsx)$/.test(n)) out.push(p);
    }
    return out;
}
const rel = (f: string) => relative(SRC, f).split('\\').join('/');
const files = walk(SRC);

/** 允許引用 lib/contrib 的文件：討論區榜單頁／書內榜、賬號頁的「我的貢獻」 */
const ALLOWED_IMPORTERS = ['app/discuss/ContribBoard.tsx', 'app/account/AccountClient.tsx'];

describe('貢獻榜邊緣調用護栏', () => {
    it("'/api/contrib-me' 只出現在 lib/contrib.ts", () => {
        const bad = files.filter((f) => rel(f) !== 'lib/contrib.ts' && readFileSync(f, 'utf8').includes('/api/contrib-me')).map(rel);
        expect(bad).toEqual([]);
    });
    it('只有白名單組件引用 lib/contrib（頁眉、佈局、首頁、閱讀頁、條目頁都不許）', () => {
        const importers = files.filter((f) => rel(f) !== 'lib/contrib.ts' && /from\s+['"](@\/lib\/contrib|\.\.?\/(?:.*\/)?contrib)['"]/.test(readFileSync(f, 'utf8'))).map(rel).sort();
        expect(importers).toEqual([...ALLOWED_IMPORTERS].sort());
    });
    it('全站佈局裏掛的只有只聽頁面事件的 AwardToast，沒有網絡請求', () => {
        const toast = readFileSync(join(SRC, 'components/common/AwardToast.tsx'), 'utf8');
        expect(toast).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon/);
        expect(toast).not.toMatch(/lib\/contrib['"]/);
    });
});
