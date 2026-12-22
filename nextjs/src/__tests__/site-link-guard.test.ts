/**
 * @jest-environment node
 *
 * 站内链接一律走 components/common/SiteLink（默认不预取）：直接 import 'next/link' 会让页面重新产生一堆 RSC 预取请求，
 * 回源到 Pages 的量翻倍（见 SiteLink 的注释）。
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

function walk(dir: string, out: string[] = []): string[] {
    for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'node_modules') walk(p, out); }
        else if (/\.(ts|tsx)$/.test(n)) out.push(p);
    }
    return out;
}

describe('站内链接默认不预取', () => {
    it("除 SiteLink 本身，源码里没有 import 'next/link'", () => {
        const bad = walk(join(__dirname, '..')).filter((f) => !f.endsWith('SiteLink.tsx') && /from\s+['"]next\/link['"]/.test(readFileSync(f, 'utf8')));
        expect(bad).toEqual([]);
    });
});
