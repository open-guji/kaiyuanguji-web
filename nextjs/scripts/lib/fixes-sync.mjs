/**
 * fixes-sync.mjs — 读者改字／一段有问题／专名意见（/api/charfix 的 cf:／cs:／ce: 记录）每日进中心库、发公开清单（GUJI-597 反馈设计第四节）
 *
 *   opinions 段：网站管理读 /api/charfix?book=&kind=char|span|entity（读的是中心库 `/v1/web/inbox` 的 charfix，Worker 存在 feedback 表）→ 中心库 feedback/lists/web/<书>/fixes.jsonl
 *               （旧快照 ∪ 收件箱，同一条以收件箱为准）。manager `guji opinions ingest` 现在缺省直接读收件箱，这份快照主要给下面的公开清单用
 *   publish 段：中心库 fixes.jsonl → COS [前缀/]proof/fixes/<书>.json（公开：去掉 voter 原值、正文脱敏、不带时间戳以外的来源信息）
 *   状态回写（M11 B2，GUJI-714）：cv `guji opinions publish-status` 写的中心库 feedback/lists/web/<书>/status.jsonl
 *               （一行 {v, book, volume, target, state, version?, reason?, reply?, opinions, ts}）→ 与 KV 现状比，不同的才
 *               POST /api/fixes；publish 段把它并进公开清单 threads[<册>][<target>].status（与 /api/fixes 同形）
 * 网站（国内站）不写中心库：写中心库的是本 Action。纯函数在这里，单测见 fixes-sync.test.mjs。
 */
import { cellOrder } from './proofing-sync-plan.mjs';
import { desensitizeText } from '../../../edge-functions/api/feedback.js';
import { validateTeamWrite, toPublicFix, fixAt, targetOf } from '../../../edge-functions/api/fixes.js';

// 公开形、起始格位、target 与实时读 /api/fixes 共用一份（2026-12-04 起；原先这里抄了一份，voter 会员号的 6 位取法与实时读不一致）
export { toPublicFix, fixAt, targetOf };

export const FIX_KINDS = ['char', 'span', 'entity'];
/** /api/thread 管理读的两类：表态（同意／有不同看法）、回复 */
export const THREAD_KINDS = ['vote', 'reply'];
const RE_BOOK = /^[0-9a-z]{4,24}$/;

export function fixesSnapshotPath(book) {
    if (!RE_BOOK.test(book)) throw new Error(`book 无效：${book}`);
    return `feedback/lists/web/${book}/fixes.jsonl`;
}

export function threadsSnapshotPath(book) {
    if (!RE_BOOK.test(book)) throw new Error(`book 无效：${book}`);
    return `feedback/lists/web/${book}/threads.jsonl`;
}

/** 站方隐藏单：一行一个 id（fixId 或 threadId），# 起为注释。公开清单里不出这些条目 */
export function hiddenListPath(book) {
    if (!RE_BOOK.test(book)) throw new Error(`book 无效：${book}`);
    return `feedback/lists/web/${book}/hidden.txt`;
}

/** 意见处理结论（cv `guji opinions publish-status` 写，本 Action 只读） */
export function statusListPath(book) {
    if (!RE_BOOK.test(book)) throw new Error(`book 无效：${book}`);
    return `feedback/lists/web/${book}/status.jsonl`;
}

export function parseHidden(text) {
    return new Set((text || '').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean));
}

export function fixesPublicKey(book) {
    if (!RE_BOOK.test(book)) throw new Error(`book 无效：${book}`);
    return `fixes/${book}.json`;
}

/** 一条记录的身份（与 KV key 同口径：同来源对同一处再提是覆盖） */
export function fixId(r) {
    if (!r || typeof r !== 'object' || typeof r.voter !== 'string' || typeof r.volume !== 'string') return null;
    if (r.kind === 'char' && typeof r.cell_id === 'string') return `cf|${r.volume}|${r.text_version}|${r.cell_id}|${r.voter}`;
    if (r.kind === 'span' && typeof r.start === 'string' && typeof r.end === 'string') return `cs|${r.volume}|${r.text_version}|${r.start}-${r.end}|${r.sub}|${r.voter}`;
    if (r.kind === 'entity' && typeof r.entity_id === 'string') return `ce|${r.volume}|${r.entity_id}|${r.voter}`;
    return null;
}

/** 讨论一条的身份：表态同来源同处覆盖；回复按时间追加 */
export function threadId(r) {
    if (!r || typeof r !== 'object' || typeof r.voter !== 'string' || typeof r.volume !== 'string' || typeof r.target !== 'string') return null;
    if (r.stance === 'agree' || r.stance === 'disagree') return `tv|${r.volume}|${r.target}|${r.voter}`;
    if (r.stance === 'reply' && typeof r.ts === 'number') return `tm|${r.volume}|${r.target}|${r.ts}|${r.voter}`;
    return null;
}

/** 键排序后序列化（同内容 → 同字节，KV 键序不同也一样） */
function canon(v) {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
    return v;
}

function cmpFix(x, y) {
    if (x.volume !== y.volume) return x.volume < y.volume ? -1 : 1;
    const c = cellOrder(fixAt(x), fixAt(y));
    if (c) return c;
    const a = fixId(x), b = fixId(y);
    return a < b ? -1 : a > b ? 1 : 0;
}

function parseLines(text) {
    const out = [];
    let bad = 0;
    for (const line of (text || '').split('\n')) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { bad++; }
    }
    return { records: out, bad };
}

/**
 * 合成新快照：旧快照 ∪ KV，同 fixId 以 KV 为准。只收本书、身份认得出的记录。
 * @returns {{text, total, added, updated, kept, dropped}}
 */
export function mergeFixes(oldText, kvItems, book, idOf = fixId) {
    const byId = new Map();
    for (const r of parseLines(oldText).records) {
        const id = r?.book_id === book ? idOf(r) : null;
        if (id) byId.set(id, canon(r));
    }
    const oldIds = new Set(byId.keys());
    const seen = new Set();
    let added = 0, updated = 0, dropped = 0;
    for (const raw of kvItems || []) {
        const id = raw?.book_id === book ? idOf(raw) : null;
        if (!id) { dropped++; continue; }
        seen.add(id);
        const rec = canon(raw);
        const prev = byId.get(id);
        if (!prev) added++;
        else if (JSON.stringify(prev) !== JSON.stringify(rec)) updated++;
        byId.set(id, rec);
    }
    const kept = [...oldIds].filter((k) => !seen.has(k)).length;
    const all = idOf === fixId ? [...byId.values()].sort(cmpFix) : [...byId.entries()].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map((e) => e[1]);
    const text = all.map((r) => JSON.stringify(r)).join('\n') + (all.length ? '\n' : '');
    return { text, total: all.length, added, updated, kept, dropped };
}

const clean = (s) => (typeof s === 'string' && s ? desensitizeText(s) : undefined);

/**
 * 快照原文 → 公开清单 JSON 原文：{book, volumes: {<册>: [条目，按格位排]}, threads: {<册>: {<target>: {agree, disagree, replies}}}}。
 * 不带生成时间（内容不变则字节不变，按 md5 跳过上传）。hidden 里的意见、回复不出；表态只出计数。
 */
export function buildPublicFixes(snapshotText, book, threadsText = '', hidden = new Set(), statusText = '') {
    const recs = parseLines(snapshotText).records.filter((r) => r?.book_id === book && fixId(r) && !hidden.has(fixId(r))).sort(cmpFix);
    const volumes = {};
    for (const r of recs) (volumes[r.volume] ||= []).push(toPublicFix(r));
    const threads = {};
    const th = parseLines(threadsText).records
        .filter((r) => r?.book_id === book && threadId(r) && !hidden.has(threadId(r)))
        .sort((x, y) => (x.ts ?? 0) - (y.ts ?? 0) || (threadId(x) < threadId(y) ? -1 : 1));
    for (const r of th) {
        const t = ((threads[r.volume] ||= {})[r.target] ||= { agree: 0, disagree: 0, replies: [] });
        if (r.stance === 'agree') t.agree++;
        else if (r.stance === 'disagree') t.disagree++;
        else t.replies.push({ name: clean(r.name) ?? '', text: clean(r.text) ?? '', ts: r.ts, ...(r.team === true ? { team: true } : {}) });
    }
    for (const r of parseStatusRows(statusText, book).rows) {
        if (r.state === 'open') continue;
        const t = ((threads[r.volume] ||= {})[r.target] ||= { agree: 0, disagree: 0, replies: [] });
        t.status = publicStatus(r);
    }
    const out = { book, volumes };
    if (Object.keys(threads).length) out.threads = threads;
    return JSON.stringify(out, null, 1) + '\n';
}

// ---------------- 状态回写（M11 B2）----------------

/** status.jsonl 一行的 ts（ISO 或毫秒）→ 毫秒；认不出给 undefined */
function tsMs(ts) {
    if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
    const n = typeof ts === 'string' ? Date.parse(ts) : NaN;
    return Number.isFinite(n) ? n : undefined;
}

/** 与 /api/fixes 读出来的 status 同形：{state, version?, reason?（脱敏）, ts?} */
export function publicStatus(r) {
    const ts = tsMs(r.ts);
    return { state: r.state, ...(r.version ? { version: r.version } : {}), ...(r.reason ? { reason: clean(r.reason) } : {}), ...(ts !== undefined ? { ts } : {}) };
}

/**
 * status.jsonl 原文 → 合规的行（按 /api/fixes 的 validateTeamWrite 校验，只收本书）。
 * @returns {{rows: [{volume, target, state, version, reason, reply, ts}], bad: number}}
 */
export function parseStatusRows(text, book) {
    const rows = [];
    const { records, bad: badJson } = parseLines(text);
    let bad = badJson;
    for (const r of records) {
        if (!r || r.book !== book) { bad++; continue; }
        const v = validateTeamWrite({ book_id: r.book, volume: r.volume, target: r.target, state: r.state, version: r.version ?? '', reason: r.reason, reply: r.reply });
        if (v.error || v.value.state === undefined) { bad++; continue; }
        rows.push({ ...v.value, ts: r.ts });
    }
    return { rows, bad };
}

/**
 * 与 KV 现状比，算要 POST /api/fixes 的请求。
 * @param rows parseStatusRows 的 rows
 * @param live {<册>: {<target>: {status?, replies}}}——/api/fixes 实时读的 threads（读不到的册不给）
 * @param snapshotThreadsText 中心库 threads.jsonl（整理组回复在 KV 里 180 天过期，旧的还在快照里；同样文字的不再发）
 * @returns {{posts: [{body, state: boolean, reply: boolean}], same: number, skipped: number}}
 */
export function planStatusWrites(rows, live, snapshotThreadsText = '', book = '') {
    const teamSaid = new Set();
    for (const r of parseLines(snapshotThreadsText).records) {
        if (r?.stance === 'reply' && r.team === true && typeof r.text === 'string') teamSaid.add(`${r.volume}|${r.target}|${r.text.trim()}`);
    }
    const posts = [];
    let same = 0, skipped = 0;
    for (const r of rows) {
        const vol = live?.[r.volume];
        if (!vol) { skipped++; continue; } // 这一册没读到 KV 现状：不盲写
        const cur = vol[r.target] || {};
        const st = cur.status || { state: 'open' };
        const want = publicStatus(r);
        const stateDiff = st.state !== r.state || (st.version || '') !== (want.version || '') || (st.reason || '') !== (want.reason || '');
        const text = r.reply || '';
        const replyNeeded = !!text
            && !(cur.replies || []).some((x) => x.team === true && (x.text || '').trim() === (clean(text) || '').trim())
            && !teamSaid.has(`${r.volume}|${r.target}|${text}`);
        if (!stateDiff && !replyNeeded) { same++; continue; }
        const body = { book_id: book || r.book_id, volume: r.volume, target: r.target };
        if (stateDiff) Object.assign(body, { state: r.state, ...(r.version ? { version: r.version } : {}), ...(r.reason ? { reason: r.reason } : {}) });
        if (replyNeeded) body.reply = text;
        posts.push({ body, state: stateDiff, reply: replyNeeded, from: st.state });
    }
    return { posts, same, skipped };
}
