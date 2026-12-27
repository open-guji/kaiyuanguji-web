#!/usr/bin/env node
/**
 * proofing-sync.mjs — 待审单与公众意见的每日同步（kaiyuanguji-web `docs/精校页与待审条目.md`、manager `doc/数据库/待审条目与裁定事件.md`）
 *
 *   opinions：网站 /api/cellreview?items=1 管理读（按条目记的票，没有 rev）→ 中心库 feedback/lists/web/<书>/items.jsonl
 *             另：/api/charfix 管理读（改字、一段有问题、专名意见）→ 中心库 feedback/lists/web/<书>/fixes.jsonl（GUJI-597）
 *                 /api/thread 管理读（同意／有不同看法、回复）→ 中心库 feedback/lists/web/<书>/threads.jsonl
 *             站方要撤下的条目写进中心库 feedback/lists/web/<书>/hidden.txt（一行一个 id），公开清单不出
 *             状态回写（M11 B2）：中心库 feedback/lists/web/<书>/status.jsonl（cv 意见池的处理结论）→ 与 KV 现状比 → POST /api/fixes
 *   publish ：待审条目（库表，经 Worker /v1/web/pending-chapters 取；每格一条，没有 rev、没有整张单）里开着条目登记的单格图：把 R2 里的图经 Worker 签名链接取回，
 *             传到 COS [前缀/]proof/<书>/<章>/<name>。待审格本身由 Worker /v1/web/pending-doc 现拼，网站不读 COS 的整张单
 *             另：中心库 fixes.jsonl → COS [前缀/]proof/fixes/<书>.json（整册反馈页读的公开清单）
 * 流程与纯函数在 lib/proofing-sync-run.mjs、lib/proofing-sync-plan.mjs（有单测）。
 *
 * 环境变量：
 *   PARTS=opinions|publish|all（默认 all）
 *   GUJI_DATA_URL（默认 https://data.open-guji.com）、GUJI_DATA_TOKEN（web 角色令牌，必填；Action 里用网站管理令牌 FEEDBACK_ADMIN_TOKEN）
 *   PROOF_WS（中心库工作区 id，逗号分隔，默认 beixing-guben；四庫總目的工作区已改名 96mid1ogzk，由自动清单带入）
 *   PROOF_WS_AUTO（同上；工作流按 book-text 的 is_original 书自动推出，并入 PROOF_WS）。有待审条目但不在这两项里的工作区只记问题、不发
 *   opinions：SITE_BASE（默认正式站 SITE_ORIGIN；旧域名 www.kaiyuanguji.com 的 /api/* 在国内 404，GUJI-706）、FEEDBACK_ADMIN_TOKEN
 *   publish ：COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET、COS_REGION（默认 ap-shanghai）、COS_PATH_PREFIX（staging 演练）
 *   TABLE_TODO_WS（表册页待录清单再收这几个工作区，逗号分隔；并上 PROOF_WS）
 *   FIX_BOOKS（收改字意见的书，逗号分隔，默认 96mid1ogzk；快照写在 FIX_WS 工作区，缺省＝FIX_BOOKS 第一本书的 id）
 *   ONLY：只发这几本书或这几章（`96mid1ogzk` 或 `96mid1ogzk/006`，逗号分隔）。opinions 只拉这几本书的票，publish 只改这几章在 index.json 里的条目；
 *         改字意见、处理结论两项跳过（它们按书每日跑）。`guji land` 对账后用，一两分钟上线
 *   DRY_RUN=1：只读不写（不 PUT 中心库、不传 COS；有 COS 密钥时仍 LIST 比对）
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { collectPendings, annotateReleased, onlyFilter, syncOpinions, publishPendings, syncStatus, syncFixes, publishFixes, summarize } from './lib/proofing-sync-run.mjs';
import { publishTableTodo } from './lib/table-todo-sync.mjs';
import { SITE_ORIGIN, DATA_ORIGIN } from '../../config/hosts.mjs';
import { createCos } from './lib/cos-client.mjs';

const PARTS = process.env.PARTS || 'all';
const DATA_URL = (process.env.GUJI_DATA_URL || 'https://data.open-guji.com').replace(/\/+$/, '');
const DATA_TOKEN = process.env.GUJI_DATA_TOKEN || '';
const csv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
// 基础清单 PROOF_WS ＋ 自动清单 PROOF_WS_AUTO（工作流从 book-text 里 is_original 的书推出，ops/iiif/original_books.py）
const BASE_WS = csv(process.env.PROOF_WS || 'beixing-guben');
const WS = [...new Set([...BASE_WS, ...csv(process.env.PROOF_WS_AUTO)])];
// 表册页「待录」清单（GUJI-836）：中心库 feedback/lists/table_todo/<书>.json → COS proof/table_todo/<书>.json。收哪几本书：PROOF_WS ∪ TABLE_TODO_WS（逗号分隔）
const TABLE_TODO_WS = [...new Set([...WS, ...csv(process.env.TABLE_TODO_WS)])];
const FIX_BOOKS = (process.env.FIX_BOOKS || '96mid1ogzk').split(',').map((s) => s.trim()).filter(Boolean);
// 改字意见／处理结论的快照写在哪个工作区：缺省＝FIX_BOOKS 第一本书的工作区（2026-10-28 起工作区 id＝书 id；四庫總目已从 siku-zongmu 改名）
const FIX_WS = process.env.FIX_WS || FIX_BOOKS[0];
const SITE = (process.env.SITE_BASE || SITE_ORIGIN).replace(/\/+$/, '');
const ADMIN = process.env.FEEDBACK_ADMIN_TOKEN || '';
const DRY_RUN = process.env.DRY_RUN === '1';
const ONLY = onlyFilter(process.env.ONLY);
const PREFIX = (process.env.COS_PATH_PREFIX || '').replace(/^\/+|\/+$/g, '');
const PROOF_PREFIX = [PREFIX, 'proof'].filter(Boolean).join('/') + '/';

if (!['opinions', 'publish', 'all'].includes(PARTS)) { console.error('❌ PARTS 只能是 opinions／publish／all'); process.exit(1); }
if (!DATA_TOKEN) { console.error('❌ 缺 GUJI_DATA_TOKEN（中心库 web 角色令牌；Action 里就是 FEEDBACK_ADMIN_TOKEN）'); process.exit(1); }
const doOpinions = PARTS !== 'publish';
const doPublish = PARTS !== 'opinions';
if (doOpinions && !ADMIN) { console.error('❌ 缺 FEEDBACK_ADMIN_TOKEN'); process.exit(1); }

async function call(url, init = {}, { allow404 = false, tries = 3, backoffMs = 1000 } = {}) {
    let err;
    for (let i = 0; i < tries; i++) {
        try {
            const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
            if (allow404 && res.status === 404) return null;
            const body = await res.text();
            if (!res.ok) {
                const e = new Error(`HTTP ${res.status} ${body.slice(0, 200)}`);
                if (res.status < 500) throw Object.assign(e, { final: true });
                throw e;
            }
            return JSON.parse(body);
        } catch (e) {
            if (e.final) throw e;
            err = e;
            await new Promise((r) => setTimeout(r, backoffMs * (i + 1)));
        }
    }
    throw err;
}

const auth = { Authorization: `Bearer ${DATA_TOKEN}` };
const q = (o) => new URLSearchParams({ branch: 'main', ...o }).toString();
const worker = {
    // 11-28 run 690：这个接口连 500 三次（间隔 1、2 秒，共约 6 秒）才死，下一趟又好了——短时抖动。多试几次、间隔拉长到约 30 秒
    pendingChapters: () => call(`${DATA_URL}/v1/web/pending-chapters`, { headers: auth }, { tries: 5, backoffMs: 3000 }),
    listFiles: (ws, prefix) => call(`${DATA_URL}/v1/files?${q({ ws, prefix })}`, { headers: auth }),
    getFile: async (ws, path) => {
        const r = await call(`${DATA_URL}/v1/files?${q({ ws, src_path: path })}`, { headers: auth }, { allow404: true });
        return r ? { text: r.text, sha256: r.sha256 } : null;
    },
    putFile: (ws, path, text, baseSha) => call(`${DATA_URL}/v1/files?${q({ ws, src_path: path })}`, {
        method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text, base_sha: baseSha }),
    }),
};

const kv = {
    async listItemVotes(book) {
        const items = [];
        let cursor = '';
        for (let page = 0; page < 1000; page++) {
            const p = new URLSearchParams({ items: '1', book, limit: '256' });
            if (cursor) p.set('cursor', cursor);
            const r = await call(`${SITE}/api/cellreview?${p}`, { headers: { Authorization: `Bearer ${ADMIN}` } });
            items.push(...(r.items || []));
            if (!r.hasMore || !r.cursor) return items;
            cursor = r.cursor;
        }
        throw new Error('KV 翻页超过 1000 页');
    },
    async listThreads(book, kind) {
        const items = [];
        let cursor = '';
        for (let page = 0; page < 1000; page++) {
            const p = new URLSearchParams({ book, kind, limit: '256' });
            if (cursor) p.set('cursor', cursor);
            const r = await call(`${SITE}/api/thread?${p}`, { headers: { Authorization: `Bearer ${ADMIN}` } });
            items.push(...(r.items || []));
            if (!r.hasMore || !r.cursor) return items;
            cursor = r.cursor;
        }
        throw new Error('KV 翻页超过 1000 页');
    },
    async listFixes(book, kind) {
        const items = [];
        let cursor = '';
        for (let page = 0; page < 1000; page++) {
            const p = new URLSearchParams({ book, kind, limit: '256' });
            if (cursor) p.set('cursor', cursor);
            const r = await call(`${SITE}/api/charfix?${p}`, { headers: { Authorization: `Bearer ${ADMIN}` } });
            items.push(...(r.items || []));
            if (!r.hasMore || !r.cursor) return items;
            cursor = r.cursor;
        }
        throw new Error('KV 翻页超过 1000 页');
    },
};

const site = {
    liveFixes: (book, volume) => call(`${SITE}/api/fixes?${new URLSearchParams({ book, volume })}`),
    postFixes: (body) => call(`${SITE}/api/fixes`, {
        method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, { tries: 1 }), // POST 不重试：服务端已写成但回包丢了时，重试会多出一条整理组回复；没写成的次日再比、再发
};

let cosOps = null;
if (doPublish) {
    const haveKeys = !!(process.env.COS_SECRET_ID && process.env.COS_SECRET_KEY && process.env.COS_BUCKET);
    if (!haveKeys && !DRY_RUN) { console.error('❌ 缺 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET'); process.exit(1); }
    if (haveKeys) {
        const { createCosOps } = await import('./lib/h1-sync-core.mjs');
        const cos = createCos({ Timeout: 60 * 1000 });
        cosOps = createCosOps({ cos, bucket: process.env.COS_BUCKET, region: process.env.COS_REGION || 'ap-shanghai' });
    } else {
        console.log('· DRY_RUN 且没有 COS 密钥：按「COS 上全空」估计划');
    }
}

let collected;
try {
    collected = await collectPendings(worker, WS);
} catch (e) {
    console.log(`::error::读中心库待审单失败：${e?.message || e}`);
    process.exit(1);
}
const { entries, problems } = collected;
console.log(`· 待审单 ${entries.length} 章（工作区 ${WS.join('、')}）`);
if (ONLY) {
    const n = entries.filter(ONLY).length;
    console.log(`· 只发 ${process.env.ONLY}：${n} 章`);
    if (!n) { console.log(`::error::ONLY=${process.env.ONLY} 在中心库里一章都没有`); process.exit(1); }
}
const opinions = doOpinions ? await syncOpinions({ worker, kv, entries: ONLY ? entries.filter(ONLY) : entries, dryRun: DRY_RUN }) : null;
// 每章书文有没有上站：看线上数据站（正式前缀，与 COS_PATH_PREFIX 无关），读不到的书不标
let pubEntries = entries;
if (doPublish) {
    const rel = await annotateReleased({
        itemsBase: `${DATA_ORIGIN}/current/items`,
        entries,
        fetchJson: async (url) => {
            try {
                const res = await fetch(url, { headers: { 'user-agent': 'guji-proofing-sync' }, signal: AbortSignal.timeout(30_000) });
                return res.status === 200 ? { status: 200, json: await res.json() } : { status: res.status };
            } catch (e) { throw new Error(String(e?.message || e).slice(0, 120)); }
        },
    });
    pubEntries = rel.entries;
    problems.push(...rel.problems);
    console.log(`· 书文上站状态：已上站 ${pubEntries.filter((e) => e.released === true).length} 章，未上站 ${pubEntries.filter((e) => e.released === false).length} 章，没标 ${pubEntries.filter((e) => typeof e.released !== 'boolean').length} 章`);
}
const publish = doPublish ? await publishPendings({ cos: cosOps, entries: pubEntries, proofPrefix: PROOF_PREFIX, dryRun: DRY_RUN, only: ONLY }) : null;
const status = doOpinions && !ONLY ? await syncStatus({ worker, site, ws: FIX_WS, books: FIX_BOOKS, dryRun: DRY_RUN }) : null;
const fixes = doOpinions && !ONLY ? await syncFixes({ worker, kv, ws: FIX_WS, books: FIX_BOOKS, dryRun: DRY_RUN }) : null;
const fixesPublish = doPublish && !ONLY ? await publishFixes({ worker, cos: cosOps, ws: FIX_WS, books: FIX_BOOKS, proofPrefix: PROOF_PREFIX, dryRun: DRY_RUN }) : null;

const tableTodo = doPublish && !ONLY ? await publishTableTodo({ worker, cos: cosOps, wsList: TABLE_TODO_WS, proofPrefix: PROOF_PREFIX, dryRun: DRY_RUN }) : null;

let md = summarize({ ws: WS, proofPrefix: PROOF_PREFIX, dryRun: DRY_RUN, entries, collectProblems: problems, opinions, publish, fixes, fixesPublish, status, tableTodo });
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
// 这次传了的文件逐行写成完整地址，给工作流下一步清 CDN 用：数据域名的节点不认源站 max-age=300（10-21 实测旧单缓存了 14 小时）
if (process.env.PURGE_URLS_OUT) {
    // 只发某几章（重出单）时，COS 上已有的图也清一遍：图可能先于单子上传、刚上传时被探测过，CDN 缓存了 403（10-25 vol11–13 实测 50 分钟没好）
    // 但这次一个文件都没上传时不清：否则重复触发会白烧 EdgeOne purge_url 日配额（1000/天，11-25 烧光导致发站失败）
    const keys = DRY_RUN ? [] : [...(publish?.put || []), ...(fixesPublish?.put || []), ...(tableTodo?.put || [])];
    writeFileSync(process.env.PURGE_URLS_OUT, keys.map((k) => `${DATA_ORIGIN}/${PROOF_PREFIX}${k}\n`).join(''));
}
for (const p of problems) console.log(`::warning::${p}`);
const errors = [...(opinions?.problems || []), ...(publish?.failed || []), ...(status?.problems || []), ...(fixes?.problems || []), ...(fixesPublish?.failed || []), ...(tableTodo?.failed || [])];
for (const e of errors) console.log(`::error::${e}`);
process.exit(errors.length ? 1 : 0);
