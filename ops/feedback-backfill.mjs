#!/usr/bin/env node
/**
 * 反馈回填与对账（web_inbox 拆分第 2 步）：把 web_inbox 里 kv 的 fb_*／fbimg:* 搬进 Worker 的 feedback／feedback_image 表。
 *
 * 默认只读（对账）：读 KV 里的全部反馈与截图，与 Worker feedback 表逐条比对，只打印**计数与反馈 id**，
 * 绝不打印正文、联系方式、会员号（公开仓的日志谁都能看）。--apply 才写（幂等 upsert，按 id；截图随记录整组替换）。
 * reply／comments 不进 feedback 表：站方回复与读者评论搬进 discuss_reply（ref_kind=feedback），用确定的 id（dr_＋哈希），重跑不重复。
 *
 * 用法：WEB_INBOX_TOKEN=<web 或 main 角色令牌> node ops/feedback-backfill.mjs [--apply] [--json out.json]
 *       （WEB_INBOX_URL 默认 https://data.open-guji.com；读 feedback 表须 web／main 令牌，read／webinbox 读不了）
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { toFeedbackRow, postFeedbackOp, planReplySync, fromFeedbackRow } from '../edge-functions/api/feedback-store.js';

const COMPARE = ['type', 'status', 'content', 'subtype', 'category', 'page_url', 'resource_id', 'cell', 'contact', 'member', 'owner_hash', 'visibility', 'duplicate_of', 'assignee', 'claimed_at', 'routed_issue', 'resolved_ref', 'updated_by'];

const dec = (k) => String(k).replace(/~([0-9a-f]{4})~/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** 纯函数：KV 记录 + Worker 行 → 差异列名（不含值）。worker 为 undefined 表示缺。 */
export function diffRow(kvRec, worker) {
    if (!worker) return ['missing'];
    const want = toFeedbackRow(kvRec);
    const bad = COMPARE.filter((c) => String(want[c] ?? '') !== String(worker[c] ?? ''));
    if (Number(want.test) !== (worker.test ? 1 : 0)) bad.push('test');
    return bad;
}

const RT_FIELDS = ['id', 'type', 'content', 'status', 'pageUrl', 'resourceId', 'createdAt', 'subtype', 'category', 'contact', 'member', 'ownerHash', 'visibility', 'duplicateOf', 'assignee', 'routedIssue', 'resolvedRef', 'updatedBy', 'reply'];

/** d1 档读出来的记录（新表＋discuss_reply 拼回）与 KV 原记录逐字段比；只返回不同的字段名（纯函数）。 */
export function roundtripDiff(kvRec, item, replies) {
    const back = fromFeedbackRow(item, replies);
    const bad = RT_FIELDS.filter((k) => String(back[k] ?? (k === 'visibility' ? 'public' : '')) !== String(kvRec[k] ?? (k === 'visibility' ? 'public' : '')));
    const want = (kvRec.comments || []).map((c) => c.text);
    const got = (back.comments || []).map((c) => c.text);
    if (JSON.stringify(want) !== JSON.stringify(got)) bad.push('comments');
    if ((back.images?.length ?? 0) !== (kvRec.images?.length ?? 0)) bad.push('images');
    return bad;
}

const sha = (t) => createHash('sha256').update(t).digest('hex');
const detId = (...p) => `dr_${sha(p.join('|')).slice(0, 12)}`;

/** 记录的 reply／comments 还差哪些 discuss_reply 操作（评论改用确定 id，已搬过的算已有）；纯函数。 */
export function replyOps(rec, existing) {
    const withIds = { ...rec, comments: (Array.isArray(rec.comments) ? rec.comments : []).map((c, i) => ({ ...c, id: detId(rec.id, 'c', c.id ?? i) })) };
    const cred = sha('feedback-staff-reply').slice(0, 32); // 与 feedback-store.js staffCredHash 同一口径
    return planReplySync(withIds, existing, cred).map((o) => (o.op === 'add' && !o.id ? { ...o, id: detId(rec.id, 'staff') } : o));
}

export async function run({ base, token, apply = false, fetchImpl = fetch, out = console.log }) {
    const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'feedback-backfill/1' };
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
    const recs = new Map();
    for (const r of await readKv('fb_')) {
        try { const o = JSON.parse(r.value?.s ?? ''); if (o && o.id) recs.set(o.id, o); } catch { /* 坏行：对账里体现为 kv 多出的不可解析 */ }
    }
    const imgs = new Map();
    for (const r of await readKv('fbimg:')) {
        const m = /^fbimg:(fb_\d+_[a-z0-9]+):([0-2])$/.exec(dec(r.key));
        if (!m) continue;
        try { const o = JSON.parse(r.value?.s ?? ''); const a = imgs.get(m[1]) || []; a[Number(m[2])] = { mime: o.type, size: Math.ceil((o.data.length * 3) / 4), data: o.data }; imgs.set(m[1], a); } catch { /* 跳过 */ }
    }
    const postJson = async (url, body) => {
        const r = await fetchImpl(url, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error(`POST ${url.replace(base, '')} → ${r.status}`);
    };
    const res = { kv: recs.size, same: 0, missing: [], differ: [], imageMismatch: [], replyPending: [], roundtripDiffer: [], orphan: [], written: 0, repliesWritten: 0, failed: [] };
    for (const [id, rec] of recs) {
        let w;
        let existingReplies = [];
        try { const r = await getJson(`${base}/v1/web/feedback?id=${id}`); w = r.item; existingReplies = r.replies || []; } catch (e) { if (!/→ 404/.test(e.message)) throw e; }
        const d = diffRow(rec, w);
        const want = (imgs.get(id) || []).filter(Boolean);
        const imgBad = w && (w.images?.length ?? 0) !== want.length;
        const rops = replyOps(rec, existingReplies);
        let rtBad = false;
        if (w) { const rd = roundtripDiff(rec, w, existingReplies); if (rd.length) { rtBad = true; res.roundtripDiffer.push({ id, fields: rd }); } }
        if (rops.length) res.replyPending.push(id);
        if (!d.length && !imgBad && !rops.length && !rtBad) res.same += 1;
        else {
            if (d[0] === 'missing') res.missing.push(id); else if (d.length) res.differ.push({ id, cols: d });
            if (imgBad) res.imageMismatch.push(id);
            if (apply) {
                try {
                    if (d.length || imgBad) await postFeedbackOp({ base, token, fetchImpl }, { op: 'put', record: toFeedbackRow(rec), ...(want.length || w ? { images: want } : {}) });
                    for (const o of rops) { await postJson(`${base}/v1/web/discuss-reply`, { ...o, book: '', vol: '' }); res.repliesWritten += 1; }
                    res.written += 1;
                } catch (e) { res.failed.push({ id, error: e.message }); }
            }
        }
    }
    // 新表里有、KV 里没有的（切换后新写的、或读者删了而旧 KV 没删，或从别处写入）：只列 id，不自动删——删是隐私动作，人确认后再做
    let before = '';
    for (;;) {
        const p = await getJson(`${base}/v1/web/feedback?limit=200${before ? `&before=${before}` : ''}`);
        for (const it of p.items) if (!recs.has(it.id)) res.orphan.push(it.id);
        if (!p.next) break;
        before = p.next;
    }
    out(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...res }, null, 2));
    return res;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const token = process.env.WEB_INBOX_TOKEN || process.env.FEEDBACK_ADMIN_TOKEN;
    if (!token) { console.error('没有令牌（WEB_INBOX_TOKEN）'); process.exit(1); }
    const base = (process.env.WEB_INBOX_URL || 'https://data.open-guji.com').replace(/\/+$/, '');
    const j = process.argv.indexOf('--json');
    const res = await run({ base, token, apply: process.argv.includes('--apply') });
    if (j > 0) writeFileSync(process.argv[j + 1], JSON.stringify(res, null, 2));
    process.exit(res.failed.length ? 1 : 0);
}
