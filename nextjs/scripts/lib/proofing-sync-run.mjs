/**
 * proofing-sync-run.mjs — 每日「proofing-sync」的流程（连网的部分都由调用方注入，单测用假的 Worker／KV／COS）
 *
 * 两段，可分开跑（workflow 里分两步，各自只拿自己要的密钥）：
 *   opinions：网站 KV 管理读 /api/cellreview?items=1 → 并进中心库 feedback/lists/web/<书>/items.jsonl（按条目，没有 rev）
 *   publish ：待审条目（库表 pending_current，经 Worker /v1/web/pending-chapters 取；每格一条、没有 rev、没有整张单）
 *             → COS [前缀/]proof/index.json（各章还有几格）；不再传单格图（2026-12-04）
 * 待审格本身由 Worker /v1/web/pending-doc 现拼，网站精校页读它；COS 上不再发整张单。
 *
 * 日志与 run 摘要只出计数（公开仓），不出票的内容。
 */
import {
    buildProofIndex, mergeProofIndex, itemSnapshotPath, mergeItemSnapshot, planCosPut, normVol,
} from './proofing-sync-plan.mjs';
import {
    FIX_KINDS, THREAD_KINDS, fixesSnapshotPath, threadsSnapshotPath, hiddenListPath, parseHidden, fixesPublicKey, mergeFixes, buildPublicFixes, threadId,
    statusListPath, parseStatusRows, planStatusWrites,
} from './fixes-sync.mjs';

export const SHORT_CACHE = 'public, max-age=300';

/**
 * 读出有开着条目的各章（Worker /v1/web/pending-chapters：条目只在库表里，中心库 files 表没有条目文件）。
 * 只收 wsList 里的工作区；别的工作区的章记问题、略过。同一章出现在两个工作区用前者。
 * @param worker {pendingChapters() → {chapters:[{ws, book, chap, n}]}}
 * @returns {{entries: [{ws, book, chap, n}], problems: string[]}}  n＝开着的条目数
 */
export async function collectPendings(worker, wsList) {
    const { chapters } = await worker.pendingChapters();
    const entries = [];
    const problems = [];
    const seen = new Map();
    const skipped = new Set();
    const rank = (ws) => { const i = wsList.indexOf(ws); return i < 0 ? 1e9 : i; };
    for (const c of [...(chapters || [])].sort((a, b) => rank(a.ws) - rank(b.ws))) {   // 同一章「用前者」按 wsList 的顺序
        if (!wsList.includes(c.ws)) { skipped.add(c.ws); continue; }
        const k = `${c.book}/${c.chap}`;
        if (seen.has(k)) { problems.push(`${k} 同时在工作区 ${seen.get(k)} 与 ${c.ws}，用前者`); continue; }
        seen.set(k, c.ws);
        entries.push({ ws: c.ws, book: c.book, chap: c.chap, n: c.n });
    }
    for (const ws of [...skipped].sort()) problems.push(`工作区 ${ws} 有待审条目，但不在 PROOF_WS／PROOF_WS_AUTO 里，没发`);
    return { entries, problems };
}

/**
 * 每章书文有没有上站（2026-12-27 GM4：精校目录要区分「未上站册」）：看线上数据站 current/items/<书>/ 的 manifest.json →
 * 各版本的 index.json 里列出的章（file／char_file 的主干）。章在任一版本里＝已上站；书没发（manifest 404）＝整本未上站；
 * 读不到（网络／5xx／格式坏）＝不知道，不写 released（目录按已上站对待，别因为一次读失败把整本标成未上站）。
 * 暂缓册（publish-hold）：线上是旧版或没有，同样按线上现状判，不另外处理。
 * @param fetchJson (url) → {status, json}；404 给 {status:404}，读失败抛错或给 {status:0}
 * @returns {{entries: 加了 released（true／false）的 entries, problems: string[]}}
 */
export async function annotateReleased({ fetchJson, itemsBase, entries }) {
    const problems = [];
    const have = new Map();   // book → Set<normVol> | 'none'（整本没发） | null（不知道）
    for (const book of [...new Set(entries.map((e) => e.book))].sort()) {
        try {
            const m = await fetchJson(`${itemsBase}/${book}/manifest.json`);
            if (m.status === 404) { have.set(book, 'none'); continue; }
            if (m.status !== 200 || !Array.isArray(m.json?.versions)) { have.set(book, null); problems.push(`${book}：线上 manifest 读不到（${m.status}），这本书不标上站状态`); continue; }
            const vols = new Set();
            let bad = false;
            for (const v of m.json.versions) {
                if (!v?.key || !/^[\w.-]+$/.test(v.key)) continue;
                const r = await fetchJson(`${itemsBase}/${book}/${v.key}/index.json`);
                if (r.status === 404) continue;
                if (r.status !== 200 || !Array.isArray(r.json?.chapters)) { bad = true; break; }
                for (const c of r.json.chapters) {
                    const f = String(c?.file ?? c?.char_file ?? '').replace(/\.[^.]+$/, '').replace(/\.char$/, '');
                    if (f) vols.add(normVol(f));
                }
            }
            if (bad) { have.set(book, null); problems.push(`${book}：线上版本章目录读不全，这本书不标上站状态`); } else have.set(book, vols);
        } catch (e) {
            have.set(book, null);
            problems.push(`${book}：读线上书文出错，不标上站状态（${e?.message || e}）`);
        }
    }
    return {
        entries: entries.map((e) => {
            const h = have.get(e.book);
            if (h === 'none') return { ...e, released: false };
            if (h instanceof Set) return { ...e, released: h.has(normVol(e.chap)) };
            return e;
        }),
        problems,
    };
}

/**
 * 只发一本书或一章（输入 ONLY，如 `96mid1ogzk` 或 `96mid1ogzk/006`，逗号分隔多项）：落票、重出单之后不必等全站。
 * 返回过滤函数；ONLY 空就全收。
 */
export function onlyFilter(only) {
    const keys = String(only || '').split(',').map((s) => s.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
    if (!keys.length) return null;
    return (e) => keys.some((k) => (k.includes('/') ? `${e.book}/${e.chap}` === k : e.book === k));
}

/**
 * opinions 段：每本书拉一次按条目记的票，合进快照（一书一份，不分版），变了才写。
 * @param kv {listItemVotes(book) → items[]}
 * @param worker 另需 putFile(ws, path, text, baseSha)
 */
export async function syncOpinions({ worker, kv, entries, dryRun = false }) {
    const rows = [];
    const problems = [];
    const books = new Map();
    for (const e of entries) if (!books.has(e.book)) books.set(e.book, e.ws);
    for (const [book, ws] of [...books.entries()].sort()) {
        try {
            const path = itemSnapshotPath(book);   // 书号不合规会抛：放在 try 里，记成这本书的 problem，别的书照发（12-03 脉经的书号 mai 让整段挂掉）
            const items = await kv.listItemVotes(book);
            const old = await worker.getFile(ws, path);
            const m = mergeItemSnapshot(old?.text ?? '', items, { book });
            const changed = m.text !== (old?.text ?? '') && m.total > 0;
            if (changed && !dryRun) await worker.putFile(ws, path, m.text, old?.sha256 ?? null);
            rows.push({ ws, book, kv: items.length, total: m.total, cells: m.cells, added: m.added, updated: m.updated, kept: m.kept, dropped: m.dropped, written: changed && !dryRun, changed });
        } catch (e) {
            problems.push(`${book}：${e?.message || e}`);
        }
    }
    return { rows, problems };
}

/**
 * publish 段：把 proof/index.json（各章还有几格待审，静态值）传到 COS，内容相同的跳过。
 * 不再传单格图、例字、字形图（2026-12-04 Sheldon 定：精校页用整页图＋坐标截取）。
 * @param cos {listPrefixEtags(prefix) → Map, getObjectText?(key), putObjectText(key, body, opts)}
 * @param proofPrefix 如 'proof/' 或 'staging/proof/'
 */
export async function publishPendings({ cos, entries, proofPrefix, dryRun = false, only = null }) {
    const picked = only ? entries.filter(only) : entries;
    // index.json：全站发布按全部条目生成；only 时只改选中那几章，别的章保持 COS 上现有的写法
    let indexBody = buildProofIndex(entries);
    if (only && cos?.getObjectText) {
        const oldText = await cos.getObjectText(proofPrefix + 'index.json');
        if (oldText) indexBody = mergeProofIndex(oldText, picked);
    }
    const remote = new Map();
    if (cos) for (const [k, v] of await cos.listPrefixEtags(proofPrefix + 'index.json')) remote.set('index.json' + k, v);
    const indexPlan = planCosPut([{ key: 'index.json', body: indexBody }], remote);
    const failed = [];
    const putKeys = [];
    const sameKeys = [];
    if (indexPlan.same.length) sameKeys.push('index.json');
    if (indexPlan.put.length) {
        putKeys.push('index.json');
        if (!dryRun && cos) {
            try {
                await cos.putObjectText(proofPrefix + 'index.json', indexBody, { contentType: 'application/json; charset=utf-8', cacheControl: SHORT_CACHE });
            } catch (e) { failed.push(`index.json：${e?.message || e}`); }
        }
    }
    return { put: putKeys, same: sameKeys, failed };
}


function isArchivedWriteError(e) {
    const msg = String(e?.message || e || '');
    return /HTTP\s*409/i.test(msg) && /"error"\s*:\s*"archived"/i.test(msg);
}

/**
 * opinions 段之二：读者改字／一段有问题／专名意见（/api/charfix）→ 中心库 feedback/lists/web/<书>/fixes.jsonl（GUJI-597）。
 * @param kv {listFixes(book, kind) → items[]}
 */
export async function syncFixes({ worker, kv, ws, books, dryRun = false }) {
    const rows = [];
    const problems = [];
    for (const book of books) {
        try {
            const items = [];
            for (const kind of FIX_KINDS) items.push(...(await kv.listFixes(book, kind)));
            const path = fixesSnapshotPath(book);
            const old = await worker.getFile(ws, path);
            const m = mergeFixes(old?.text ?? '', items, book);
            const changed = m.text !== (old?.text ?? '') && m.total > 0;
            let written = false;
            if (changed && !dryRun) {
                try {
                    await worker.putFile(ws, path, m.text, old?.sha256 ?? null);
                    written = true;
                } catch (e) {
                    if (!isArchivedWriteError(e)) throw e;
                }
            }
            rows.push({ book, kv: items.length, total: m.total, added: m.added, updated: m.updated, kept: m.kept, dropped: m.dropped, written, changed });
        } catch (e) {
            problems.push(`${book} 意见：${e?.message || e}`);
        }
        // 讨论（表态、回复，/api/thread）另存 threads.jsonl；KV 没有该接口（旧部署）时 listThreads 抛错，记问题不中断
        if (!kv.listThreads) continue;
        try {
            const items = [];
            for (const kind of THREAD_KINDS) items.push(...(await kv.listThreads(book, kind)));
            const path = threadsSnapshotPath(book);
            const old = await worker.getFile(ws, path);
            const m = mergeFixes(old?.text ?? '', items, book, threadId);
            const changed = m.text !== (old?.text ?? '') && m.total > 0;
            let written = false;
            if (changed && !dryRun) {
                try {
                    await worker.putFile(ws, path, m.text, old?.sha256 ?? null);
                    written = true;
                } catch (e) {
                    if (!isArchivedWriteError(e)) throw e;
                }
            }
            rows.push({ book: `${book}（讨论）`, kv: items.length, total: m.total, added: m.added, updated: m.updated, kept: m.kept, dropped: m.dropped, written, changed });
        } catch (e) {
            problems.push(`${book} 讨论：${e?.message || e}`);
        }
    }
    return { rows, problems };
}

/**
 * opinions 段之三（M11 B2，GUJI-714）：意见处理结论回写网站。
 * 中心库 feedback/lists/web/<书>/status.jsonl（cv `guji opinions publish-status` 写）→ 与 KV 现状（/api/fixes 实时读）比 →
 * 不同的才 POST /api/fixes（state／version／reason；reply 只在 KV 与快照里都还没有同样文字的整理组回复时才发）。
 * 要放在 syncFixes 之前：刚发的整理组回复当次就能被 threads.jsonl 快照收进去。
 * @param site {liveFixes(book, volume) → /api/fixes 回包, postFixes(body) → 回包}
 */
export async function syncStatus({ worker, site, ws, books, dryRun = false }) {
    const rows = [];
    const problems = [];
    const planned = [];
    for (const book of books) {
        try {
            const got = await worker.getFile(ws, statusListPath(book));
            if (!got) continue;
            const parsed = parseStatusRows(got.text, book);
            const live = {};
            for (const vol of [...new Set(parsed.rows.map((r) => r.volume))]) {
                try {
                    const j = await site.liveFixes(book, vol);
                    if (!j || j.success === false) throw new Error(j?.error || '读不到');
                    live[vol] = j.threads?.[vol] || {};
                } catch (e) {
                    problems.push(`${book}/${vol} 状态：读 /api/fixes 失败，本册不回写（${e?.message || e}）`);
                }
            }
            const threads = await worker.getFile(ws, threadsSnapshotPath(book));
            const plan = planStatusWrites(parsed.rows, live, threads?.text ?? '', book);
            let posted = 0;
            for (const p of plan.posts) {
                planned.push({ book, volume: p.body.volume, target: p.body.target, from: p.from, to: p.state ? p.body.state : null, reply: p.reply });
                if (dryRun) continue;
                try {
                    await site.postFixes(p.body);
                    posted++;
                } catch (e) {
                    problems.push(`${book}/${p.body.volume} ${p.body.target} 回写：${e?.message || e}`);
                }
            }
            rows.push({ book, total: parsed.rows.length, bad: parsed.bad, post: plan.posts.length, posted, same: plan.same, skipped: plan.skipped });
        } catch (e) {
            problems.push(`${book} 状态：${e?.message || e}`);
        }
    }
    return { rows, planned, problems };
}

/**
 * publish 段之二：中心库 fixes.jsonl → COS [前缀/]proof/fixes/<书>.json（公开清单，整册反馈页读它）。中心库没有快照的书跳过。
 */
export async function publishFixes({ worker, cos, ws, books, proofPrefix, dryRun = false }) {
    const objects = [];
    const failed = [];
    for (const book of books) {
        try {
            const got = await worker.getFile(ws, fixesSnapshotPath(book));
            if (!got) continue;
            const threads = await worker.getFile(ws, threadsSnapshotPath(book));
            const hidden = await worker.getFile(ws, hiddenListPath(book));
            const status = await worker.getFile(ws, statusListPath(book));
            objects.push({ key: fixesPublicKey(book), body: buildPublicFixes(got.text, book, threads?.text ?? '', parseHidden(hidden?.text), status?.text ?? '') });
        } catch (e) {
            failed.push(`${book} 意见清单：${e?.message || e}`);
        }
    }
    const remote = cos ? await cos.listPrefixEtags(`${proofPrefix}fixes/`) : new Map();
    const plan = planCosPut(objects, remote);
    if (!dryRun && cos) {
        for (const o of plan.put) {
            try {
                await cos.putObjectText(proofPrefix + o.key, o.body, { contentType: 'application/json; charset=utf-8', cacheControl: SHORT_CACHE });
            } catch (e) {
                failed.push(`${o.key}：${e?.message || e}`);
            }
        }
    }
    return { put: plan.put.map((o) => o.key), same: plan.same.map((o) => o.key), failed };
}

/** run 摘要（markdown），只有计数 */
export function summarize({ ws, proofPrefix, dryRun, entries, collectProblems, opinions, publish, fixes, fixesPublish, status, tableTodo }) {
    const L = [];
    L.push(`### proofing-sync（工作区 ${ws.join('、')}${dryRun ? '，演练：不写' : ''}）`);
    L.push(`待审条目 ${entries.length} 章，开着的条目合计 ${entries.reduce((s, e) => s + e.n, 0)}`);
    for (const p of collectProblems) L.push(`- ⚠️ ${p}`);
    if (opinions) {
        L.push('', '#### 意见 → 中心库', '| 书 | KV 现有 | 快照合计 | 新增 | 改票 | 仅快照有 | 写入 |', '|---|---|---|---|---|---|---|');
        for (const r of opinions.rows) L.push(`| ${r.book} | ${r.kv} | ${r.total} | ${r.added} | ${r.updated} | ${r.kept} | ${r.written ? '是' : r.changed ? '演练' : '无变化'} |`);
        for (const p of opinions.problems) L.push(`- ❌ ${p}`);
    }
    if (publish) {
        L.push('', `#### 待审单 → COS \`${proofPrefix}\``, `上传 ${publish.put.length} · 相同跳过 ${publish.same.length} · 失败 ${publish.failed.length}`
            );
        for (const k of publish.put) L.push(`- ${k}`);
        for (const p of publish.failed) L.push(`- ❌ ${p}`);
    }
    if (fixes) {
        L.push('', '#### 改字与段落意见 → 中心库', '| 书 | KV 现有 | 快照合计 | 新增 | 改动 | 仅快照有 | 写入 |', '|---|---|---|---|---|---|---|');
        for (const r of fixes.rows) L.push(`| ${r.book} | ${r.kv} | ${r.total} | ${r.added} | ${r.updated} | ${r.kept} | ${r.written ? '是' : r.changed ? '演练' : '无变化'} |`);
        for (const p of fixes.problems) L.push(`- ❌ ${p}`);
    }
    if (status) {
        L.push('', '#### 意见处理结论 → 网站（/api/fixes）', '| 书 | 结论行 | 不合规 | 要回写 | 已回写 | 已一致 | 册没读到 |', '|---|---|---|---|---|---|---|');
        for (const r of status.rows) L.push(`| ${r.book} | ${r.total} | ${r.bad} | ${r.post} | ${dryRun ? '演练' : r.posted} | ${r.same} | ${r.skipped} |`);
        for (const p of status.planned) L.push(`- ${p.book}/${p.volume} \`${p.target}\`：${p.to ? `${p.from} → ${p.to}` : '状态不变'}${p.reply ? '，加整理组回复' : ''}`);
        for (const p of status.problems) L.push(`- ❌ ${p}`);
    }
    if (fixesPublish) {
        L.push('', `#### 意见清单 → COS \`${proofPrefix}fixes/\``, `上传 ${fixesPublish.put.length} · 相同跳过 ${fixesPublish.same.length} · 失败 ${fixesPublish.failed.length}`);
        for (const p of fixesPublish.failed) L.push(`- ❌ ${p}`);
    }
    if (tableTodo) {
        L.push('', `#### 表册页待录清单 → COS \`${proofPrefix}table_todo/\``, `上传 ${tableTodo.put.length} · 相同跳过 ${tableTodo.same.length} · 失败 ${tableTodo.failed.length}`);
        for (const [ws, n] of Object.entries(tableTodo.pages || {})) L.push(`- ${ws}：${n} 页`);
        for (const p of tableTodo.failed) L.push(`- ❌ ${p}`);
    }
    return L.join('\n') + '\n';
}
