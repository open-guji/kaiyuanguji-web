/**
 * COS 数据源支持
 *
 * 流程：
 *   1. 浏览器启动 fetch `${COS_BASE}/latest.json` 拿当前发布的版本键：优先 cacheKey
 *      （三仓 commit 合成键），旧数据没有该字段时回退 commitId（见 data-version.ts）
 *   2. entry/ 与 index/ 走 commit-independent 的 `${COS_BASE}/current/`，
 *      靠 `?v=${版本键}` 让 CDN 区分版本（见 withCacheBust）；
 *      search 分片仍走 `${COS_BASE}/v/${版本键}/search`，版本隔离（见 getCosSearchBaseUrl）
 *      只用 draft 的 commitId 当版本键时，只有 production／book-text 变的发布
 *      URL 不变，immutable 缓存一直吐旧版（overview#169），所以改用 cacheKey。
 *   3. 回滚 = 改 latest.json 一个文件，30 秒生效
 *
 * ⚠️ 排查线上数据别只用 `?v=<commit>` 做 cache-buster
 *   current/* 带 `Cache-Control: immutable, max-age=31536000`。bundle 重建后同名
 *   URL 内容会变，但边缘节点可能仍握着旧副本——`?v=` 是同一个 commit 值，穿不透。
 *   2026-09-05 实测：新写入的 Book.dating 在 `?v=<commit>` 下返回 null，换随机串
 *   立刻拿到正确数据。手工核验线上一律用随机 cache-buster，否则会把「CDN 没刷新」
 *   误判成「数据没发布」。同类坑另见 latest.json 被缓存数小时那次。
 *
 * 设计要点：
 *   - getTransport() 必须保持同步 → 用 Proxy 包装 BundleStorage，方法被调用时再 await 版本
 *   - 版本号在模块级 promise 共享 → CosStorage 和 search worker init 共用一次 fetch
 *   - sessionStorage 不缓存版本：每次首屏拉一次 ~150B latest.json 成本可忽略，但可保证回滚立即生效
 */

import { BundleStorage } from 'book-index-ui/storage';
import type { IndexStorage } from 'book-index-ui/storage';
import { extractType } from 'book-index-ui';
import type { IndexEntry } from 'book-index-ui';
import { buildPromotionMap, PROMOTION_SHARD_KEY_LENGTH } from './promotions';
import { reportError, setRelease } from './error-report';
import { fetchRetry } from './fetch-retry';
import { dataVersionKey, type LatestPointer } from './data-version';
import { bookVersionShardKey, bookVersionShardUrl, parseBookVersionShard, type BookVersionShard } from './book-version';

export const COS_BASE = (process.env.NEXT_PUBLIC_COS_BASE || '').replace(/\/$/, '');

/**
 * A3 第一期：条目按内容哈希寻址（h1 布局），开关默认关，走现行路径。
 * 见 nextjs/scripts/bundle-hashed.mjs + sync-h1-to-cos.mjs。
 * `NEXT_PUBLIC_DATA_LAYOUT=hashed` 才启用；任何其他值（含未设置）走现行 `current/` 路径。
 */
const DATA_LAYOUT: 'legacy' | 'hashed' =
    process.env.NEXT_PUBLIC_DATA_LAYOUT === 'hashed' ? 'hashed' : 'legacy';

let _versionPromise: Promise<string> | null = null;

/**
 * 阅读页服务端随首屏数据给的版本键（GUJI-699）：取对读数据文件（char／cord／punct／entity／norm）时直接用，
 * 不先等 latest.json。只管这几个文件，其余取数照旧读不缓存的 latest.json。
 * 与页面里的首屏数据（manifest、目录）、head 里的 preload 同一份版本，读到的是一致的一套；
 * 页面被 CDN 缓存期间数据换了版本，读的是那一版的不可变文件，仍自洽。超过 SEEDED_VERSION_TTL_MS 就不再用（长时间停留后翻章按最新版本取）。
 */
let _seededTextVersion: { key: string; at: number } | null = null;
const SEEDED_VERSION_TTL_MS = 30 * 60 * 1000;
/**
 * 页面被 CDN 缓存很久（s-maxage 一小时，stale-while-revalidate 一年）后，里面写死的版本键可能早已不是线上现行的：
 * 数据发版后读者拿到旧页，用旧键取到旧版 cord，坐标与已换的书影对不上（殿本换文淵閣本时出过）。
 * 所以服务端把渲染时刻一并交来，页面比这个老就不信种子，回头读不缓存的 latest.json 取现行键。
 */
export const SEEDED_PAGE_MAX_AGE_MS = 10 * 60 * 1000;

export function seedTextFileVersion(key: string | undefined | null, renderedAt?: number | null): void {
    if (typeof key !== 'string' || !/^[\w.-]+$/.test(key) || _seededTextVersion?.key === key) return;
    // 没给渲染时刻（旧页面、旧种子）按过期处理；时刻在未来（时钟偏差）当作刚渲染
    if (typeof renderedAt !== 'number' || !Number.isFinite(renderedAt) || Date.now() - renderedAt > SEEDED_PAGE_MAX_AGE_MS) return;
    _seededTextVersion = { key, at: Date.now() };
}

/**
 * 数据地址按书版本化（docs/数据地址按书版本化.md）：current/items/<书 ID>/** 的 `?v=` 用这本书自己的 bookVer。
 * 服务端渲染阅读页时把这本书的 bookVer 随种子交来（与 head 里 preload 的地址同一个）；同样受页面年龄约束。
 */
let _seededBookVersion: { id: string; v: string | null; at: number } | null = null;

/** v 为字符串＝这本书的 bookVer；null＝服务端查过、这本书没有（用全局键，不必再取清单）；undefined＝旧页面没给，浏览器自己查 */
export function seedBookVersion(id: string | undefined | null, v: string | null | undefined, renderedAt?: number | null): void {
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || v === undefined) return;
    if (v !== null && (typeof v !== 'string' || !/^[\w.-]+$/.test(v))) return;
    if (typeof renderedAt !== 'number' || !Number.isFinite(renderedAt) || Date.now() - renderedAt > SEEDED_PAGE_MAX_AGE_MS) return;
    _seededBookVersion = { id, v, at: Date.now() };
}

function seededBookVersion(id: string): string | null | undefined {
    if (!_seededBookVersion || _seededBookVersion.id !== id || Date.now() - _seededBookVersion.at > SEEDED_VERSION_TTL_MS) return undefined;
    return _seededBookVersion.v;
}

const _bookVerShards = new Map<string, { p: Promise<BookVersionShard | null>; failedAt?: number }>();
/** 取不到的清单片（旧数据没有 vers/、网络错）记这么久不再重取，免得每次取文件都去撞一次 404 */
const BOOK_VER_SHARD_RETRY_MS = 60 * 1000;

/**
 * 这本书的版本号（取不到一律返回 null，调用方回退全局键）：先看种子，再取清单分片 current/vers/<末2位>.json。
 * 分片用全局 cacheKey 做 `?v=`，每次发布换一次，所以清单永远是新的；分片只有几百字节。
 */
async function lookupBookVersion(id: string): Promise<string | null> {
    const seeded = seededBookVersion(id);
    if (seeded !== undefined) return seeded;
    const shardKey = bookVersionShardKey(id);
    if (!shardKey || !COS_BASE) return null;
    try {
        let e = _bookVerShards.get(shardKey);
        if (e?.failedAt !== undefined && Date.now() - e.failedAt > BOOK_VER_SHARD_RETRY_MS) e = undefined;
        if (!e) {
            const globalKey = seededTextVersion() ?? await resolveCosVersion();
            const entry: { p: Promise<BookVersionShard | null>; failedAt?: number } = {
                p: fetch(bookVersionShardUrl(`${COS_BASE}/current`, shardKey, globalKey))
                    .then(r => (r.ok ? r.json() : null))
                    .then(j => parseBookVersionShard(j))
                    .catch(() => null),
            };
            entry.p.then(r => { if (!r) entry.failedAt = Date.now(); });
            _bookVerShards.set(shardKey, entry);
            e = entry;
        }
        return (await e.p)?.[id] ?? null;
    } catch {
        return null;
    }
}

/** current/ 下一份相对路径的 `?v=`：书内文件（items/<id>/…）用 bookVer，其余或查不到用全局键 */
async function versionKeyForPath(relPath: string): Promise<string> {
    const m = /^items\/([\w-]+)\//.exec(relPath);
    if (m) {
        const bv = await lookupBookVersion(m[1]);
        if (bv) return bv;
    }
    return seededTextVersion() ?? await resolveCosVersion();
}

function seededTextVersion(): string | null {
    if (!_seededTextVersion || Date.now() - _seededTextVersion.at > SEEDED_VERSION_TTL_MS) return null;
    return _seededTextVersion.key;
}

/**
 * 解析 COS 上当前发布的版本键（cacheKey，缺则回退 commitId）。
 * 模块级 memoization：单次页面生命周期只 fetch 一次 latest.json。
 */
export function resolveCosVersion(): Promise<string> {
    if (!COS_BASE) {
        return Promise.reject(new Error('NEXT_PUBLIC_COS_BASE not set'));
    }
    if (!_versionPromise) {
        // EdgeOne 控制台已为 /latest.json 配「节点缓存 TTL: 不缓存 + 浏览器缓存
        // 30 秒」规则（2026-05-14），客户端只需告诉浏览器别走自身缓存。
        _versionPromise = fetch(`${COS_BASE}/latest.json`, { cache: 'no-store' })
            .then(r => {
                if (!r.ok) throw new Error(`latest.json HTTP ${r.status}`);
                return r.json();
            })
            .then((j: LatestPointer) => {
                const key = dataVersionKey(j);
                if (!j.commitId || !key) throw new Error('latest.json missing commitId');
                setRelease(j.commitId); // 把数据版本（draft commit）附到后续错误上报里
                return key;
            })
            .catch(err => {
                // 失败时清掉 promise，让下次 fetch 重试（不长期粘在错误状态）
                _versionPromise = null;
                throw err;
            });
    }
    return _versionPromise;
}

/**
 * 当前版本对应的 data 根 URL。
 *
 * 数据布局自 2026-05-17：
 *   - 数据文件（entry/, items/, promotions, recommended, meta, pagefind-fulltext 等）
 *     在 COS 上单副本 `current/*`，每次 sync 仅 PUT 变化的文件。
 *   - 客户端用 BundleStorage 的 ?v=<版本键> 自动 cache-bust（版本键由本模块注入）。
 *   - 已废弃的 v/<commit>/ 数据前缀仍由 listPrefixEtags 列文件，但新 sync 不再写。
 *
 * 搜索分片（倒排索引）独立维护：[[getCosSearchBaseUrl]]。
 */
export async function getCosDataBaseUrl(): Promise<string> {
    // resolveCosVersion 仍要解析，让 BundleStorage 拿 commit 作 cache-bust。
    // 但 basePath 现在指向 commit-independent 的 current/。
    await resolveCosVersion();
    return `${COS_BASE}/current`;
}

/**
 * 搜索分片根 URL —— 走 v/<版本键>/search/，按版本隔离。
 *
 * 路径本身带版本，但以前的版本只是 draft commit：只有 production 变时 search
 * 会重建、却覆盖写回同一路径（immutable 缓存）→ 与 ?v= 同样的旧缓存问题。
 * 现在与 ?v= 同用 cacheKey。
 *
 * search 倒排索引文件互相引用，必须跟当前 entry snapshot 一致。如果跟 entry/
 * 一起进 current/，部分 client 会在版本切换时拉到混合 snapshot（旧 ID 找不到新
 * entry / 新 ID 取到旧 entry），出现搜索结果失效。所以 search 维持 commit 隔离。
 */
export async function getCosSearchBaseUrl(): Promise<string> {
    const key = await resolveCosVersion();
    return `${COS_BASE}/v/${key}/search`;
}

// ─── h1（哈希寻址）取数路径：读指针 → 读 root → 读条目所在分片 → 取 entry ───
//
// 与现行路径的关键区别：entry URL 本身带内容哈希（immutable，可无限期强缓存）；
// 取一条条目要先解析它落在哪个 manifest 分片（内存缓存，同一会话内同分片的
// 其余条目免费复用），比现行路径多两次往返（root、分片各一次），换来的是
// 「改一条不冲全站」。见任务书 A3-部分更新-哈希寻址、S3-h1版本根清单、
// [29 卡](../../../../overview/项目进展/古籍索引网站/进度/G-工具分发与网站/29-架构原型实测.md)。
//
// S3（h1 版本根清单，2026-09-27）：manifest 分片原本固定路径、原地覆盖，
// 一次发布不是原子切换。改法：分片也按内容哈希命名，manifest-root.json 降级
// 成一个「指向哪个 root」的短缓存指针，root 文档（`roots/<key>.json`）本身
// 不可变、列出本版全部分片的文件名。取数因此变成四级：
//   指针（manifest-root.json，短缓存）
//   → root（roots/<key>.json，内容寻址，可长缓存）
//   → 分片（manifest/<后缀>.<hash8>.json，内容寻址，可长缓存）
//   → entry（entry/<id>.<hash8>.json，内容寻址，可长缓存）
// 只有第一跳（指针）需要短缓存／不缓存去感知新发布，后三跳全部不可变。

interface H1ManifestRoot {
    version: number;
    root: string; // roots/ 下的文件名，如 "<dataCommitKey>.json"
    generatedAt: string;
    dataCommit: { commitId?: string; productionCommitId?: string; textCommitId?: string };
}

interface H1RootDoc {
    version: number;
    /** 升格对照表（PH）分片：分片后缀 → hash8。较早的 root 没有这个字段 */
    promotionShards?: Record<string, string>;
    shardKeyLength: number;
    shardSpace: number;
    shardCount: number;
    generatedAt: string;
    dataCommit: { commitId?: string; productionCommitId?: string; textCommitId?: string };
    shards: Record<string, string>; // 分片后缀 → 该分片文件的内容哈希（hash8）
}

function getH1BaseUrl(): string {
    return `${COS_BASE}/h1`;
}

let _h1ManifestRootPromise: Promise<H1ManifestRoot> | null = null;
let _h1RootDocPromise: Promise<H1RootDoc> | null = null;

/** 指针本身短缓存（60–300s），不做 sessionStorage 之类的额外缓存，靠 HTTP 缓存本身。 */
function resolveH1ManifestRoot(): Promise<H1ManifestRoot> {
    if (!_h1ManifestRootPromise) {
        _h1ManifestRootPromise = fetchRetry(`${getH1BaseUrl()}/manifest-root.json`, { cache: 'no-store' })
            .then(r => {
                if (!r.ok) throw new Error(`manifest-root.json HTTP ${r.status}`);
                return r.json() as Promise<H1ManifestRoot>;
            })
            .catch(err => {
                _h1ManifestRootPromise = null;
                throw err;
            });
    }
    return _h1ManifestRootPromise;
}

/** root 文档不可变（同一 `root` 文件名内容恒定），可以放心 force-cache。 */
function resolveH1RootDoc(): Promise<H1RootDoc> {
    if (!_h1RootDocPromise) {
        _h1RootDocPromise = resolveH1ManifestRoot()
            .then(pointer => fetchRetry(`${getH1BaseUrl()}/roots/${pointer.root}`, { cache: 'force-cache' }))
            .then(r => {
                if (!r.ok) throw new Error(`roots/<root> HTTP ${r.status}`);
                return r.json() as Promise<H1RootDoc>;
            })
            .catch(err => {
                _h1RootDocPromise = null;
                throw err;
            });
    }
    return _h1RootDocPromise;
}

/** 丢掉指针与 root 文档的内存缓存，下次会重新走一遍指针→root。见 fetchRawDetailH1 的 404 加固。 */
function invalidateH1Root(): void {
    _h1ManifestRootPromise = null;
    _h1RootDocPromise = null;
}

// 分片按 "后缀.分片哈希" 做 key，同一分片内的 id 只需拉一次；分片本身内容
// 寻址、可长缓存——不同哈希天然是不同 key，无需显式失效单个分片。
const _h1ShardCache = new Map<string, Promise<Record<string, string>>>();

function h1ShardKeyFor(id: string, shardKeyLength: number): string {
    return id.slice(-shardKeyLength);
}

/** 解析一个 id 当前的内容哈希；root 里没有它所在的分片、或分片里没有它，都视同 404。 */
async function resolveH1EntryHash(id: string): Promise<string | null> {
    const root = await resolveH1RootDoc();
    const shardKey = h1ShardKeyFor(id, root.shardKeyLength);
    const shardHash = root.shards[shardKey];
    if (!shardHash) return null;
    const cacheKey = `${shardKey}.${shardHash}`;
    let shardPromise = _h1ShardCache.get(cacheKey);
    if (!shardPromise) {
        shardPromise = fetchRetry(`${getH1BaseUrl()}/manifest/${shardKey}.${shardHash}.json`, { cache: 'force-cache' })
            .then(r => {
                if (!r.ok) throw new Error(`manifest/${shardKey}.${shardHash}.json HTTP ${r.status}`);
                return r.json() as Promise<Record<string, string>>;
            })
            .catch(err => {
                _h1ShardCache.delete(cacheKey); // 失败不留在缓存里，下次重新取
                throw err;
            });
        _h1ShardCache.set(cacheKey, shardPromise);
    }
    const shard = await shardPromise;
    return shard[id] ?? null;
}

// entry/<id>.<hash8>.json 本身按内容哈希寻址，可以放心用 force-cache（浏览器永久缓存，
// 内容变了 URL 也会变，不存在「缓存了旧内容」这回事）。
const _h1EntryCache = new Map<string, Promise<Record<string, unknown> | null>>();

// ─── 升格对照表（PH）：按需取一片，不整表下载（overview#458 批次 0.3）───
//
// 集部升格放量后 promotions.json 会涨到约 10 万条、14 MB，读者打开第一个条目前不能先下它。
// 服务端（lib/server/item-data.ts 的 resolvePromotion）早就读 root.promotionShards → h1/promotions/<后缀>.<hash8>.json；
// 浏览器这里走同一套：指针 → root → 本 id 所在的一片（内容 { 草稿id: 正式id }，内容寻址、可长缓存）。
// 与 entry 本身用哪种布局（DATA_LAYOUT）无关——旧布局下也走这里，只是 entry 仍读 current/。
// 返回 null＝这一版 h1 回答不了（指针／root／分片取不到，或 root 没有 promotionShards），调用方退回整张表。
const _h1PromotionShardCache = new Map<string, Promise<Record<string, string>>>();

async function lookupPromotionH1(id: string): Promise<{ promoted: string | null } | null> {
    try {
        const root = await resolveH1RootDoc();
        const shards = root.promotionShards;
        if (!shards || typeof shards !== 'object') return null;
        const shardKey = h1ShardKeyFor(id, root.shardKeyLength);
        const shardHash = shards[shardKey];
        if (!shardHash) return { promoted: null }; // 这个后缀下没有任何升格
        const cacheKey = `${shardKey}.${shardHash}`;
        let shardPromise = _h1PromotionShardCache.get(cacheKey);
        if (!shardPromise) {
            shardPromise = fetch(`${getH1BaseUrl()}/promotions/${cacheKey}.json`, { cache: 'force-cache' })
                .then(r => {
                    if (!r.ok) throw new Error(`promotions/${cacheKey}.json HTTP ${r.status}`);
                    return r.json() as Promise<Record<string, string>>;
                })
                .catch(err => {
                    _h1PromotionShardCache.delete(cacheKey);
                    throw err;
                });
            _h1PromotionShardCache.set(cacheKey, shardPromise);
        }
        const to = (await shardPromise)[id];
        return { promoted: typeof to === 'string' && to !== id ? to : null };
    } catch {
        return null;
    }
}

// promotions.json（draft→production 重定向表）整张仍在 current/，作为兜底（见 createCosStorage 里的
// ensurePromotions）；正常路径已改读上面的 PH 分片（lookupPromotionH1）。
/** 单次尝试：拿 hash 直接拼 URL 去取，不重试、不上报，调用方决定怎么处理结果。 */
function fetchH1EntryOnce(canonicalId: string, hash: string): Promise<Response> {
    const url = `${getH1BaseUrl()}/entry/${encodeURIComponent(canonicalId)}.${hash}.json`;
    return fetchRetry(url, { cache: 'force-cache' });
}

/**
 * entry 404 时的加固：指针/root/分片缓存都可能比 COS 落后一步，指向一个
 * 已经不存在的旧哈希——sync 端「新 entry 上线」与「指针翻转」隔着几个上传批次，
 * 加上前端自己的缓存分层，短暂的不一致是设计内允许的，不能让它直接变成读者
 * 看到的 404。策略：清掉指针＋root 缓存重新走一遍解析，hash 变了就再试一次
 * entry；两次都不行（或重新解析后 hash 仍相同）才真的判 404。
 */
async function fetchRawDetailH1(canonicalId: string): Promise<Record<string, unknown> | null> {
    let cached = _h1EntryCache.get(canonicalId);
    if (!cached) {
        cached = (async () => {
            const hash = await resolveH1EntryHash(canonicalId);
            if (!hash) {
                reportError({ kind: 'fetch', message: `entry 不存在 (404，h1 manifest 未命中)`, resource: canonicalId, status: 404 });
                return null;
            }

            let res = await fetchH1EntryOnce(canonicalId, hash);
            if (res.status === 404) {
                invalidateH1Root();
                const freshHash = await resolveH1EntryHash(canonicalId);
                if (freshHash && freshHash !== hash) {
                    res = await fetchH1EntryOnce(canonicalId, freshHash);
                }
                // freshHash 为空或跟 hash 相同：指针/root 本来就是最新的，entry 就是
                // 真 404，不必再试第三次——上面这一次 res 仍是 404，走到下面统一报错分支。
            }

            if (res.status === 404) {
                reportError({ kind: 'fetch', message: `entry 不存在 (404)`, resource: canonicalId, status: 404 });
                return null;
            }
            if (!res.ok) {
                reportError({ kind: 'fetch', message: `entry 拉取失败: HTTP ${res.status}`, resource: canonicalId, status: res.status });
                throw new Error(`entry ${canonicalId}: HTTP ${res.status}`);
            }
            return res.json();
        })();
        cached.catch(() => { _h1EntryCache.delete(canonicalId); });
        _h1EntryCache.set(canonicalId, cached);
    }
    return cached as Promise<Record<string, unknown> | null>;
}

// ─── h1（哈希寻址）取阅读文本：读 text-manifest-root → 读 owner 所在分片 → 取文件 ───
//
// A3b 第二期。与上面 entry 的哈希寻址是并列的两套 manifest 空间——entry 的 key
// 是「条目 id」，这里的 key 是「owner_id + 相对路径」二元组——各自独立缓存、
// 各自的 manifest-root，互不干扰，但取数思路一致：先查 manifest 拿到内容哈希，
// 再拼 immutable URL 去取真正的文件。
//
// 取数方法 getTextManifest／getTextIndex／getChapter 与 book-index-ui 的 BundleStorage 同名方法逐条对齐，见下方「阅读文本」一节；
// relPath 与 items/<owner_id>/ 下的现行路径逐段对应（见 bundle-hashed-text.mjs 文件头注释）。

interface H1TextManifestRoot {
    version: number;
    root: string; // text-roots/ 下的文件名
    generatedAt: string;
    dataCommit: { commitId?: string; productionCommitId?: string; textCommitId?: string };
}

interface H1TextRootDoc {
    version: number;
    shardKeyLength: number;
    shardSpace: number;
    shardCount: number;
    ownerCount: number;
    fileCount: number;
    generatedAt: string;
    dataCommit: { commitId?: string; productionCommitId?: string; textCommitId?: string };
    shards: Record<string, string>; // owner 后缀 → 该分片文件的内容哈希（hash8）
}

let _h1TextManifestRootPromise: Promise<H1TextManifestRoot> | null = null;
let _h1TextRootDocPromise: Promise<H1TextRootDoc> | null = null;

function resolveH1TextManifestRoot(): Promise<H1TextManifestRoot> {
    if (!_h1TextManifestRootPromise) {
        _h1TextManifestRootPromise = fetch(`${getH1BaseUrl()}/text-manifest-root.json`, { cache: 'no-store' })
            .then(r => {
                if (!r.ok) throw new Error(`text-manifest-root.json HTTP ${r.status}`);
                return r.json() as Promise<H1TextManifestRoot>;
            })
            .catch(err => {
                _h1TextManifestRootPromise = null;
                throw err;
            });
    }
    return _h1TextManifestRootPromise;
}

/** root 文档不可变，可以放心 force-cache。 */
function resolveH1TextRootDoc(): Promise<H1TextRootDoc> {
    if (!_h1TextRootDocPromise) {
        _h1TextRootDocPromise = resolveH1TextManifestRoot()
            .then(pointer => fetch(`${getH1BaseUrl()}/text-roots/${pointer.root}`, { cache: 'force-cache' }))
            .then(r => {
                if (!r.ok) throw new Error(`text-roots/<root> HTTP ${r.status}`);
                return r.json() as Promise<H1TextRootDoc>;
            })
            .catch(err => {
                _h1TextRootDocPromise = null;
                throw err;
            });
    }
    return _h1TextRootDocPromise;
}

function invalidateH1TextRoot(): void {
    _h1TextManifestRootPromise = null;
    _h1TextRootDocPromise = null;
}

// 分片按 "后缀.分片哈希" 做 key：owner_id → { 相对路径 → hash8 } 表；同一分片内
// 其余 owner 的其余文件免费复用，分片本身内容寻址、可长缓存。
const _h1TextShardCache = new Map<string, Promise<Record<string, Record<string, string>>>>();

function h1TextShardKeyFor(ownerId: string, shardKeyLength: number): string {
    return ownerId.slice(-shardKeyLength);
}

async function resolveH1TextShard(ownerId: string, root: H1TextRootDoc): Promise<Record<string, Record<string, string>>> {
    const shardKey = h1TextShardKeyFor(ownerId, root.shardKeyLength);
    const shardHash = root.shards[shardKey];
    if (!shardHash) return {};
    const cacheKey = `${shardKey}.${shardHash}`;
    let shardPromise = _h1TextShardCache.get(cacheKey);
    if (!shardPromise) {
        shardPromise = fetch(`${getH1BaseUrl()}/text-manifest/${shardKey}.${shardHash}.json`, { cache: 'force-cache' })
            .then(r => {
                if (!r.ok) throw new Error(`text-manifest/${shardKey}.${shardHash}.json HTTP ${r.status}`);
                return r.json() as Promise<Record<string, Record<string, string>>>;
            });
        _h1TextShardCache.set(cacheKey, shardPromise);
    }
    return shardPromise;
}

async function resolveH1TextHash(ownerId: string, relPath: string): Promise<string | null> {
    const root = await resolveH1TextRootDoc();
    const shard = await resolveH1TextShard(ownerId, root);
    return shard[ownerId]?.[relPath] ?? null;
}

/** relPath 最后一段插入哈希：与 bundle-hashed-text.mjs 的 insertHash() 是同一套算法。 */
function insertH1TextHash(relPath: string, hash: string): string {
    const slash = relPath.lastIndexOf('/');
    const dir = slash === -1 ? '' : relPath.slice(0, slash + 1);
    const base = slash === -1 ? relPath : relPath.slice(slash + 1);
    const dot = base.lastIndexOf('.');
    if (dot === -1) return `${dir}${base}.${hash}`;
    return `${dir}${base.slice(0, dot)}.${hash}${base.slice(dot)}`;
}

/**
 * 取一份哈希寻址的文本文件，原样返回字符串；查不到 manifest 条目或 HTTP
 * 非 2xx（含分片滞后于最新哈希导致的 404，清缓存重取一次分片）一律返回 null，
 * 不抛错——与 BundleStorage 的 getChapter 404→null 语义保持一致。
 */
async function fetchH1TextRaw(ownerId: string, relPath: string): Promise<string | null> {
    try {
        let hash = await resolveH1TextHash(ownerId, relPath);
        if (!hash) return null;

        let res = await fetch(`${getH1BaseUrl()}/text/${encodeURIComponent(ownerId)}/${insertH1TextHash(relPath, hash)}`, { cache: 'force-cache' });
        if (res.status === 404) {
            invalidateH1TextRoot();
            const freshHash = await resolveH1TextHash(ownerId, relPath);
            if (freshHash && freshHash !== hash) {
                hash = freshHash;
                res = await fetch(`${getH1BaseUrl()}/text/${encodeURIComponent(ownerId)}/${insertH1TextHash(relPath, hash)}`, { cache: 'force-cache' });
            }
        }
        return res.ok ? await res.text() : null;
    } catch {
        return null;
    }
}

async function fetchH1TextJson(ownerId: string, relPath: string): Promise<Record<string, unknown> | null> {
    const raw = await fetchH1TextRaw(ownerId, relPath);
    if (raw === null) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

// ─── 阅读文本（新结构，overview#307）───
//
// items/<id>/manifest.json、<key>/index.json、<key>/NNN.txt、<key>/NNN.json 在哈希寻址里的 relPath 与现行路径逐段对应
// （bundle-hashed-text.mjs 扫 manifest.json 与公开版本目录），与 book-index-ui 的 BundleStorage 同名三个方法逐条对齐：
// getTextManifest／getTextIndex／getChapter——参数校验、404 语义（返回 null）照抄。

/** 路径安全的单段：不含 `..`、路径分隔符、URL 分隔符（? # %）、空白与控制字符（与 book-index-ui 的 isSafeSegment 一致） */
function isSafeTextSegment(s: string): boolean {
    return s.length > 0 && !s.includes('..') && !/[\\/?#%\s\u0000-\u001f\u007f]/.test(s);
}

/** 版本 key：default，或 [a-z0-9-] 字母开头的非保留字 */
function isTextVersionKey(k: string): boolean {
    return k === 'default' || (/^[a-z][a-z0-9-]*$/.test(k) && !['manifest', 'fragments', 'sources', 'extra'].includes(k));
}

async function getTextManifestH1(id: string): Promise<Record<string, unknown> | null> {
    if (!isSafeTextSegment(id)) return null;
    const m = await fetchH1TextJson(id, 'manifest.json');
    return m && Array.isArray((m as { versions?: unknown }).versions) ? m : null;
}

async function getTextIndexH1(id: string, key: string): Promise<Record<string, unknown> | null> {
    if (!isSafeTextSegment(id) || !isTextVersionKey(key)) return null;
    const idx = await fetchH1TextJson(id, `${key}/index.json`);
    return idx && Array.isArray((idx as { chapters?: unknown }).chapters) ? idx : null;
}

async function getChapterH1(id: string, key: string, chapter: string, opts?: { json?: boolean }): Promise<{ md: string | null; json: Record<string, unknown> | null } | null> {
    if (!isSafeTextSegment(id) || !isTextVersionKey(key) || !isSafeTextSegment(chapter)) return null;
    const [md, json] = await Promise.all([
        fetchH1TextRaw(id, `${key}/${chapter}.txt`),
        opts?.json ? fetchH1TextJson(id, `${key}/${chapter}.json`) : Promise.resolve(null),
    ]);
    return md !== null || json ? { md, json } : null;
}

/** 版本目录下的文件名：只认一段文件名，不让条目写出路径把请求带到别处（对读 char／cord／punct／entity 等） */
function isTextFileName(f: string): boolean {
    return /^[\w.-]+$/.test(f) && !f.includes('..');
}

/** 版本目录下的资源相对路径：目前只有 `fig/<册>/<图 id>.<png|webp|svg>`（图片格、插图块的图，char v0.3）；一段一段只认安全字符，不许 `..` */
export function isTextAssetPath(rel: string): boolean {
    return /^fig\/[\w-]+\/[\w-]+\.(?:png|webp|svg)$/.test(rel);
}

/** 哈希寻址布局下版本目录里一份资源（图片）的地址：查 text-manifest 里这份文件的哈希，拼出内容寻址的 URL；查不到返回 null */
async function getTextAssetUrlH1(id: string, key: string, rel: string): Promise<string | null> {
    if (!isSafeTextSegment(id) || !isTextVersionKey(key) || !isTextAssetPath(rel)) return null;
    const relPath = `${key}/${rel}`;
    const hash = await resolveH1TextHash(id, relPath);
    return hash ? `${getH1BaseUrl()}/text/${encodeURIComponent(id)}/${insertH1TextHash(relPath, hash)}` : null;
}

/** 取版本目录下任意一份文本 JSON（对读的 char／cord／punct／entity）；参数不合规、查不到、不是 JSON 都返回 null */
async function getTextFileH1(id: string, key: string, file: string): Promise<Record<string, unknown> | null> {
    if (!isSafeTextSegment(id) || !isTextVersionKey(key) || !isTextFileName(file)) return null;
    return fetchH1TextJson(id, `${key}/${file}`);
}

/**
 * 创建一个延迟解析版本号的 IndexStorage —— 同步返回，方法调用时才 await。
 *
 * 实现：先用 dummy basePath 占位创建 BundleStorage，第一次方法被调用时
 * 重新 fetch latest.json 拿真实版本，构造正式 BundleStorage 替换之。
 *
 * Phase 3：getEntry 改为单文件直拉 entry/{id}.json，跳过 BundleStorage 的
 * chunks 逻辑。其他方法（getCounts 等）仍委托给 BundleStorage。
 */
export function createCosStorage(): IndexStorage {
    /*
     * inner 自己调 this.getItem／this.getEntry 的路径（getCollectionCatalogs 取丛编详情等）也改走外层的
     * entry/ 取数与缓存：否则同一条丛编详情外层取一次、inner 又按自己的 URL 取一次（overview#371 之后
     * e2e「丛编页条目请求 < 20」因此顶到 20）。外层代理接走的 getItem／getEntry 本来就不进 inner。
     */
    class CosBundleStorage extends BundleStorage {
        async getItem(id: string): Promise<Record<string, unknown> | null> {
            return getItemFromCos(id);
        }
        async getEntry(id: string): Promise<IndexEntry | null> {
            return getEntryFromCos(id);
        }
        /**
         * 谱系图 lineage_graph.json 只有少数作品有；book-index-ui 的详情页对每个作品都会取一次，
         * 没有谱系的书每次都是 404（12-12 数据区 404 前几名：current/items/<id>/lineage_graph.json）。
         * 先看详情（与详情页共用同一份缓存，不多发请求）：打包给有谱系图文件的作品写了 has_lineage_graph:true，取；
         * 没写但详情带 version_graph（旧数据包或文件缺失时的兜底）也取；两者都没有就不取；详情取不到时照旧取。
         */
        async getLineageGraph(id: string) {
            const detail = await getItemFromCos(id).catch(() => null);
            if (detail && detail.has_lineage_graph !== true && !detail.version_graph) return null;
            return super.getLineageGraph(id);
        }
        // 阅读文本三个方法：inner 对所有文件只认一个全局版本号，这里改成每本书用自己的 bookVer（语义照抄 BundleStorage，404／出错返回 null）
        async getTextManifest(id: string) {
            if (!isSafeTextSegment(id)) return null;
            const m = await getTextJsonLegacy(`items/${id}/manifest.json`);
            return m && Array.isArray((m as { versions?: unknown }).versions) ? (m as never) : null;
        }
        async getTextIndex(id: string, key: string) {
            if (!isSafeTextSegment(id) || !isTextVersionKey(key)) return null;
            const idx = await getTextJsonLegacy(`items/${id}/${key}/index.json`);
            return idx && Array.isArray((idx as { chapters?: unknown }).chapters) ? (idx as never) : null;
        }
        async getChapter(id: string, key: string, chapter: string, opts?: { json?: boolean }) {
            if (!isSafeTextSegment(id) || !isTextVersionKey(key) || !isSafeTextSegment(chapter)) return null;
            const rel = `items/${id}/${key}/${chapter}`;
            const [md, json] = await Promise.all([
                getTextRawLegacy(`${rel}.txt`),
                opts?.json ? getTextJsonLegacy(`${rel}.json`) : Promise.resolve(null),
            ]);
            return md !== null || json ? ({ md, json } as never) : null;
        }
    }

    let resolved: { inner: BundleStorage; baseUrl: string } | null = null;
    let resolving: Promise<{ inner: BundleStorage; baseUrl: string }> | null = null;

    function ensureInner(): Promise<{ inner: BundleStorage; baseUrl: string }> {
        if (resolved) return Promise.resolve(resolved);
        if (!resolving) {
            // 版本号必须从 resolveCosVersion()（读不缓存的 latest.json）拿，注入给
            // BundleStorage —— 不能让它自己 fetch basePath/version.json：那是
            // current/version.json，被 CDN 打了 immutable 长缓存，实测滞后 9+ 天。
            // detailLayout 'entry'：数据只出 entry/{id}.json，不再有 chunks/；inner 内部取详情（丛编目录等）
            // 直接走单文件，不先请求一次必然 404 的 chunks/_manifest.json（overview#371）
            resolving = Promise.all([getCosDataBaseUrl(), resolveCosVersion()]).then(
                ([baseUrl, commit]) => {
                    resolved = { inner: new CosBundleStorage({ basePath: baseUrl, version: commit, detailLayout: 'entry' }), baseUrl };
                    return resolved;
                }
            );
        }
        return resolving;
    }

    // 现行（非 hashed）布局下版本目录里文件的地址：与 inner.getChapter 同一个地址、同一个版本号
    async function textFileUrlLegacy(id: string, key: string, file: string): Promise<string | null> {
        if (!isSafeTextSegment(id) || !isTextVersionKey(key) || !(isTextFileName(file) || isTextAssetPath(file))) return null;
        // 有服务端给的版本键就不等 latest.json；地址与 getCosDataBaseUrl()（current/）一致
        // 版本号：这本书自己的 bookVer（种子或清单分片），没有就回退全局键（有服务端给的就不等 latest.json）；地址与 current/ 根一致
        return `${COS_BASE}/current/items/${id}/${key}/${file}?v=${await versionKeyForPath(`items/${id}/${key}/${file}`)}`;
    }

    // 现行（非 hashed）布局下取版本目录里的文本 JSON
    async function getTextFileLegacy(id: string, key: string, file: string): Promise<Record<string, unknown> | null> {
        try {
            const url = await textFileUrlLegacy(id, key, file);
            if (!url) return null;
            const res = await fetch(url, { cache: 'no-cache' });
            return res.ok ? await res.json() : null;
        } catch {
            return null;
        }
    }

    // 现行布局下取 current/ 里一份阅读文本（地址带这本书的 bookVer）；不存在／出错返回 null
    async function getTextRawLegacy(relPath: string): Promise<string | null> {
        try {
            const res = await fetch(`${COS_BASE}/current/${relPath}?v=${await versionKeyForPath(relPath)}`, { cache: 'no-cache' });
            return res.ok ? await res.text() : null;
        } catch {
            return null;
        }
    }
    async function getTextJsonLegacy(relPath: string): Promise<Record<string, unknown> | null> {
        const raw = await getTextRawLegacy(relPath);
        if (raw === null) return null;
        try { return JSON.parse(raw); } catch { return null; }
    }

    // entry/{id}.json 内存缓存：同 ID 反复 getEntry 不重复 fetch
    const entryCache = new Map<string, Promise<unknown>>();

    // current/ 是 commit-independent 单副本，必须靠 ?v=<版本键> 让 CDN 把不同版本
    // 分离缓存；否则浏览器/CDN 会把上次的内容当成"还新"。
    async function withCacheBust(path: string): Promise<string> {
        const { baseUrl } = await ensureInner();
        const commit = await resolveCosVersion();
        return `${baseUrl}/${path}?v=${commit}`;
    }

    // 枢纽名称表 _hubs.json（schema-v2 的 build 产物，数据根下、与 entry/ 同级；overview#458）：
    // 条目里被引用太多次的丛编／志书／人物，卡片只写 {id, h:1}，名称到这里查。
    // 旧 schema 的包里没有这个文件：404／网络错／JSON 坏一律返回 null，读者端把枢纽引用显示成 ID，不抛错。
    // 模块生命周期内只取一次（成功或失败都缓存，免得没有该文件的旧包每个枢纽引用都 404 一次）。
    let hubsPromise: Promise<Record<string, { t?: string; title?: string; dyn?: string }> | null> | null = null;
    function getHubsFromCos(): Promise<Record<string, { t?: string; title?: string; dyn?: string }> | null> {
        if (!hubsPromise) {
            hubsPromise = (async () => {
                try {
                    const res = await fetch(await withCacheBust('_hubs.json'), { cache: 'no-cache' });
                    if (!res.ok) return null;
                    const data = await res.json();
                    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
                } catch {
                    return null;
                }
            })();
        }
        return hubsPromise;
    }

    // promotions.json 一次性加载、模块生命周期共享。Map 为空 → 没有任何已升级。
    let promotionsPromise: Promise<Map<string, string>> | null = null;
    function ensurePromotions(): Promise<Map<string, string>> {
        if (promotionsPromise) return promotionsPromise;
        promotionsPromise = (async () => {
            // 取不到就退回空 Map —— 但**必须上报**。空 Map 与「一条升格都没有」
            // 长得一模一样，而它的后果是所有 draft→production 重定向静默失效，
            // 每个旧链接都变成「找不到」。2026-09-14 从错误日志里查到过一条实证：
            // 1evr5e3mct1mt 明明在 promotions.json 里，却报了 entry 404，
            // 只可能是那一次这张表没加载上。（这个文件有 18.9 MB，不是小概率事件。）
            try {
                const url = await withCacheBust('promotions.json');
                const res = await fetch(url, { cache: 'force-cache' });
                if (!res.ok) {
                    reportError({
                        kind: 'fetch',
                        message: `promotions 拉取失败: HTTP ${res.status}（草稿 ID 重定向已失效）`,
                        resource: 'promotions.json',
                        status: res.status,
                    });
                    return new Map();
                }
                return buildPromotionMap(await res.json());
            } catch (err) {
                reportError({
                    kind: 'fetch',
                    message: `promotions 加载异常: ${String((err as Error)?.message ?? err)}（草稿 ID 重定向已失效）`,
                    resource: 'promotions.json',
                });
                return new Map();
            }
        })();
        return promotionsPromise;
    }

    /** 专名出处反查（schema mentions/v2）：不带 item 取主文件 `mentions/<id>.json`（书／章目录＋例子）；
     *  带 item 取热门实体拆出去的该书章目录 `mentions/<id>/<item>.json`。404／网络错一律回 null（没有出处）。 */
    async function getMentionsFromCos(id: string, item?: string): Promise<Record<string, unknown> | null> {
        const safe = /^[\w-]+$/;
        if (!safe.test(id) || (item !== undefined && !safe.test(item))) return null;
        try {
            const rel = item === undefined ? `mentions/${id}.json` : `mentions/${id}/${item}.json`;
            const res = await fetch(await withCacheBust(rel), { cache: 'no-cache' });
            return res.ok ? await res.json() : null;
        } catch {
            return null;
        }
    }

    /** 千本级作品的版本分组分页（book-index build_derived 契约 5）：数据包 `book-groups/<workId>/<g>/<n>.json`，
     *  Book 卡数组。404／网络错／不是数组一律回 null（该组只显示组头）。 */
    async function getBookGroupPageFromCos(workId: string, g: string, n: number): Promise<unknown[] | null> {
        const safe = /^[\w-]+$/;
        if (!safe.test(workId) || !safe.test(g) || !Number.isInteger(n) || n < 1) return null;
        try {
            const res = await fetch(await withCacheBust(`book-groups/${workId}/${g}/${n}.json`), { cache: 'force-cache' });
            if (!res.ok) return null;
            const data = await res.json();
            return Array.isArray(data) ? data : null;
        } catch {
            return null;
        }
    }

    // 取原始 detail JSON（getItem 返回原貌，getEntry 在此基础上转 IndexEntry shape）
    async function fetchRawDetail(canonicalId: string): Promise<Record<string, unknown> | null> {
        // 开关打开时整条走 h1 路径；默认（未设置或非 'hashed'）以下现行逻辑原样不动。
        if (DATA_LAYOUT === 'hashed') return fetchRawDetailH1(canonicalId);

        let cached = entryCache.get(canonicalId);
        if (!cached) {
            cached = (async () => {
                const url = await withCacheBust(`entry/${encodeURIComponent(canonicalId)}.json`);
                const res = await fetchRetry(url, { cache: 'force-cache' });
                if (res.status === 404) {
                    // 多为坏链 / 引用了不存在的 ID；查看页可按 status=404 过滤掉看真错误
                    reportError({ kind: 'fetch', message: `entry 不存在 (404)`, resource: canonicalId, status: 404 });
                    return null;
                }
                if (!res.ok) {
                    reportError({ kind: 'fetch', message: `entry 拉取失败: HTTP ${res.status}`, resource: canonicalId, status: res.status });
                    throw new Error(`entry ${canonicalId}: HTTP ${res.status}`);
                }
                return res.json();
            })();
            cached.catch(() => { entryCache.delete(canonicalId); });
            entryCache.set(canonicalId, cached);
        }
        return cached as Promise<Record<string, unknown> | null>;
    }

    // current/promotions/<草稿id末2位>.json：数据包里按后缀拆开的升格表（每片形状同整档，几 KB）。
    // h1 答不了时先取这一片；片取不到（旧数据包没有该目录、后缀下没有升格、网络）才退回整张表。
    const promotionShardCache = new Map<string, Promise<Map<string, string> | null>>();
    function lookupPromotionShard(id: string): Promise<Map<string, string> | null> {
        const key = id.slice(-PROMOTION_SHARD_KEY_LENGTH);
        let shard = promotionShardCache.get(key);
        if (!shard) {
            shard = (async () => {
                try {
                    const res = await fetch(await withCacheBust(`promotions/${key}.json`), { cache: 'force-cache' });
                    if (!res.ok) return null;
                    // 打包只会产出非空的合法片：版本不对、形状坏了、空表一律当「这片不可用」，退回整档，
                    // 不能把它当成「没有升格」（buildPromotionMap 对坏输入返回空表，会让重定向静默失效）
                    const map = buildPromotionMap(await res.json());
                    return map.size > 0 ? map : null;
                } catch {
                    return null;
                }
            })();
            promotionShardCache.set(key, shard);
        }
        return shard;
    }

    /** 草稿 id → 正式 id。先查 h1 的 PH 分片；h1 答不了查 current/ 的分片；都答不了才退回整张 promotions.json。 */
    async function resolveCanonicalId(id: string): Promise<string> {
        const hit = await lookupPromotionH1(id);
        if (hit) return hit.promoted ?? id;
        if (id.length >= PROMOTION_SHARD_KEY_LENGTH) {
            const shard = await lookupPromotionShard(id);
            if (shard) return shard.get(id) ?? id;
        }
        return (await ensurePromotions()).get(id) ?? id;
    }

    /** 走 promotions 重定向 + 拉原始 detail；getItem 直接返回，getEntry 转 IndexEntry */
    async function resolveDetail(id: string): Promise<{
        canonicalId: string;
        redirectedFrom: string | undefined;
        detail: Record<string, unknown> | null;
    }> {
        const canonicalId = await resolveCanonicalId(id);
        const redirectedFrom = canonicalId !== id ? id : undefined;
        const detail = await fetchRawDetail(canonicalId);
        return { canonicalId, redirectedFrom, detail };
    }

    // getItem：返回原始 detail（含全部字段，BookDetailLayout 用）
    async function getItemFromCos(id: string): Promise<Record<string, unknown> | null> {
        const { canonicalId, redirectedFrom, detail } = await resolveDetail(id);
        if (!detail) return null;
        // Entity 同步 primary_name → title
        if (detail.type === 'entity' && !detail.title && detail.primary_name) {
            detail.title = detail.primary_name;
        }
        if (redirectedFrom) detail.redirected_from = redirectedFrom;
        return detail;
    }

    // getEntry：原始 detail → IndexEntry shape（用于卡片 / 列表 / 搜索结果）
    // 跟 BundleStorage.getEntry 的字段映射保持一致
    async function getEntryFromCos(id: string): Promise<IndexEntry | null> {
        const { canonicalId, redirectedFrom, detail } = await resolveDetail(id);
        if (!detail) return null;
        const type = extractType(canonicalId);
        const d = detail as Record<string, unknown>;
        const displayTitle = type === 'entity'
            ? ((d.primary_name as string) || (d.title as string) || (d.name as string) || canonicalId)
            : ((d.title as string) || (d.name as string) || canonicalId);
        // additional_titles / attached_texts：原始 detail 里可能是 string[] 或
        // { book_title }[]，统一打平成 string[]
        const flatten = (arr: unknown): string[] | undefined => {
            if (!Array.isArray(arr)) return undefined;
            return arr.map(t => typeof t === 'string' ? t : ((t as { book_title?: string })?.book_title))
                      .filter(Boolean) as string[];
        };
        return {
            id: canonicalId,
            title: displayTitle,
            type,
            // _path / _isDraft 由 bundle-data.mjs 在 entry/{id}.json 里注入。
            // 老 bundle 没这两字段时回退：path 留空（右上角链接会少一段目录），
            // isDraft 默认 true（保持改造前行为）。
            path: (d._path as string) || '',
            isDraft: typeof d._isDraft === 'boolean' ? (d._isDraft as boolean) : true,
            author: d.author as string,
            dynasty: d.dynasty as string,
            role: d.role as string,
            additional_titles: flatten(d.additional_titles),
            attached_texts: flatten(d.attached_texts),
            edition: d.edition as string,
            juan_count: d.juan_count as number,
            // 「有文本」只认 book-text 里的可读文本：打包写了 text 对象，或（旧数据包）text_count>0；不再认源标志 has_text（外部资源）
            has_text: !!d.text || ((d.text_count as number | undefined) ?? 0) > 0,
            has_image: d.has_image as boolean,
            has_collated: d.has_collated as boolean,
            subtype: d.subtype as string,
            primary_name: d.primary_name as string,
            birth_year: d.birth_year as number,
            death_year: d.death_year as number,
            cbdb_id: d.cbdb_id as number,
            ...(redirectedFrom ? { redirected_from: redirectedFrom } : {}),
        };
    }

    // Proxy: 任何属性访问 → 返回异步包装函数，调用时先 await ensureInner
    return new Proxy({} as IndexStorage, {
        get(_, prop) {
            // getEntry / getItem：单文件 entry/{id}.json 路径，绕开 BundleStorage 的 chunks 逻辑
            if (prop === 'getEntry') return (id: string) => getEntryFromCos(id);
            if (prop === 'getItem') return (id: string) => getItemFromCos(id);
            // 专名出处反查（A12，产物 mentions/<id>.json，热门实体各书章目录 mentions/<id>/<item>.json）
            if (prop === 'getMentions') return (id: string, item?: string) => getMentionsFromCos(id, item);
            // 千本级作品的版本分组分页（book-index-ui 0.66.8 起的可选方法；_books 为空时展开组才调）
            if (prop === 'getBookGroupPage') return (workId: string, g: string, n: number) => getBookGroupPageFromCos(workId, g, n);
            // 枢纽名称表（book-index-ui 新增的可选方法 getHubs；旧版 UI 不调用，无影响）
            if (prop === 'getHubs') return () => getHubsFromCos();
            // 对读数据文件（char／cord／punct／entity）：BundleStorage 没有这个方法，两种布局都在外层接走
            if (prop === 'getTextFile') return (id: string, key: string, file: string) => (DATA_LAYOUT === 'hashed' ? getTextFileH1(id, key, file) : getTextFileLegacy(id, key, file));
            // 版本目录下文件的地址（站内换章时注入对读章子集字体用，GUJI-701）；h1 哈希寻址布局不给（返回 null，照旧走分片）
            if (prop === 'getTextFileUrl') return (id: string, key: string, file: string) => (DATA_LAYOUT === 'hashed' ? Promise.resolve(null) : textFileUrlLegacy(id, key, file).catch(() => null));
            // 版本目录下资源（图片格、插图块的图，`fig/…`）的地址：两种布局都给（hashed 查哈希，legacy 同文本文件地址）
            if (prop === 'getTextAssetUrl') return (id: string, key: string, rel: string) => (DATA_LAYOUT === 'hashed' ? getTextAssetUrlH1(id, key, rel).catch(() => null) : textFileUrlLegacy(id, key, rel).catch(() => null));
            // 阅读文本：开关打开时整条走 h1 路径（见上方 H1 系列函数）；
            // 默认（未设置或非 'hashed'）不特殊处理这些方法名，走下面的
            // 通用分支委托给 inner（book-index-ui 的 BundleStorage），
            // 与开这个开关之前的行为完全一致——bim/ui 本道不改。
            if (DATA_LAYOUT === 'hashed') {
                if (prop === 'getTextManifest') return (id: string) => getTextManifestH1(id);
                if (prop === 'getTextIndex') return (id: string, key: string) => getTextIndexH1(id, key);
                if (prop === 'getChapter') return (id: string, key: string, chapter: string, opts?: { json?: boolean }) => getChapterH1(id, key, chapter, opts);
            }
            return (...args: unknown[]) =>
                ensureInner().then(({ inner }) => {
                    const fn = (inner as unknown as Record<string | symbol, unknown>)[prop];
                    if (typeof fn !== 'function') {
                        throw new Error(`CosStorage: method '${String(prop)}' not on BundleStorage`);
                    }
                    return (fn as (...a: unknown[]) => unknown).apply(inner, args);
                });
        },
    });
}
