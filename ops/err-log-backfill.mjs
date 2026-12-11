#!/usr/bin/env node
/**
 * 错误日志回填与对账（web_inbox 拆分第 3 步）：把 web_inbox kind=kv 里还没过期的 err_* 记录搬进 Worker 的 app_log 表。
 * 默认只读：数 kv 里有多少条、Worker 里已有多少条（同一批 id），只打印计数。--apply 才写（INSERT OR IGNORE，重跑不重复；每批 ≤100 条）。
 * 日志只打印计数，不打印错误内容、IP、UA。clientIp 搬进去时变成加盐哈希（同 err-log-store.js），不存原文。
 *
 * 用法：WEB_INBOX_TOKEN=<web 或 main 令牌> node ops/err-log-backfill.mjs [--apply]
 */
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { toLogRecord } from '../edge-functions/api/err-log-store.js';

const dec = (k) => String(k).replace(/~([0-9a-f]{4})~/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

export async function run({ base, token, apply = false, fetchImpl = fetch, out = console.log, nowMs = Date.now() }) {
    const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'err-log-backfill/1' };
    const getJson = async (url) => {
        const r = await fetchImpl(url, { headers: H });
        if (!r.ok) throw new Error(`GET ${url.replace(base, '')} → ${r.status}`);
        return r.json();
    };
    const rows = [];
    for (let after = 0; ;) {
        const p = await getJson(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', prefix: 'err_', limit: '500', after: String(after) })}`);
        rows.push(...(p.items || []));
        if (!p.hasMore) break;
        after = p.next;
    }
    const salt = token;
    const ipHash = (ip) => (ip ? `h:${createHash('sha256').update(`${salt}|${ip}`).digest('hex').slice(0, 12)}` : '');
    const records = [];
    let expired = 0, unparsable = 0;
    for (const r of rows) {
        if (r.value?.exp && r.value.exp < nowMs) { expired += 1; continue; }
        try {
            const rec = JSON.parse(r.value?.s ?? '');
            if (!rec || typeof rec !== 'object') throw new Error('bad');
            rec.id = dec(r.key);
            if (!rec.message) rec.message = '(空)';
            records.push(toLogRecord(rec, rec.clientIp ? ipHash(rec.clientIp) : undefined));
        } catch { unparsable += 1; }
    }
    const res = { mode: apply ? 'apply' : 'dry-run', kvRows: rows.length, expired, unparsable, toImport: records.length, written: 0, failed: 0, inTable: null };
    if (apply) {
        for (let i = 0; i < records.length; i += 100) {
            const r = await fetchImpl(`${base}/v1/web/ops`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'log', records: records.slice(i, i + 100) }) });
            if (r.ok) res.written += Math.min(100, records.length - i); else res.failed += Math.min(100, records.length - i);
        }
    }
    // 对账：这批记录里最早的时间起，表里的总条数（含入库后新写的，所以只会 ≥ toImport 对应部分）
    const minTs = records.reduce((m, r) => Math.min(m, r.ts_ms), Infinity);
    if (Number.isFinite(minTs)) res.inTable = (await getJson(`${base}/v1/web/ops?${new URLSearchParams({ what: 'log', summary: '1', since: String(minTs) })}`)).total;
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
