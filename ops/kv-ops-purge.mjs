#!/usr/bin/env node
/**
 * 清掉 web_inbox（kind=kv）里已迁走的运维旧行（web_inbox 拆分第 3 步收尾，Sheldon 12-11 点头「可以删」）：
 *   err_*（已进 app_log）、ratelimit:*、oauth_code_jti:*（短命数据，已改走 Worker 新表）。
 * 另删 `ERROR_VIEW_TOKEN` 这一行（令牌误存在业务表；代码只读环境变量，Admin 12-11 确认无人读写；不做备份，免得把令牌抄进文件）。
 * 另删 `notify:feedback`（旧反馈通知游标，11-22 后无人读写，Admin 12-12 确认不用）。
 * 另删 errsig_*（已迁 Worker log_sig，Admin 12-12 实测新口、Sheldon 12-13 点头；备份在项目私有目录）：只删签名已在 log_sig 里的。
 * 另删已过期的 invite:*（网站改为开放注册，Sheldon 12-13 点头；备份在项目私有目录）：只删 expires 已过的。
 * 安全闸：err_ 行只有「同 id 已在 app_log 里」才删，否则跳过并计数；默认 dry-run；日志只打计数。删之前须已有私有备份。
 *
 * 用法：WEB_INBOX_TOKEN=<web 或 main 令牌> node ops/kv-ops-purge.mjs [--apply]
 */
import { pathToFileURL } from 'node:url';

export async function purge({ base, token, apply = false, fetchImpl = fetch, out = console.log }) {
    const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'kv-ops-purge/1' };
    const getJson = async (url) => {
        const r = await fetchImpl(url, { headers: H });
        if (!r.ok) throw new Error(`GET ${url.replace(base, '')} → ${r.status}`);
        return r.json();
    };
    const listKv = async (prefix) => {
        const keys = [];
        const rows = [];
        for (let after = 0; ;) {
            const p = await getJson(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', prefix, limit: '500', after: String(after) })}`);
            keys.push(...(p.items || []).map((i) => i.key));
            rows.push(...(p.items || []));
            if (!p.hasMore) return Object.assign(keys, { rows });
            after = p.next;
        }
    };
    const errKeys = (await listKv('err_')).filter((k) => /^err_\d{13}_/.test(k));
    const inTable = new Set();
    for (let before = ''; errKeys.length;) { // kv 里已没有 err_ 行时不必翻整张 app_log
        const p = await getJson(`${base}/v1/web/ops?${new URLSearchParams({ what: 'log', limit: '500', ...(before ? { before } : {}) })}`);
        for (const i of p.items) inTable.add(i.id);
        if (!p.next) break;
        before = p.next;
    }
    const safeErr = errKeys.filter((k) => inTable.has(k));
    const rl = await listKv('ratelimit:');
    const jti = await listKv('oauth_code_jti:');
    const tokenRow = (await listKv('ERROR_VIEW_TOKEN')).filter((k) => k === 'ERROR_VIEW_TOKEN');
    const notifyRow = (await listKv('notify:feedback')).filter((k) => k === 'notify:feedback');
    const sigKeys = (await listKv('errsig_')).filter((k) => /^errsig_[A-Za-z0-9_-]{4,64}$/.test(k));
    const sigInTable = new Set(sigKeys.length ? ((await getJson(`${base}/v1/web/ops?what=sig`)).items || []).map((i) => i.sig) : []);
    const safeSig = sigKeys.filter((k) => sigInTable.has(k.slice('errsig_'.length)));
    const nowSec = Date.now() / 1000;
    const invRows = (await listKv('invite:')).rows;
    const expiredInv = invRows.filter((r) => { try { const v = JSON.parse(r.value.s); return Number(v.expires) > 0 && Number(v.expires) < nowSec; } catch { return false; } }).map((r) => r.key);
    const todo = [...safeErr, ...rl, ...jti, ...tokenRow, ...notifyRow, ...safeSig, ...expiredInv];
    const res = { mode: apply ? 'apply' : 'dry-run', errRows: errKeys.length, errInTable: safeErr.length, errSkipped: errKeys.length - safeErr.length, ratelimitRows: rl.length, jtiRows: jti.length, tokenRows: tokenRow.length, notifyRows: notifyRow.length, sigRows: sigKeys.length, sigInTable: safeSig.length, sigSkipped: sigKeys.length - safeSig.length, inviteRows: invRows.length, inviteExpired: expiredInv.length, deleted: 0, failed: 0 };
    if (apply) {
        let i = 0;
        const worker = async () => {
            while (i < todo.length) {
                const key = todo[i++];
                const r = await fetchImpl(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', key })}`, { method: 'DELETE', headers: H });
                if (r.ok) res.deleted += 1; else res.failed += 1;
            }
        };
        await Promise.all(Array.from({ length: 8 }, worker));
    }
    out(JSON.stringify(res, null, 2));
    return res;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const token = process.env.WEB_INBOX_TOKEN;
    if (!token) { console.error('没有令牌（WEB_INBOX_TOKEN）'); process.exit(1); }
    const base = (process.env.WEB_INBOX_URL || 'https://data.open-guji.com').replace(/\/+$/, '');
    const res = await purge({ base, token, apply: process.argv.includes('--apply') });
    process.exit(res.failed ? 1 : 0);
}
