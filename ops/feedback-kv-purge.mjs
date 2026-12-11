#!/usr/bin/env node
/**
 * 清掉 web_inbox 里 kind=kv 的旧反馈行（fb_*／fbimg:*）——web_inbox 拆分第 2 步收尾（Sheldon 12-11 点头「删掉」）。
 *
 * 安全闸：先跑一遍 feedback-backfill 的只读对账；只有「KV 每条记录在新表里都有、逐字段读回一致、回复已搬、图数相同、
 * 且 KV 里没有解析不了的坏行」才删，否则一行不删、退出码 1。默认 dry-run；--apply 才真删。日志只打计数。
 * 删之前须已有私有备份（含读者联系方式，不进公开仓）。
 *
 * 用法：WEB_INBOX_TOKEN=<web 或 main 令牌> node ops/feedback-kv-purge.mjs [--apply]
 */
import { pathToFileURL } from 'node:url';
import { run } from './feedback-backfill.mjs';

export async function purge({ base, token, apply = false, fetchImpl = fetch, out = console.log }) {
    const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'feedback-kv-purge/1' };
    const keys = [];
    for (const prefix of ['fb_', 'fbimg:']) {
        let after = 0;
        for (;;) {
            const r = await fetchImpl(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', prefix, limit: '500', after: String(after) })}`, { headers: H });
            if (!r.ok) throw new Error(`list ${prefix} → ${r.status}`);
            const p = await r.json();
            keys.push(...(p.items || []).map((i) => i.key));
            if (!p.hasMore) break;
            after = p.next;
        }
    }
    const fbKeys = keys.filter((k) => k.startsWith('fb_')).length;
    const quiet = () => {};
    const g = await run({ base, token, apply: false, fetchImpl, out: quiet });
    const problems = ['missing', 'differ', 'imageMismatch', 'replyPending', 'roundtripDiffer', 'failed'].filter((k) => g[k].length);
    if (g.same !== g.kv) problems.push('same≠kv');
    if (g.kv !== fbKeys) problems.push('unparsable_rows');
    const res = { mode: apply ? 'apply' : 'dry-run', kvRecords: g.kv, same: g.same, orphanInNewTable: g.orphan.length, fbKeys, fbimgKeys: keys.length - fbKeys, blocked: problems, deleted: 0, failed: 0 };
    if (!problems.length && apply) {
        for (const key of keys) {
            const r = await fetchImpl(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', key })}`, { method: 'DELETE', headers: H });
            if (r.ok) res.deleted += 1; else res.failed += 1;
        }
    }
    out(JSON.stringify(res, null, 2));
    return res;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const token = process.env.WEB_INBOX_TOKEN;
    if (!token) { console.error('没有令牌（WEB_INBOX_TOKEN）'); process.exit(1); }
    const base = (process.env.WEB_INBOX_URL || 'https://data.open-guji.com').replace(/\/+$/, '');
    const res = await purge({ base, token, apply: process.argv.includes('--apply') });
    process.exit(res.blocked.length || res.failed ? 1 : 0);
}
