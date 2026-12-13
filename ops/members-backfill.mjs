#!/usr/bin/env node
/**
 * 成员回填与对账（成员独立库第 2 步）：把 web_inbox 里 kv 的 member:<邮箱>／membercode:<号> 搬进 Worker 的 member 表（认证库 openguji-auth）。
 *
 * 默认只读（对账）：读 KV 成员与会员号索引，与 /v1/members?list=1 逐人比对，只打印**计数与差异列名**，
 * 绝不打印邮箱、昵称、会员号（公开仓的日志谁都能看）。--apply 才写（import＝INSERT OR IGNORE，保留原会员号／joinedAt／tokenVersion；重跑不覆盖已有行）。
 * 没有会员号的墓碑／老成员在 --apply 时由本脚本发一个新号（与 feedback.js 同一算法）。
 *
 * 用法：WEB_INBOX_TOKEN=<web 或 main 角色令牌> node ops/members-backfill.mjs [--apply]
 */
import { pathToFileURL } from 'node:url';

const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const W = [1, 3, 5, 7, 9, 11, 13];
const check = (b) => ALPHA[W.reduce((s, w, i) => s + w * ALPHA.indexOf(b[i]), 0) % 32];
export const validCode = (c) => typeof c === 'string' && /^[0-9A-HJKMNP-TV-Z]{8}$/.test(c) && check(c.slice(0, 7)) === c[7];
export function newCode(rand = (n) => crypto.getRandomValues(new Uint8Array(n))) {
    const body = Array.from(rand(7), (x) => ALPHA[x & 31]).join('');
    return body + check(body);
}
const dec = (k) => String(k).replace(/~([0-9a-f]{4})~/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const ROLES = ['reader', 'reviewer', 'editor', 'admin', 'internal'];

/** KV 成员记录 → import 行（纯函数）。code 缺或不合法时返回 needCode=true，由调用方发号。 */
export function toImportRow(email, m, code) {
    const removed = !!m._deleted;
    const joined = Number(m.joinedAt ?? m.deletedAt ?? 0) || 0;
    return {
        code: validCode(code) ? code : '',
        email,
        role: ROLES.includes(m.role) ? m.role : 'reader',
        token_version: Number.isInteger(m.tokenVersion) && m.tokenVersion > 0 ? m.tokenVersion : 1,
        verified: m.verified === true ? 1 : 0,
        nickname: typeof m.nickname === 'string' && m.nickname && !m.nickname.includes('@') ? m.nickname.slice(0, 60) : null,
        uid_alias: typeof m.uid === 'string' ? m.uid : null,
        joined_at: joined,
        invited_by: typeof m.invitedBy === 'string' ? m.invitedBy : null,
        removed_at: removed ? Number(m.deletedAt) || joined || 1 : null,
        removed_by: removed && typeof m.deletedBy === 'string' ? m.deletedBy : null,
        updated_at: Number(m.updatedAt) || joined,
    };
}
const COMPARE = ['code', 'role', 'token_version', 'verified', 'nickname', 'uid_alias', 'joined_at', 'invited_by', 'removed_at', 'removed_by'];
export const diffCols = (want, got) => (got ? COMPARE.filter((c) => String(want[c] ?? '') !== String(got[c] ?? '')) : ['missing']);

export async function run({ base, token, apply = false, fetchImpl = fetch, out = console.log, rand }) {
    const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'members-backfill/1' };
    const getJson = async (url) => {
        const r = await fetchImpl(url, { headers: H });
        if (!r.ok) throw new Error(`GET ${url.replace(base, '')} → ${r.status}`);
        return r.json();
    };
    const readKv = async (prefix) => {
        const rows = [];
        let after = 0;
        for (;;) {
            const p = await getJson(`${base}/v1/web/inbox?${new URLSearchParams({ kind: 'kv', prefix, limit: '500', after: String(after) })}`);
            rows.push(...(p.items || []));
            if (!p.hasMore) return rows;
            after = p.next;
        }
    };
    const codeIndex = new Map(); // 号 → 邮箱
    for (const r of await readKv('membercode:')) codeIndex.set(dec(r.key).slice('membercode:'.length), String(r.value?.s ?? ''));
    const kv = new Map();
    const unparsable = [];
    for (const r of await readKv('member:')) {
        const email = dec(r.key).slice('member:'.length).toLowerCase();
        try { const o = JSON.parse(r.value?.s ?? ''); if (o && typeof o === 'object') kv.set(email, o); else unparsable.push(1); } catch { unparsable.push(1); }
    }
    const worker = new Map();
    for (let after = ''; ;) {
        const p = await getJson(`${base}/v1/members?list=1&limit=500${after ? `&after=${after}` : ''}`);
        for (const it of p.items) worker.set(it.email, it);
        if (!p.next) break;
        after = p.next;
    }
    const res = { kv_members: kv.size, kv_codes: codeIndex.size, unparsable: unparsable.length, tombstones: 0, no_code: 0, code_index_mismatch: 0, same: 0, missing: 0, differ: [], orphan: 0, written: 0, failed: [] };
    const used = new Set([...codeIndex.keys(), ...[...kv.values()].map((m) => m.code)]);
    const toWrite = [];
    for (const [email, m] of kv) {
        if (m._deleted) res.tombstones += 1;
        let code = validCode(m.code) ? m.code : '';
        if (code && codeIndex.get(code) !== email) res.code_index_mismatch += 1;
        if (!code) {
            const w = worker.get(email);
            if (w) code = w.code; // 已搬过的以库里的号为准
            else { res.no_code += 1; if (apply) { do { code = newCode(rand); } while (used.has(code)); used.add(code); } }
        }
        const row = toImportRow(email, m, code);
        const d = diffCols(row, worker.get(email));
        if (!d.length) res.same += 1;
        else if (d[0] === 'missing') { res.missing += 1; if (row.code) toWrite.push(row); }
        else res.differ.push({ cols: d });
    }
    for (const e of worker.keys()) if (!kv.has(e)) res.orphan += 1; // 库里有而 KV 没有：切换后新注册的或手工加的，只计数
    if (apply) {
        for (let i = 0; i < toWrite.length; i += 100) {
            const chunk = toWrite.slice(i, i + 100);
            const r = await fetchImpl(`${base}/v1/members`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'import', members: chunk }) });
            if (r.ok) res.written += (await r.json()).inserted ?? 0;
            else res.failed.push({ chunk: i, status: r.status });
        }
    }
    out(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...res }, null, 2));
    return res;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const token = process.env.WEB_INBOX_TOKEN || process.env.FEEDBACK_ADMIN_TOKEN;
    if (!token) { console.error('没有令牌（WEB_INBOX_TOKEN）'); process.exit(1); }
    const base = (process.env.WEB_INBOX_URL || 'https://data.open-guji.com').replace(/\/+$/, '');
    const res = await run({ base, token, apply: process.argv.includes('--apply') });
    process.exit(res.failed.length ? 1 : 0);
}
