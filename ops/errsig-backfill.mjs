#!/usr/bin/env node
/**
 * 错误签名处理状态回填（web_inbox 拆分）：kv 的 errsig_<sig>（Admin 错误页「按签名标记已处理」）→ Worker /v1/web/ops 的 log_sig 表。
 * 原样搬 sig、state、at、by 与原过期时间；幂等（按 sig 覆盖）。默认只读对账，--apply 才写。日志只打计数。
 *
 * 用法：WEB_INBOX_TOKEN=<web 或 main 令牌> node ops/errsig-backfill.mjs [--apply]
 */
import { pathToFileURL } from 'node:url';

export async function run({ base, token, apply = false, fetchImpl = fetch, out = console.log, nowMs = Date.now() }) {
    const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'errsig-backfill/1' };
    const getJson = async (url) => {
        const r = await fetchImpl(url, { headers: H });
        if (!r.ok) throw new Error(`GET ${url.replace(base, '')} → ${r.status}`);
        return r.json();
    };
    const rows = [];
    for (let after = 0; ;) {
        const p = await getJson(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', prefix: 'errsig_', limit: '500', after: String(after) })}`);
        rows.push(...(p.items || []));
        if (!p.hasMore) break;
        after = p.next;
    }
    const want = new Map();
    let expired = 0, bad = 0;
    for (const r of rows) {
        if (r.value?.exp && r.value.exp < nowMs) { expired += 1; continue; }
        try {
            const o = JSON.parse(r.value?.s ?? '');
            const sig = String(o.sig || r.key.slice('errsig_'.length));
            if (o.state !== 'open' && o.state !== 'resolved') throw new Error('state');
            want.set(sig, { sig, state: o.state, by: String(o.by || ''), at_ms: Number(o.at) || r.ts, exp_ms: r.value?.exp || (Number(o.at) || r.ts) + 90 * 86400000 });
        } catch { bad += 1; }
    }
    const have = new Map((await getJson(`${base}/v1/web/ops?what=sig`)).items.map((i) => [i.sig, i]));
    const differ = [...want.values()].filter((w) => { const h = have.get(w.sig); return !h || h.state !== w.state || h.by !== w.by || h.at_ms !== w.at_ms || h.exp_ms !== w.exp_ms; });
    const res = { mode: apply ? 'apply' : 'dry-run', kvRows: rows.length, expired, unparsable: bad, toSync: want.size, same: want.size - differ.length, differ: differ.length, onlyInTable: [...have.keys()].filter((k) => !want.has(k)).length, written: 0, failed: 0 };
    if (apply) {
        for (const w of differ) {
            const r = await fetchImpl(`${base}/v1/web/ops`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'sig_state', ...w }) });
            if (r.ok) res.written += 1; else res.failed += 1;
        }
    }
    out(JSON.stringify(res, null, 2));
    return res;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const token = process.env.WEB_INBOX_TOKEN;
    if (!token) { console.error('没有令牌（WEB_INBOX_TOKEN）'); process.exit(1); }
    const base = (process.env.WEB_INBOX_URL || 'https://data.open-guji.com').replace(/\/+$/, '');
    const res = await run({ base, token, apply: process.argv.includes('--apply') });
    process.exit(res.failed || res.unparsable ? 1 : 0);
}
