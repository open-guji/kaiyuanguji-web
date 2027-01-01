#!/usr/bin/env node
/**
 * sync-to-cos.mjs — 把 bundle-data.mjs 产出的 public/data/ 同步到腾讯云 COS
 *
 * 布局：
 *   cos://{bucket}/current/*                数据文件（entry/, items/, pagefind-fulltext/,
 *                                           promotions.json, recommended.json, meta.json,
 *                                           resource*.json, version.json）
 *                                           单副本，原地覆盖，按 ?v=<cacheKey> CDN cache-bust
 *   cos://{bucket}/v/{cacheKey}/search/*    search shards（每次重建，必须与当前 entry
 *                                           snapshot 一致 → 按版本隔离避免 stale index）
 *   cos://{bucket}/v/{shortCommit}/search/* 同一批分片的服务端副本，只给还没刷新的旧前端
 *                                           （它们按 commitId 拼路径）用，见 LEGACY_SEARCH_COPY
 *   cos://{bucket}/latest.json              软指针 { commitId, cacheKey, ... }，30s TTL，唯一需 PURGE
 *
 * cacheKey = 三仓（draft/production/book-text）commit 合成键，再并进打包产物的内容摘要（lib/latest-cache-key.mjs、lib/data-content-digest.mjs）：
 * 网站打包脚本改了、数据仓没动时产物变了，键也要变，否则 ?v= 的 URL 不变、CDN 吐旧产物（overview#322）。
 * 此前只用 draft 的 commitId：只有 production 或 book-text 变的发布 v 不变，
 * immutable 缓存一直吐旧版（overview#169）。前端优先读 cacheKey，缺字段回退 commitId。
 *
 * 增量算法（state-driven）：
 *   1. 读 .next/.sync-state.json（上次 sync 成功时的 relative → {md5, size, mtimeMs}）
 *   2. 遍历本地 public/data/ 计算 MD5（mtime+size 命中 cache 直接复用，约 27s → 0s）
 *   3. 对每个本地文件：
 *        state 无 / md5 不同 → PUT current/X
 *        state 有且 md5 一致 → skip
 *   4. state 有但本地不存在 → DELETE current/X（孤儿清理）
 *   5. search shards 始终全量 PUT 到 v/{cacheKey}/search/（再服务端 copy 一份到 v/{commit}/search/ 给旧前端）
 *   6. 最后写 latest.json
 *   7. 清理旧的 v/<版本键>/ 目录，只留最近 COS_KEEP_VERSIONS 个（失败只警告）
 *
 * state 丢失/损坏的 fallback：从 COS 拉 current/ 的 ETag 重建 state，
 * 跟旧 ListBucket 模式等价（~86s）。一次拉对后续 sync 永久受益。
 *
 * 环境变量：
 *   COS_SECRET_ID       (必填) 腾讯云 SecretId
 *   COS_SECRET_KEY      (必填) 腾讯云 SecretKey
 *   COS_BUCKET          (必填) 桶名，如 kyg-data-1300xxxxxx
 *   COS_REGION          (可选) 默认 ap-shanghai
 *   COS_PATH_PREFIX     (可选) 桶内根前缀，默认空字符串
 *   DRY_RUN             (可选) 设为 1 只打印不上传
 *   SYNC_REBUILD_STATE  (可选) 设为 1 强制从 COS 列文件重建 state（state 文件可疑时用）
 *   COS_KEEP_VERSIONS   (可选) 发布成功后清理旧的 v/<版本键>/ 搜索分片，只留最新的这么多个目录（默认 10，
 *                       本次发布的两个目录另算、一定保留）；设为 off 不清理（overview#410）
 *
 * 用法：
 *   node scripts/sync-to-cos.mjs              # 增量同步
 *   DRY_RUN=1 node scripts/sync-to-cos.mjs    # 干跑
 *   SYNC_REBUILD_STATE=1 node scripts/sync-to-cos.mjs  # 重建本地 state
 */

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { join, resolve, dirname, posix } from 'path';
import { fileURLToPath } from 'url';
import { resolveDataDirs } from './lib/data-dirs.mjs';
import { withCacheKey } from './lib/latest-cache-key.mjs';
import { computeDataContentDigest } from './lib/data-content-digest.mjs';
import { cosConcurrency } from './lib/cos-sync-decision.mjs';
import { runQueue, cosSlots, cosSdkParallelLimit, setSlotAllocator, md5AllWithCache } from './lib/h1-sync-core.mjs';
import { slotAllocatorFromEnv } from './lib/cos-slots.mjs';
import { computeBookVersions, buildBookVersionShards, bookVersionShardPath, BOOK_VERSION_SHARD_DIR } from './lib/book-versions.mjs';
import { planVersionPrune, DEFAULT_KEEP_VERSIONS } from './lib/v-search-prune.mjs';
import { createCosOps } from './lib/h1-sync-core.mjs';
import { createStateGuard } from './lib/state-guard.mjs';
import { cosUploadClientOptions } from './lib/cos-domain.mjs';
import { createHash } from 'crypto';
import { createCos } from './lib/cos-client.mjs';
import { needsMpVerify, verifyMpObjects, repairedDirs, META_MD5 } from './lib/mp-verify.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── 加载 .env.local（不存在则跳过，CI 里用真实环境变量） ───
//
// 极简 dotenv：只处理 KEY=value，忽略空行 / # 开头。
// 已经存在于 process.env 的优先（避免 .env.local 误覆盖 CI 注入）。
const envLocal = resolve(__dirname, '..', '.env.local');
if (existsSync(envLocal)) {
    for (const line of readFileSync(envLocal, 'utf-8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!m || line.trim().startsWith('#')) continue;
        const [, k, vRaw] = m;
        const v = vRaw.replace(/^['"]|['"]$/g, '');
        if (!(k in process.env)) process.env[k] = v;
    }
}

// ─── 配置 ───

// 与 bundle-data.mjs 读同一组环境变量（KYG_DATA_ROOT／DATA_OUT_DIR／DATA_LATEST_FILE），默认 public/
const { dataDir: DATA_DIR, latestFile: LATEST_FILE } = resolveDataDirs();

const SECRET_ID = process.env.COS_SECRET_ID;
const SECRET_KEY = process.env.COS_SECRET_KEY;
const BUCKET = process.env.COS_BUCKET;
const REGION = process.env.COS_REGION || 'ap-shanghai';
const PATH_PREFIX = (process.env.COS_PATH_PREFIX || '').replace(/^\/+|\/+$/g, '');
const DRY_RUN = process.env.DRY_RUN === '1';
const REBUILD_STATE = process.env.SYNC_REBUILD_STATE === '1';
const KEEP_RAW = (process.env.COS_KEEP_VERSIONS || '').trim().toLowerCase();
const KEEP_VERSIONS = KEEP_RAW === 'off' ? null
    : (/^\d+$/.test(KEEP_RAW) ? Number(KEEP_RAW) : DEFAULT_KEEP_VERSIONS);

// 哪些子目录走 commit 隔离 v/<commit>/ — 主要是 search shards：
// 倒排索引文件互相关联，必须跟当前 entry snapshot 一致；进入 current/ 会导致
// 部分 client 拉到混合版本 → ID 不存在 / 旧 ID 取新 entry 等 bug。
const ISOLATED_DIRS = new Set(['search']);

// ─── 校验 ───

if (!existsSync(DATA_DIR)) {
    console.error(`❌ ${DATA_DIR} not found. Run bundle-data.mjs first.`);
    process.exit(1);
}
if (!existsSync(LATEST_FILE)) {
    console.error(`❌ ${LATEST_FILE} not found. Re-run bundle-data.mjs (latest.json now produced alongside version.json).`);
    process.exit(1);
}

// 按书版本清单 vers/ 是本脚本在上传前才生成的（见 main 的 Step 2'），上一次留在目录里的旧片不能进摘要、也不能被当成产物：先清掉。
if (!DRY_RUN) rmSync(join(DATA_DIR, BOOK_VERSION_SHARD_DIR), { recursive: true, force: true });

// 补上 cacheKey（bundle-data.mjs 产出的 latest.json 没有这个字段）。写回本地文件，
// 让本步之后读 $KYG_DATA_ROOT/latest.json 的环节（bundle 降级拷贝等）拿到同一份。
// 产物内容摘要也并进 cacheKey：打包脚本改了而三仓 commit 没变时，产物变了、键也要变（见 lib/data-content-digest.mjs）。
const contentDigest = computeDataContentDigest(DATA_DIR);
const latest = withCacheKey(JSON.parse(readFileSync(LATEST_FILE, 'utf-8')), contentDigest);
const shortCommit = latest.commitId;
if (!shortCommit || shortCommit === 'unknown') {
    console.error('❌ latest.json has no usable commitId. Aborting.');
    process.exit(1);
}
const cacheKey = latest.cacheKey;
const latestBody = Buffer.from(JSON.stringify(latest, null, 2) + '\n', 'utf-8');
if (!DRY_RUN) writeFileSync(LATEST_FILE, latestBody);

if (!DRY_RUN) {
    for (const [name, val] of Object.entries({ COS_SECRET_ID: SECRET_ID, COS_SECRET_KEY: SECRET_KEY, COS_BUCKET: BUCKET })) {
        if (!val) {
            console.error(`❌ Missing env ${name}`);
            process.exit(1);
        }
    }
}

// ─── 收集文件 ───

function walk(dir, base = dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const stat = statSync(full);
        if (stat.isDirectory()) {
            // 不能用 out.push(...walk(...))：spread 把每个元素当调用参数压栈，
            // entry/ 超过 ~10 万个文件后直接 RangeError: Maximum call stack
            // size exceeded（2026-08-25 大批量升格后首次触发）。
            for (const f of walk(full, base)) out.push(f);
        } else {
            const relative = full.slice(base.length + 1).split(/[\\/]/).join('/');
            // mtimeMs: 取整到毫秒避免 fs 精度抖动；配合 bundle 端的 writeIfChanged
            // 未变文件 mtime 不刷新，cache hit 跳过 md5 重算（节省 5-7 min / sync）
            out.push({ full, relative, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
        }
    }
    return out;
}

const files = walk(DATA_DIR);
const totalBytes = files.reduce((s, f) => s + f.size, 0);

function joinKey(...parts) {
    return parts.filter(Boolean).map(p => p.replace(/^\/+|\/+$/g, '')).join('/');
}

const currentPrefix = joinKey(PATH_PREFIX, 'current');
const versionPrefix = joinKey(PATH_PREFIX, 'v', cacheKey);  // 仅 search shards 用
// 旧前端（本次发布前加载的页面、CDN 上还没换掉的 JS）只认 commitId，拼的是
// v/<commitId>/search/。数据先于前端部署，这段时间里若只写新路径，旧页面的 L2
// 搜索会整片 404。所以 search 分片再用服务端 copy 放一份到旧路径（不走带宽）。
// 旧路径仍有「只 production 变时同 URL 换内容」的老问题，只影响旧前端；
// 新前端全量上线一段时间后可删掉这份副本。
const LEGACY_SEARCH_COPY = true;
const legacyVersionPrefix = joinKey(PATH_PREFIX, 'v', shortCommit);
const latestKey = joinKey(PATH_PREFIX, 'latest.json');

/** 给本地相对路径决定它的 COS key（数据走 current/，search 走 v/<cacheKey>/）。 */
function keyFor(relative) {
    const topDir = relative.split('/')[0];
    if (ISOLATED_DIRS.has(topDir)) {
        return `${versionPrefix}/${relative}`;
    }
    return `${currentPrefix}/${relative}`;
}

const isolatedFiles = files.filter(f => ISOLATED_DIRS.has(f.relative.split('/')[0]));
const sharedFiles = files.filter(f => !ISOLATED_DIRS.has(f.relative.split('/')[0]));

console.log(`\nsync-to-cos`);
console.log(`  bucket:   ${BUCKET}`);
console.log(`  region:   ${REGION}`);
console.log(`  source:   ${DATA_DIR}`);
console.log(`  shared:   cos://${BUCKET}/${currentPrefix}/  (${sharedFiles.length} files, ${(sharedFiles.reduce((s,f)=>s+f.size,0)/1024/1024).toFixed(1)} MB — 增量)`);
console.log(`  isolated: cos://${BUCKET}/${versionPrefix}/  (${isolatedFiles.length} files, ${(isolatedFiles.reduce((s,f)=>s+f.size,0)/1024/1024).toFixed(1)} MB — 全量)`);
if (LEGACY_SEARCH_COPY) console.log(`  legacy:   cos://${BUCKET}/${legacyVersionPrefix}/  (search 副本，给旧前端)`);
console.log(`  latest:   cos://${BUCKET}/${latestKey}  → { commitId: "${shortCommit}", cacheKey: "${cacheKey}" }`);
console.log(`  mode:     ${DRY_RUN ? 'DRY RUN' : 'UPLOAD'}\n`);

if (DRY_RUN) {
    console.log('— sample (first 5 of each) —');
    for (const f of sharedFiles.slice(0, 5)) {
        console.log(`  shared:   ${keyFor(f.relative)}  (${f.size} B)`);
    }
    for (const f of isolatedFiles.slice(0, 5)) {
        console.log(`  isolated: ${keyFor(f.relative)}  (${f.size} B)`);
    }
    console.log('\n(dry run, nothing uploaded)\n');
    process.exit(0);
}

// ─── 上传 ───

// FileParallelLimit + ChunkParallelLimit 提升整体并发；UserAgent 便于在 COS 访问日志里识别
// 并发上限：默认 80；三次 COS 同步在 deploy.yml 里并行跑时，用 COS_CONCURRENCY 各自调小，
// 总数不超过串行时的 80（overview#293 第 3 项，避免叠加后撞 COS 限流）
const CONCURRENCY = cosConcurrency(80);
// 三路共用并发预算、按待传数动态分配（lib/cos-slots.mjs；没设 COS_PLAN_DIR 就是静态并发 CONCURRENCY）。须在建 COS 客户端之前设
if (!DRY_RUN) setSlotAllocator(slotAllocatorFromEnv('current'));
const cos = createCos({
    SecretId: SECRET_ID,
    SecretKey: SECRET_KEY,
    FileParallelLimit: cosSdkParallelLimit(),
    ChunkParallelLimit: 8,
    Timeout: 60 * 1000,
    ...cosUploadClientOptions(),
});

function ext(name) {
    const i = name.lastIndexOf('.');
    return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

function contentTypeFor(relative) {
    switch (ext(relative)) {
        case 'json': return 'application/json; charset=utf-8';
        case 'txt':  return 'text/plain; charset=utf-8';
        case 'md':   return 'text/markdown; charset=utf-8';
        case 'png':  return 'image/png';
        case 'jpg':
        case 'jpeg': return 'image/jpeg';
        case 'svg':  return 'image/svg+xml';
        case 'webp': return 'image/webp';
        case 'woff2': return 'font/woff2'; // 对读章生僻字子集（GUJI-701）
        default:     return 'application/octet-stream';
    }
}

// v/{cacheKey}/search/ 下文件不可变（任一仓变 cacheKey 就变），1 年长缓存
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
// current/ 下文件按 ?v=<cacheKey> cache-bust，所以也按 immutable 缓存（不同 ?v 视为不同对象）
const SHARED_CACHE = 'public, max-age=31536000, immutable';
// latest.json 是软指针，30 秒
const LATEST_CACHE = 'public, max-age=30, must-revalidate';

// 小文件阈值：低于此走 putObject（轻量单 PUT，零事件循环开销）；
// 高于此走 uploadFile（自动 multipart）。
// 10-06：COS 迁上海后，美国 runner 单 PUT 上 MB 级文件会被对端断开（EPIPE 让整个进程崩）或报签名无效，
// 所以超过 1 MB 就走分块（每块 1 MB，各自签名、各自重试）。
const SMALL_FILE_THRESHOLD = 1 * 1024 * 1024;  // 1 MB

/** 本地文件 MD5（相对路径 → md5），上传分块对象时写进元数据 */
const uploadMd5 = new Map();

async function uploadOne({ full, relative, size }, attempt = 1) {
    const key = keyFor(relative);
    const cacheControl = ISOLATED_DIRS.has(relative.split('/')[0]) ? IMMUTABLE_CACHE : SHARED_CACHE;
    try {
        if (size <= SMALL_FILE_THRESHOLD) {
            return await new Promise((resolveP, rejectP) => {
                cos.putObject({
                    Bucket: BUCKET,
                    Region: REGION,
                    Key: key,
                    Body: readFileSync(full),
                    ContentType: contentTypeFor(relative),
                    CacheControl: cacheControl,
                }, (err) => err ? rejectP(err) : resolveP({ key, size }));
            });
        }
        return await new Promise((resolveP, rejectP) => {
            cos.uploadFile({
                Bucket: BUCKET,
                Region: REGION,
                Key: key,
                FilePath: full,
                ContentType: contentTypeFor(relative),
                CacheControl: cacheControl,
                SliceSize: 1024 * 1024,      // 超过 1 MB 就分块
                ChunkSize: 1024 * 1024,      // 每块 1 MB
                ChunkRetryTimes: 4,
                onProgress: () => {},
                // 分块对象的 ETag 不是 MD5：把本地 MD5 存进元数据，下次从 COS 重建 state 时靠它判断内容变没变（lib/mp-verify.mjs）
                ...(uploadMd5.get(relative) ? { Headers: { [META_MD5]: uploadMd5.get(relative) } } : {}),
            }, (err) => err ? rejectP(err) : resolveP({ key, size }));
        });
    } catch (e) {
        // 签名类错误也重试（重试会重新签名）：COS 迁上海后，美国 runner 传大文件（multipart）要几分钟，
        // 偶发 SignatureDoesNotMatch「The Signature you specified is invalid」／签名过期，10-05 测试站部署因此整步失败
        const transient = /ECONNRESET|EPIPE|ETIMEDOUT|EAI_AGAIN|socket hang up|network|Signature|RequestTimeTooSkewed|expired/i
            .test(`${e.message || ''} ${e.code || ''}`);
        if (transient && attempt < 4) {
            await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
            return uploadOne({ full, relative, size }, attempt + 1);
        }
        throw e;
    }
}

async function deleteOne(key, attempt = 1) {
    try {
        return await new Promise((resolveP, rejectP) => {
            cos.deleteObject({
                Bucket: BUCKET, Region: REGION, Key: key,
            }, (err) => err ? rejectP(err) : resolveP());
        });
    } catch (e) {
        const transient = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(e.message || '');
        if (transient && attempt < 4) {
            await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
            return deleteOne(key, attempt + 1);
        }
        throw e;
    }
}

async function uploadLatest() {
    return new Promise((resolveP, rejectP) => {
        cos.putObject({
            Bucket: BUCKET,
            Region: REGION,
            Key: latestKey,
            Body: latestBody,
            ContentType: 'application/json; charset=utf-8',
            CacheControl: LATEST_CACHE,
        }, (err) => err ? rejectP(err) : resolveP());
    });
}

/**
 * List 一个 prefix 下所有对象的 key + etag —— 用于增量 sync。
 *
 * 用法：
 *   1. 当前 versionPrefix：判断哪些 key 已经传过（断点续传）
 *   2. 上一个 commit 的 versionPrefix：判断哪些 key 内容跟本地一样（→ copy-object）
 *
 * ETag 对单 PUT 对象 = `"hex_md5"`（带双引号）。multipart 上传会变格式，
 * 但 sync-to-cos.mjs 对小文件走 putObject（单 PUT），ETag 即文件 MD5。
 */
async function listPrefixEtags(prefix) {
    const map = new Map();  // relativeKey → md5 hex (no quotes)
    let marker = '';
    let pages = 0;
    const stripQuotes = (s) => (s || '').replace(/^"|"$/g, '');
    while (true) {
        const res = await new Promise((resolveP, rejectP) => {
            cos.getBucket({
                Bucket: BUCKET, Region: REGION,
                Prefix: prefix,
                Marker: marker,
                MaxKeys: 1000,
            }, (err, data) => err ? rejectP(err) : resolveP(data));
        });
        for (const obj of res.Contents || []) {
            const rel = obj.Key.slice(prefix.length);
            const etag = stripQuotes(obj.ETag);
            // 分块上传的对象 ETag 形如 "<hash>-<块数>"，不是文件 MD5：记成 mp:<字节数>，比对时按大小判断，免得每次都重传
            map.set(rel, etag.includes('-') ? `mp:${obj.Size}` : etag);
        }
        pages++;
        if (res.IsTruncated === 'true' || res.IsTruncated === true) {
            marker = res.NextMarker || res.Contents[res.Contents.length - 1].Key;
        } else {
            break;
        }
    }
    return { map, pages };
}

/** 读取 cos://bucket/latest.json 的 commitId，无 → null（首次发布） */
async function getPreviousCommitId() {
    try {
        const res = await new Promise((resolveP, rejectP) => {
            cos.getObject({ Bucket: BUCKET, Region: REGION, Key: latestKey },
                (err, data) => err ? rejectP(err) : resolveP(data));
        });
        const body = JSON.parse(res.Body.toString('utf-8'));
        return body.commitId || null;
    } catch {
        return null;
    }
}

/** 本地 MD5（hex）。文件 < 10 MB 一次读完，>= 10 MB 流式（极少触发）。 */
function md5OfFile(path, size) {
    const hash = createHash('md5');
    hash.update(readFileSync(path));
    return hash.digest('hex');
}

// ─── MD5 缓存（mtime + size keyed） ───
// 配合 bundle-data.mjs 的 writeIfChanged 使用：未变文件 mtime/size 不变 →
// 直接复用上次的 md5，跳过 readFile + hash（232K 文件能从 7-8 min 压到 < 30s）。
// Cache miss 时正常算 md5 并写回缓存。
const HASH_CACHE_FILE = resolve(__dirname, '..', '.next', '.sync-hash-cache.json');

// ─── sync-state file（上次成功 sync 的 remote 状态） ───
// 格式：{ version: 2, files: { "entry/X.json": "md5hex", ... } }
// 注意 key 是本地相对路径，不是 COS key（COS key 由 keyFor 派生）。
// 增量同步靠这个判断：local md5 vs state md5 → put/skip/delete。
const SYNC_STATE_FILE = resolve(__dirname, '..', '.next', '.sync-state.json');

function loadSyncState() {
    try {
        if (!existsSync(SYNC_STATE_FILE)) return null;
        const raw = JSON.parse(readFileSync(SYNC_STATE_FILE, 'utf-8'));
        if (raw?.version !== 2 || !raw?.files) return null;
        return new Map(Object.entries(raw.files));
    } catch (e) {
        console.warn(`  sync-state load failed (${e.message}), will rebuild`);
        return null;
    }
}

/** state 文件里附带的版本记录（generation／pointer，见 lib/state-guard.mjs）；没有或读不出为 null。 */
function loadSyncStateMeta() {
    try {
        if (!existsSync(SYNC_STATE_FILE)) return null;
        const raw = JSON.parse(readFileSync(SYNC_STATE_FILE, 'utf-8'));
        if (raw?.version !== 2 || !raw?.files) return null;
        return {
            generation: typeof raw.generation === 'string' ? raw.generation : null,
            pointer: typeof raw.pointer === 'string' ? raw.pointer : null,
        };
    } catch {
        return null;
    }
}

function saveSyncState(stateMap, meta = {}) {
    try {
        mkdirSync(dirname(SYNC_STATE_FILE), { recursive: true });
        const doc = { version: 2, savedAt: new Date().toISOString(), files: Object.fromEntries(stateMap) };
        if (meta.generation) doc.generation = meta.generation;
        if (meta.pointer != null) doc.pointer = meta.pointer;
        writeFileSync(SYNC_STATE_FILE, JSON.stringify(doc), 'utf-8');
    } catch (e) {
        console.warn(`  sync-state save failed (${e.message}), ignored (next sync will rebuild)`);
    }
}

/** 从 COS 列 current/ 所有 key+etag，构造 state map（fallback：state 丢失或 --rebuild）。 */
async function rebuildStateFromCos() {
    const stateMap = new Map();
    // 只重建 shared current/，isolated v/<commit>/search/ 每次必传不需要 state
    const { map, pages } = await listPrefixEtags(currentPrefix + '/');
    for (const [rel, md5] of map) {
        stateMap.set(rel, md5);
    }
    console.log(`  rebuilt state from cos: ${stateMap.size} keys in ${pages} pages`);
    return stateMap;
}

function loadHashCache() {
    try {
        if (!existsSync(HASH_CACHE_FILE)) return new Map();
        const raw = JSON.parse(readFileSync(HASH_CACHE_FILE, 'utf-8'));
        return new Map(Object.entries(raw));
    } catch (e) {
        console.warn(`  hash cache load failed (${e.message}), starting fresh`);
        return new Map();
    }
}

function saveHashCache(cache) {
    try {
        mkdirSync(dirname(HASH_CACHE_FILE), { recursive: true });
        const obj = Object.fromEntries(cache);
        writeFileSync(HASH_CACHE_FILE, JSON.stringify(obj), 'utf-8');
    } catch (e) {
        console.warn(`  hash cache save failed (${e.message}), ignored`);
    }
}

/** 查 cache，hit 返回缓存的 md5；miss 时计算并写回。 */
function md5WithCache(file, cache) {
    const key = file.relative;
    const entry = cache.get(key);
    if (entry && entry.size === file.size && entry.mtimeMs === file.mtimeMs) {
        return { md5: entry.md5, hit: true };
    }
    const md5 = md5OfFile(file.full, file.size);
    cache.set(key, { size: file.size, mtimeMs: file.mtimeMs, md5 });
    return { md5, hit: false };
}

/** COS 服务端 copy-object —— 不走带宽，按 PUT 计费。 */
async function copyOne(srcKey, destKey, attempt = 1) {
    try {
        return await new Promise((resolveP, rejectP) => {
            cos.putObjectCopy({
                Bucket: BUCKET, Region: REGION,
                Key: destKey,
                // CopySource 走 HTTP header，含 CJK / 空格等会被 Node http 拒绝
                // （"Invalid character in header content"）。按 RFC 3986 编码路径，
                // 保留 '/' 分隔符。
                CopySource: `${BUCKET}.cos.${REGION}.myqcloud.com/${encodeURI(srcKey)}`,
            }, (err) => err ? rejectP(err) : resolveP());
        });
    } catch (e) {
        const transient = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(e.message || '');
        if (transient && attempt < 4) {
            await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
            return copyOne(srcKey, destKey, attempt + 1);
        }
        throw e;
    }
}


// ─── 清理旧的 v/<版本键>/ 搜索分片目录（overview#410） ───
// 每次发布往 v/ 下写两个目录（cacheKey 与 commitId），以前从不删，桶里对象数涨到 139 万，远多于在用的约 33 万。
// 只在本次发布全部成功、latest.json 已指向新版本之后做；任何一步失败只警告，不影响发布结果。

function cosCall(method, params) {
    return new Promise((resolveP, rejectP) => {
        cos[method]({ Bucket: BUCKET, Region: REGION, ...params }, (err, data) => err ? rejectP(err) : resolveP(data));
    });
}

const isTruncated = (res) => res.IsTruncated === 'true' || res.IsTruncated === true;

/** v/ 下各版本目录及其最后写入时间（取目录里第一个对象的 LastModified，一次发布里分片是连着写的）。 */
async function listVersionDirs() {
    const root = joinKey(PATH_PREFIX, 'v') + '/';
    const names = [];
    let marker = '';
    while (true) {
        const res = await cosCall('getBucket', { Prefix: root, Delimiter: '/', Marker: marker, MaxKeys: 1000 });
        const cps = res.CommonPrefixes || [];
        for (const cp of cps) names.push(cp.Prefix.slice(root.length).replace(/\/$/, ''));
        if (!isTruncated(res)) break;
        marker = res.NextMarker || (cps.length ? cps[cps.length - 1].Prefix : '');
        if (!marker) break;
    }
    const dirs = [];
    await runQueue(names, 16, async (name) => {
        const res = await cosCall('getBucket', { Prefix: `${root}${name}/`, MaxKeys: 1 });
        const t = res.Contents?.[0]?.LastModified ? Date.parse(res.Contents[0].LastModified) : null;
        dirs.push({ name, lastModified: Number.isNaN(t) ? null : t });
    }, 'list-v');
    return { root, dirs };
}

/**
 * 删掉一个目录（前缀）下的全部对象，每批 1000 个。返回删掉的个数。
 * 按 Marker 往后翻页（不是每次从头重列），所以某几个删不掉也不会死循环；逐个检查返回里的 Error，
 * 只统计真正删掉的，有删不掉的最后抛错（由 pruneOldVersions 记成警告，下次发布再试）。
 */
async function deletePrefix(prefix) {
    let deleted = 0;
    const failed = [];
    let marker = '';
    while (true) {
        const res = await cosCall('getBucket', { Prefix: prefix, Marker: marker, MaxKeys: 1000 });
        const keys = (res.Contents || []).map(o => ({ Key: o.Key }));
        if (keys.length > 0) {
            const del = await cosCall('deleteMultipleObject', { Objects: keys, Quiet: true });
            const errs = del?.Error ? [].concat(del.Error) : [];
            for (const e of errs) failed.push(e.Key);
            deleted += keys.length - errs.length;
        }
        if (!isTruncated(res) || keys.length === 0) break;
        marker = res.NextMarker || keys[keys.length - 1].Key;
    }
    if (failed.length > 0) throw new Error(`${prefix} 下 ${failed.length} 个对象没删掉（如 ${failed[0]}）`);
    return deleted;
}

async function pruneOldVersions() {
    if (KEEP_VERSIONS == null) {
        console.log('\n  COS_KEEP_VERSIONS=off，不清理旧的 v/ 目录');
        return;
    }
    try {
        const { root, dirs } = await listVersionDirs();
        const { toDelete, toKeep } = planVersionPrune(dirs, { protect: [cacheKey, shortCommit], keep: KEEP_VERSIONS, now: Date.now() });
        console.log(`\n  v/ 下 ${dirs.length} 个版本目录：留 ${toKeep.length}（最近 ${KEEP_VERSIONS} 个＋24 小时内的＋本次 2 个），删 ${toDelete.length}`);
        if (toDelete.length === 0) return;
        let objects = 0;
        const r = await runQueue(toDelete, 4, async (name) => { const n = await deletePrefix(`${root}${name}/`); objects += n; }, 'prune-v');
        console.log(`  ✓ 清掉 ${r.done}/${toDelete.length} 个旧版本目录，共 ${objects} 个对象（${r.elapsed.toFixed(1)}s）`);
        if (r.failures.length > 0) console.warn(`  ⚠ ${r.failures.length} 个目录没清干净，下次发布会再试`);
    } catch (e) {
        console.warn(`  ⚠ 清理旧 v/ 目录失败（不影响本次发布）：${e.message}`);
    }
}

async function main() {

    // ── Step 1: 加载或重建 state ──
    // state 可信度保护（lib/state-guard.mjs）：上一次同步中途被取消／失败时桶已被改了一部分，缓存里留的是更早的旧 state，
    // 拿它判断会把「已被换成别的内容」的对象当成没变而跳过（run 37580114922 被取消、37588367536 取回旧 state 的事故）。
    // 先核对 COS 上的写前标记与现行 latest.json 的 cacheKey，对不上就丢掉 state、从 COS 列出重建。
    const guard = createStateGuard({
        ops: createCosOps({ cos, bucket: BUCKET, region: REGION }),
        pathPrefix: PATH_PREFIX, name: 'current', pointerKey: latestKey,
    });
    let stateMap = REBUILD_STATE ? null : loadSyncState();
    if (stateMap) {
        const g = await guard.check(loadSyncStateMeta());
        if (g.trusted) {
            console.log(`  state 可信（版本标记与 latest.json 都对得上）`);
        } else {
            console.log(`  local sync-state 不可信（${g.reason}），丢弃`);
            stateMap = null;
        }
    }
    if (!stateMap) {
        if (REBUILD_STATE) {
            console.log(`  SYNC_REBUILD_STATE=1: ignoring local state, listing COS...`);
        } else {
            console.log(`  no usable local sync-state, listing COS to rebuild...`);
        }
        const tList = Date.now();
        stateMap = await rebuildStateFromCos();
        console.log(`  (${((Date.now() - tList) / 1000).toFixed(1)}s)`);
    } else {
        console.log(`  loaded sync-state: ${stateMap.size} known keys (skip listing)`);
    }

    // ── Step 2: 计算本地 MD5 ──
    console.log(`  computing local MD5s for ${files.length} files (mtime cache enabled)...`);
    const tHash = Date.now();
    const hashCache = loadHashCache();
    const cacheSizeBefore = hashCache.size;
    // 未命中的多线程算（lib/md5-pool.mjs）：199 万个文件原来单线程 343 秒
    const { localMd5, cacheHits } = await md5AllWithCache(files, hashCache);  // relative → md5
    saveHashCache(hashCache);
    console.log(`  hashed ${files.length} files in ${((Date.now() - tHash) / 1000).toFixed(1)}s (cache hit ${cacheHits}/${files.length}, cache size ${cacheSizeBefore}→${hashCache.size})`);

    // ── Step 2': 按书版本清单（数据地址按书版本化，docs/数据地址按书版本化.md） ──
    // 每本书 items/<id>/** 的内容摘要 → current/vers/<书ID末2位>.json 分片。生成后当作普通 shared 文件进增量上传：
    // 内容没变的片 md5 一致自动跳过，书被删光后的空片自动当孤儿删掉。分片先于 latest.json 上传。
    {
        const versions = computeBookVersions(files, (rel) => localMd5.get(rel));
        const shards = buildBookVersionShards(versions);
        let bytes = 0;
        for (const [key, body] of shards) {
            const rel = bookVersionShardPath(key);
            const full = join(DATA_DIR, rel);
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, body, 'utf-8');
            const st = statSync(full);
            const f = { full, relative: rel, size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
            files.push(f);
            sharedFiles.push(f);
            localMd5.set(rel, createHash('md5').update(body).digest('hex'));
            bytes += st.size;
        }
        console.log(`  book versions: ${versions.size} books → ${shards.size} shards in ${BOOK_VERSION_SHARD_DIR}/ (${(bytes / 1024).toFixed(0)} KB)`);
    }

    // ── Step 3: 分流 ──
    // shared: 用 state 增量
    const sharedToUpload = [];
    let sharedSkipped = 0;
    for (const [rel, md5] of localMd5) uploadMd5.set(rel, md5);
    const mpUnverified = new Set();  // 超额度没核对的分块对象：state 不能记成「已同步」
    const mpCandidates = [];  // state 里是「mp:大小」（从 COS 重建的分块对象）且本地大小相同：大小一样不等于内容一样，要核对
    for (const f of sharedFiles) {
        const stateMd5 = stateMap.get(f.relative);
        if (stateMd5 === localMd5.get(f.relative)) {
            sharedSkipped++;
        } else if (needsMpVerify(stateMd5, f.size)) {
            mpCandidates.push(f);
        } else {
            sharedToUpload.push(f);
        }
    }
    if (mpCandidates.length > 0) {
        const byKey = new Map(mpCandidates.map(f => [keyFor(f.relative), f]));
        const downloadBudget = Number(process.env.MP_VERIFY_DOWNLOAD_BYTES || 8e9);
        const backfillBudget = Number(process.env.MP_VERIFY_BACKFILL_BYTES || 1.5e9);
        console.log(`  分块对象核对：${mpCandidates.length} 个（${(mpCandidates.reduce((a, f) => a + f.size, 0) / 1e9).toFixed(2)} GB），下载额度 ${(downloadBudget / 1e9).toFixed(1)} GB、补元数据重传额度 ${(backfillBudget / 1e9).toFixed(1)} GB`);
        const tMp = Date.now();
        const callCos = (method, params) => new Promise((ok, no) => cos[method]({ Bucket: BUCKET, Region: REGION, ...params }, (e, d) => e ? no(e) : ok(d)));
        const r = await verifyMpObjects(
            mpCandidates.map(f => ({ key: keyFor(f.relative), size: f.size, md5: localMd5.get(f.relative) })),
            {
                head: async (key) => ({ meta: (await callCos('headObject', { Key: key })).headers?.[META_MD5] || '' }),
                get: async (key) => (await callCos('getObject', { Key: key })).Body,
            },
            { downloadBudget, backfillBudget, concurrency: 24 });
        for (const key of r.upload) sharedToUpload.push(byKey.get(key));
        // 内容不同而重传的对象所在目录：交给 data.yml 清节点缓存（地址不变、内容变了，节点按 immutable 缓存着旧内容）
        if (process.env.SYNC_REPAIRED_FILE && !DRY_RUN) {
            const dirs = repairedDirs(r);
            writeFileSync(process.env.SYNC_REPAIRED_FILE, dirs.map(d => d + '\n').join(''), 'utf-8');
            if (dirs.length > 0) console.log(`  内容不同的对象分布在 ${dirs.length} 个目录，同步后清节点缓存`);
        }
        sharedSkipped += r.same.length + r.skipped.length;
        for (const key of r.skipped) mpUnverified.add(byKey.get(key).relative);
        console.log(`  分块对象核对完成（${((Date.now() - tMp) / 1000).toFixed(0)} 秒）：内容相同 ${r.same.length}、内容不同要重传 ${r.upload.length - r.backfill.length}、`
            + `内容相同但补元数据重传 ${r.backfill.length}、超额度暂按没变 ${r.skipped.length}`);
        for (const key of r.upload.filter(k => !r.backfill.includes(k)).slice(0, 20)) console.log(`    内容不同：${key}`);
        if (r.skipped.length > 0) console.warn(`  ⚠ ${r.skipped.length} 个分块对象超额度没核对，按没变处理；下次发布会接着核`);
    }
    // isolated: 每次必传到新 v/<cacheKey>/search/
    const isolatedToUpload = isolatedFiles;
    // orphan: state 里有但本地没了
    const localRelSet = new Set(files.map(f => f.relative));
    const orphanKeys = [];
    for (const rel of stateMap.keys()) {
        // 只处理 shared 的孤儿（isolated 走 commit 隔离，旧 v/<oldcommit>/ 通过别的方式清理）
        if (ISOLATED_DIRS.has(rel.split('/')[0])) continue;
        if (!localRelSet.has(rel)) orphanKeys.push(rel);
    }

    const sharedUploadBytes = sharedToUpload.reduce((s, f) => s + f.size, 0);
    const isolatedUploadBytes = isolatedToUpload.reduce((s, f) => s + f.size, 0);
    console.log(`  plan:`);
    console.log(`    shared:   ${sharedSkipped} skip · ${sharedToUpload.length} upload (${(sharedUploadBytes / 1024 / 1024).toFixed(1)} MB) · ${orphanKeys.length} delete`);
    console.log(`    isolated: ${isolatedToUpload.length} upload (${(isolatedUploadBytes / 1024 / 1024).toFixed(1)} MB) — 全量到 v/${cacheKey}/`);

    // 动桶之前先写 dirty 标记（失败就中止、什么都不动）；latest.json 写完后才改 clean
    const generation = await guard.begin();

    const allFailures = [];

    // ── Step 4a／4b: 上传 isolated 全量（8 个大文件、113 MB）与 shared 增量，合成一个队列 ──
    // 原来 isolated 排在 shared 之后单独传，要多等约 5 分钟；两者互不依赖。isolated 放队首，大文件先开跑、与 shared 的小文件并行。
    // 不是两个 runQueue 同时跑：动态并发份额（lib/cos-slots.mjs）按进程登记「剩余待传数」，同进程两个队列会互相覆盖登记。
    // latest.json、legacy copy、孤儿清理都在整个队列成功之后（下面各步仍按 allFailures 判断）
    const uploadItems = [...isolatedToUpload, ...sharedToUpload];
    if (uploadItems.length > 0) {
        console.log(`  uploading isolated (${isolatedToUpload.length} search shards) + shared (${sharedToUpload.length})...`);
        const r = await runQueue(uploadItems, cosSlots(), uploadOne, 'shared-up');
        console.log(`  ✓ uploaded ${r.done}/${uploadItems.length} in ${r.elapsed.toFixed(1)}s`);
        allFailures.push(...r.failures);
    }

    // ── Step 4b': search 分片服务端 copy 到旧路径 v/<commitId>/（给旧前端） ──
    if (LEGACY_SEARCH_COPY && isolatedToUpload.length > 0 && allFailures.length === 0) {
        console.log(`  copying isolated → ${legacyVersionPrefix}/ (legacy)...`);
        const r = await runQueue(isolatedToUpload, cosSlots(),
            (f) => copyOne(keyFor(f.relative), `${legacyVersionPrefix}/${f.relative}`), 'legacy-copy');
        console.log(`  ✓ legacy copied ${r.done}/${isolatedToUpload.length} in ${r.elapsed.toFixed(1)}s`);
        allFailures.push(...r.failures);
    }

    // ── Step 4c: 删 orphan ──
    if (orphanKeys.length > 0) {
        console.log(`  deleting orphans...`);
        const r = await runQueue(orphanKeys, cosSlots(),
            (rel) => deleteOne(`${currentPrefix}/${rel}`), 'delete');
        console.log(`  ✓ deleted ${r.done}/${orphanKeys.length} in ${r.elapsed.toFixed(1)}s`);
        allFailures.push(...r.failures);
    }

    if (allFailures.length > 0) {
        console.error(`\n❌ ${allFailures.length} op(s) failed. NOT updating latest.json or state. Re-run to retry.`);
        process.exit(2);
    }

    // ── Step 5: 写 state（成功后才更新，失败保留旧 state 让下次重试） ──
    const newState = new Map();
    for (const f of sharedFiles) {
        newState.set(f.relative, mpUnverified.has(f.relative) ? `mp:${f.size}` : localMd5.get(f.relative));
    }
    saveSyncState(newState, { generation, pointer: cacheKey });
    console.log(`  ✓ sync-state saved (${newState.size} keys)`);

    // ── Step 6: latest.json ──
    console.log(`\n  writing latest.json → cos://${BUCKET}/${latestKey}`);
    await uploadLatest();
    console.log(`  ✓ latest.json now points to commit ${shortCommit} (cacheKey ${cacheKey})`);
    await guard.finish(generation, cacheKey);

    // ── Step 7: 清理旧的 v/<版本键>/ 目录 ──
    await pruneOldVersions();

    console.log(`\n✅ sync-to-cos complete\n`);
}

main().catch(err => {
    console.error(`\n❌ Fatal: ${err.message}`);
    process.exit(1);
});
