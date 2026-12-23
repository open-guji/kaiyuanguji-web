/**
 * @jest-environment node
 */
// MIXED_USE_CHARS 是手抄 cv 混用字组登记表（config/near_groups/wenyi.json）的字：cv 新增混用组而这里没补，就报错。
// 联网读 cv 公开仓；取不到（离线、被限流）时跳过，不挡构建。
import https from 'node:https';
import { MIXED_USE_CHARS } from '../proofing';

const URL_ = 'https://raw.githubusercontent.com/open-guji/open-guji-cv/dev/config/near_groups/wenyi.json';

function get(url: string): Promise<string | null> {
    return new Promise(resolve => {
        const req = https.get(url, { timeout: 8000 }, res => {
            if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
            let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; }); res.on('end', () => resolve(s));
        });
        req.on('error', () => resolve(null));
        req.on('timeout', () => { req.destroy(); resolve(null); });
    });
}

describe('MIXED_USE_CHARS 对 cv wenyi.json', () => {
    it('登记表里的每个字都在 MIXED_USE_CHARS 里（缺了要补进 lib/proofing.ts）', async () => {
        const raw = await get(URL_);
        if (!raw) { console.warn('取不到 cv wenyi.json，跳过对表'); return; }
        const groups = (JSON.parse(raw) as { groups: Record<string, { chars: string[] }> }).groups;
        const missing = Object.values(groups).flatMap(g => g.chars).filter(c => !MIXED_USE_CHARS.has(c));
        expect(missing).toEqual([]);
    }, 20000);
});
