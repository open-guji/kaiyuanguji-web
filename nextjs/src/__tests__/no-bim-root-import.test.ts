/**
 * book-index-ui 子入口 lint：网站代码不再从包的根入口 `'book-index-ui'` import。
 * 根入口会把整个包的导出摆在一起，只为兼容旧调用方保留；按用途走子入口，页面才只带自己用到的模块：
 *   core（无 React 数据层）／reader（阅读器）／browse（目录、详情、检索、首页）／common（i18n、主题、反馈、通用小部件）；
 *   另有 storage、editor、variant-supplement 等。
 * 新加的导出不知道在哪个子入口，看包内 `ui/src/*-entry.ts`。没有例外清单。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(process.cwd(), 'src');

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
            if (name === 'node_modules' || name === '__tests__') continue;
            walk(full, out);
        } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
    }
    return out;
}

describe('book-index-ui 子入口 lint：不从根入口 import', () => {
    it("src 里没有 from 'book-index-ui'（根入口）", () => {
        const hits: string[] = [];
        for (const file of walk(SRC)) {
            readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
                if (/(from|import\()\s*['"]book-index-ui['"]/.test(line)) hits.push(`${relative(SRC, file)}:${i + 1}  ${line.trim()}`);
            });
        }
        expect(hits).toEqual([]);
    });
});
