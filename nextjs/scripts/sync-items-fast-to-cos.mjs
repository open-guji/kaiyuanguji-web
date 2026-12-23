#!/usr/bin/env node
/**
 * sync-items-fast-to-cos.mjs — 增量快路径的同步：只把变动的几本书传到 COS，推进 latest.json。
 *
 * 前置：bundle-items-fast.mjs 已把变动书的 items/<id>/ 打到 $KYG_DATA_ROOT/data/items/<id>/。
 * 做的事（顺序即「先数据后指针」）：
 *   0. 前置核对（任何一条不满足 → 什么都不动，退出 3＝「请走全量」）：线上 latest.json 的 textCommitId 必须等于 BASE_TEXT_COMMIT
 *      （算变动集合时的基线，线上被别的发布推进过就不能用这份集合）；每本变动书线上必须已有 entry/<id>.json
 *      （没有 entry 的书全量打包不会发布它的文本）；线上旧版的搜索分片 v/<旧键>/search/ 必须在。
 *   1. 写 state-guard 的 dirty 标记（与全量同一份：中途失败／本地 state 缓存对不上都落在「不可信→重建」一侧）。
 *   2. 逐书对账 current/items/<id>/：md5 不同或远端是分块的传，远端多出的删（lib/items-fast-plan.mjs）。
 *   3. 更新 current/vers/<末2位>.json（读线上现有分片，只改变动的书）。
 *   4. 新 cacheKey（由旧键＋新 text commit＋各书新版本合成）；把 v/<旧键>/search/ 服务端 copy 到 v/<新键>/search/。
 *   5. 写新 latest.json（最后一步翻指针），再把 guard 改 clean（指针＝新键）。
 *   6. 写 item-changes.json（给刷新阶段失效条目页）。
 * 不做：entry、聚合、搜索分片、专名反查（mentions）、h1 条目与 h1 文本——这些留给当晚的全量（2026-12-08 sheldon 定允许滞后）。
 *
 * 环境变量：COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET／COS_REGION／COS_PATH_PREFIX（同 sync-to-cos.mjs）、
 *   KYG_DATA_ROOT、BASE_TEXT_COMMIT、NEW_TEXT_COMMIT（40 位）、DRY_RUN=1（只读线上、打印计划，不写）
 * 参数：<变动清单.json> <bundle-items-fast 的输出 JSON 文件>（{written, absent}）
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { resolveDataDirs } from './lib/data-dirs.mjs';
import { createCosOps } from './lib/h1-sync-core.mjs';
import { cosUploadClientOptions } from './lib/cos-domain.mjs';
import { createStateGuard } from './lib/state-guard.mjs';
import { md5Files } from './lib/md5-pool.mjs';
import { computeBookVersions, bookVersionShardPath } from './lib/book-versions.mjs';
import { planBookSync, mergeVersShard, groupByShard, fastCacheKey, fastLatest } from './lib/items-fast-plan.mjs';

const require = createRequire(import.meta.url);
const { COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, BASE_TEXT_COMMIT, NEW_TEXT_COMMIT } = process.env;
const REGION = process.env.COS_REGION || 'ap-shanghai';
const PREFIX = (process.env.COS_PATH_PREFIX || '').replace(/^\/+|\/+$/g, '');
const DRY = process.env.DRY_RUN === '1';
const NEED_FULL = 3;

for (const [k, v] of Object.entries({ COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, BASE_TEXT_COMMIT, NEW_TEXT_COMMIT })) {
    if (!v) { console.error(`❌ 缺环境变量 ${k}`); process.exit(1); }
}
if (!/^[0-9a-f]{40}$/.test(NEW_TEXT_COMMIT) || !/^[0-9a-f]{40}$/.test(BASE_TEXT_COMMIT)) { console.error('❌ BASE／NEW_TEXT_COMMIT 要是完整 40 位 commit'); process.exit(1); }
const [listFile, resultFile] = process.argv.slice(2);
if (!listFile || !resultFile) { console.error('用法：node scripts/sync-items-fast-to-cos.mjs <变动清单.json> <bundle 输出.json>'); process.exit(2); }
const { written, absent } = JSON.parse(readFileSync(resultFile, 'utf-8'));
// 保险（12-22 漏书事故后加）：计划里的每一本书都必须被重做（written）或确认已不存在（absent），差一本就不动 COS、不翻指针，交给全量
{
    const planned = JSON.parse(readFileSync(listFile, 'utf-8')).map((x) => x.id);
    const done = new Set([...written, ...absent]);
    const missing = planned.filter((id) => !done.has(id));
    if (missing.length) { console.error(`↩ 走全量：计划里的 ${planned.length} 本书有 ${missing.length} 本没有重做：${missing.join(',')}（没动 COS）`); process.exit(3); }
}

const COS = require('cos-nodejs-sdk-v5');
const cos = new COS({ SecretId: COS_SECRET_ID, SecretKey: COS_SECRET_KEY, FileParallelLimit: 8, ChunkParallelLimit: 8, Timeout: 60 * 1000, ...cosUploadClientOptions() });
const ops = createCosOps({ cos, bucket: COS_BUCKET, region: REGION });
const key = (...p) => [PREFIX, ...p].filter(Boolean).join('/');
const call = (fn, args) => new Promise((ok, ng) => fn.call(cos, { Bucket: COS_BUCKET, Region: REGION, ...args }, (e, d) => (e ? ng(e) : ok(d))));
const exists = async (k) => { try { await call(cos.headObject, { Key: k }); return true; } catch (e) { if (e?.statusCode === 404) return false; throw e; } };
const CACHE = 'public, max-age=31536000, immutable';
const LATEST_CACHE = 'public, max-age=30, must-revalidate';
const CT = { json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', woff2: 'font/woff2' };
const ctOf = (rel) => CT[rel.slice(rel.lastIndexOf('.') + 1).toLowerCase()] || 'application/octet-stream';
const needFull = (why) => { console.error(`↩ 走全量：${why}（没动 COS）`); process.exit(NEED_FULL); };

const { dataDir } = resolveDataDirs();
const ids = [...written, ...absent];
console.log(`快路径同步：${written.length} 本有文本、${absent.length} 本不再有；前缀 '${PREFIX || '（根）'}'${DRY ? '（DRY_RUN）' : ''}`);

// ─── 0. 前置核对 ───
const latestKey = key('latest.json');
const oldLatestRaw = await ops.getObjectText(latestKey);
if (!oldLatestRaw) needFull('线上没有 latest.json');
const oldLatest = JSON.parse(oldLatestRaw);
if (!oldLatest.cacheKey || !/^[0-9a-f]{40}$/.test(oldLatest.textCommitId || '')) needFull('线上 latest.json 缺 cacheKey／textCommitId');
if (oldLatest.textCommitId !== BASE_TEXT_COMMIT) needFull(`线上 textCommitId ${oldLatest.textCommitId.slice(0, 12)} 不是算变动集合时的基线 ${BASE_TEXT_COMMIT.slice(0, 12)}`);
for (const id of ids) if (!(await exists(key('current', 'entry', `${id}.json`)))) needFull(`线上没有 entry/${id}.json（新书或没发布的书）`);
const oldSearchPrefix = key('v', oldLatest.cacheKey, 'search') + '/';
const searchFiles = await ops.listPrefixEtags(oldSearchPrefix);
if (!searchFiles.size) needFull(`线上旧版搜索分片 ${oldSearchPrefix} 不存在`);

// ─── 本地：每本书的文件与 md5 ───
const localByBook = new Map();
const flat = [];
const walk = (d, base) => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) walk(f, base); else flat.push({ full: f, rel: f.slice(base.length + 1).split(/[\\/]/).join('/') }); } };
for (const id of written) {
    const base = join(dataDir, 'items', id);
    if (!existsSync(base)) needFull(`bundle 说写了 ${id}，产物里却没有`);
    const start = flat.length;
    walk(base, base);
    localByBook.set(id, flat.slice(start));
}
const sums = await md5Files(flat.map((f) => f.full));
flat.forEach((f, i) => { f.md5 = sums[i]; f.size = statSync(f.full).size; });

// 每本书的新版本（与全量同一函数、同口径：路径 items/<id>/<rel> ＋ 内容 md5）
const changes = new Map();
const verInput = [];
for (const id of written) for (const f of localByBook.get(id)) verInput.push({ relative: `items/${id}/${f.rel}`, md5: f.md5 });
const md5ByRel = new Map(verInput.map((f) => [f.relative, f.md5]));
for (const [id, v] of computeBookVersions(verInput, (rel) => md5ByRel.get(rel))) changes.set(id, v);
for (const id of absent) changes.set(id, null);
const newKey = fastCacheKey(oldLatest.cacheKey, NEW_TEXT_COMMIT, changes);
console.log(`cacheKey ${oldLatest.cacheKey} → ${newKey}`);

// ─── 对账计划 ───
const plans = [];
let nUp = 0, nRm = 0;
for (const id of ids) {
    const remote = new Map();
    const prefix = key('current', 'items', id) + '/';
    for (const [rel, tag] of await ops.listPrefixEtags(prefix)) remote.set(rel, tag);
    const local = new Map((localByBook.get(id) || []).map((f) => [f.rel, { md5: f.md5, size: f.size }]));
    const p = planBookSync(local, remote);
    plans.push({ id, prefix, ...p });
    nUp += p.upload.length; nRm += p.remove.length;
}
console.log(`对账：上传 ${nUp} 个文件、删除 ${nRm} 个；vers 分片 ${groupByShard(changes).groups.size} 个`);
if (DRY) { for (const p of plans) console.log(`  ${p.id}: +${p.upload.length} -${p.remove.length}`); process.exit(0); }

// ─── 1. dirty 标记 ───
const guard = createStateGuard({ ops, pathPrefix: PREFIX, name: 'current', pointerKey: latestKey });
// 保险丝：整段同步超过 25 分钟说明有请求挂住了（12-09 首次真跑挂了 2 小时、一行日志都没有），直接失败。
// 此时指针还没翻、只留了 dirty 标记（下一次全量会重建 state），线上数据不受影响。
const WATCHDOG_MS = Number(process.env.FAST_SYNC_WATCHDOG_MS || 25 * 60 * 1000);
/** 单个上传／删除的外层时限与最多尝试次数，见 withTimeoutRetry */
const JOB_TIMEOUT_MS = Number(process.env.FAST_JOB_TIMEOUT_MS) || 300000;
const JOB_ATTEMPTS = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.error(`❌ 同步超过 ${Math.round(WATCHDOG_MS / 60000)} 分钟还没完，强制失败（指针未翻）`); process.exit(1); }, WATCHDOG_MS).unref();
const t0 = Date.now();
const lap = () => `${Math.round((Date.now() - t0) / 1000)}s`;
const generation = await guard.begin();
console.log(`  dirty 标记已写（${lap()}）`);

// ─── 2. 上传／删除 ───
const jobs = [];
for (const p of plans) {
    const files = new Map((localByBook.get(p.id) || []).map((f) => [f.rel, f]));
    for (const rel of p.upload) jobs.push(async () => { const f = files.get(rel); await ops.uploadOne({ full: f.full }, p.prefix + rel, CACHE, ctOf(rel)); });
    for (const rel of p.remove) jobs.push(() => ops.deleteOne(p.prefix + rel));
}
let done = 0;
const total = jobs.length;
const tick = setInterval(() => console.log(`  上传／删除进度 ${done}/${total}（${lap()}）`), 15000);
await runPool(jobs.map((j) => async () => { await withTimeoutRetry(j, JOB_TIMEOUT_MS, JOB_ATTEMPTS, '上传／删除'); done++; }), 32);
clearInterval(tick);
console.log(`  上传／删除完成 ${done}/${total}（${lap()}）`);

// ─── 3. vers 分片 ───
const { groups, unshardable } = groupByShard(changes);
if (unshardable.length) console.warn(`  ⚠ ${unshardable.length} 本书 id 太短不进 vers，照旧用全局键：${unshardable.join(',')}`);
for (const [shardKey, ch] of groups) {
    const k = key('current', bookVersionShardPath(shardKey));
    const text = mergeVersShard(await ops.getObjectText(k), ch);
    if (text === null) await ops.deleteOne(k);
    else await ops.putObjectText(k, text, { contentType: CT.json, cacheControl: CACHE });
}

// ─── 4. 搜索分片 copy 到新键 ───
const copyJobs = [...searchFiles.keys()].map((rel) => async () => {
    await call(cos.putObjectCopy, { Key: key('v', newKey, 'search', rel), CopySource: `${COS_BUCKET}.cos.${REGION}.myqcloud.com/${encodeURI(oldSearchPrefix + rel)}` });
});
await runPool(copyJobs, 8);
console.log(`  搜索分片 ${searchFiles.size} 个 copy 到 v/${newKey}/search/`);

// ─── 5. 翻指针 ───
// 按册暂缓表（ops/apply-hold.mjs 写的状态文件）：没给文件＝没跑暂缓逻辑，沿用线上记的
const holdState = process.env.HOLD_STATE_FILE ? JSON.parse(readFileSync(process.env.HOLD_STATE_FILE, 'utf8')) : null;
const newLatest = fastLatest(oldLatest, { cacheKey: newKey, textCommit: NEW_TEXT_COMMIT, heldVolumes: holdState ? holdState.held : undefined });
await ops.putObjectText(latestKey, JSON.stringify(newLatest, null, 2) + '\n', { contentType: CT.json, cacheControl: LATEST_CACHE });
await guard.finish(generation, newKey);
console.log(`✓ latest.json 已指向 textCommitId ${NEW_TEXT_COMMIT.slice(0, 12)}（cacheKey ${newKey}）`);

// ─── 6. 给刷新阶段的改动集 ───
const out = process.env.ITEM_CHANGES_OUT || join(resolve(dataDir, '..'), 'item-changes.json');
writeFileSync(out, JSON.stringify({ oldRoot: null, newRoot: null, added: [], changed: written, removed: absent, fast: true }));

function withTimeout(fn, ms, what) {
    return Promise.race([fn(), new Promise((_, ng) => setTimeout(() => ng(new Error(`${what}一个请求 ${ms / 1000} 秒没返回`)), ms).unref())]);
}

/**
 * 单个上传／删除的外层时限＋重试。上传、删除都是幂等的（同样的内容覆盖写同一个键，删不存在的键也成功），所以超时可以直接重来。
 * 12-20 09:57Z 的 fast path 就是一个请求超过 120 秒，整个 job 失败、179 个文件只传出 9 个：美国 runner 传上海 COS 时慢的请求常有，
 * 单次 SDK 请求限时 60 秒、内层最多重试 4 次，外层 120 秒根本装不下一轮重试，所以外层放宽到能装下，超时再整件重来，不再一个卡住就作废全部。
 */
async function withTimeoutRetry(fn, ms, attempts, what) {
    for (let i = 1; ; i++) {
        try {
            return await withTimeout(fn, ms, what);
        } catch (e) {
            if (i >= attempts) throw e;
            console.warn(`  ⚠ ${what}第 ${i} 次失败（${e.message}），重试`);
            await sleep(1000 * i);
        }
    }
}

async function runPool(fns, n) {
    const q = [...fns];
    await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { for (let f = q.shift(); f; f = q.shift()) await f(); }));
}
