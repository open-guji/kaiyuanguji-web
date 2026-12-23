/**
 * items-fast-plan.mjs — 增量快路径同步（sync-items-fast-to-cos.mjs）的纯逻辑：对账、vers 分片合并、新 cacheKey。
 * 不联网、不读写文件，node --test 直接测。
 */
import { createHash } from 'node:crypto';
import { BOOK_VERSION_SCHEMA, bookVersionShardKey } from './book-versions.mjs';

const MD5_RE = /^[0-9a-f]{32}$/;

/**
 * 一本书的对账：本地文件 vs COS 上 current/items/<id>/ 的现状。
 * local：Map<相对书目录的路径, { md5, size }>；remote：Map<相对书目录的路径, etag 或 'mp:<字节数>'>（listPrefixEtags 的口径）。
 * 返回 { upload: [相对路径], remove: [相对路径] }。
 *   · 远端 etag 是 md5（单块上传）：md5 相同跳过，不同上传；
 *   · 远端是 'mp:'（分块上传，ETag 不是内容摘要）：无法确认内容，一律重传（只有 >1MB 的少数文件，宁可多传）；
 *   · 远端有、本地没有：删。
 */
export function planBookSync(local, remote) {
    const upload = [];
    const remove = [];
    for (const [rel, { md5 }] of local) {
        const r = remote.get(rel);
        if (r === undefined || !MD5_RE.test(r) || r !== md5) upload.push(rel);
    }
    for (const rel of remote.keys()) if (!local.has(rel)) remove.push(rel);
    return { upload: upload.sort(), remove: remove.sort() };
}

/**
 * 把「书→新版本（null＝这本书不再有 items）」并进一个 vers 分片。existingText 是 COS 上现有分片的文本（没有传 null）。
 * 输出与 book-versions.mjs 的 buildBookVersionShards 逐字节同格式（键与书排序、尾换行）；分片变空返回 null（调用方删该片）。
 */
export function mergeVersShard(existingText, changes) {
    let books = {};
    if (existingText) {
        const d = JSON.parse(existingText);
        if (d?.version !== BOOK_VERSION_SCHEMA || typeof d.books !== 'object' || !d.books) throw new Error('vers 分片格式不认识');
        books = { ...d.books };
    }
    for (const [id, v] of changes) {
        if (v === null) delete books[id];
        else books[id] = { v };
    }
    const sorted = {};
    for (const id of Object.keys(books).sort()) sorted[id] = books[id];
    if (!Object.keys(sorted).length) return null;
    return JSON.stringify({ version: BOOK_VERSION_SCHEMA, books: sorted }) + '\n';
}

/** 按分片键把 changes 分组：Map<分片键, Map<id, v|null>>；键不合法的书（id 太短）单独返回 */
export function groupByShard(changes) {
    const groups = new Map();
    const unshardable = [];
    for (const [id, v] of changes) {
        const key = bookVersionShardKey(id);
        if (!key) { unshardable.push(id); continue; }
        if (!groups.has(key)) groups.set(key, new Map());
        groups.get(key).set(id, v);
    }
    return { groups, unshardable };
}

/**
 * 快路径的新 cacheKey：由旧键、新 book-text commit 与这批书的新版本确定性合成（同输入同输出，与顺序无关）。
 * 必须换键：current/ 下非书内文件与 vers 分片都按 ?v=<全局键> 缓存，键不换 CDN 会一直吐旧 vers，读者看不到新章节。
 */
export function fastCacheKey(oldKey, textCommit, changes) {
    const parts = [...changes].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, v]) => `${id}:${v ?? '-'}`);
    return createHash('sha256').update(`${oldKey}\0fast\0${textCommit}\0${parts.join('\n')}`).digest('hex').slice(0, 16);
}

/** 新 latest.json：只推进 textCommitId、cacheKey 与时间；其余字段（commitId、productionCommitId 等）不动。contentDigest 已不对应当前产物，去掉。 */
export function fastLatest(old, { cacheKey, textCommit, now = new Date(), heldVolumes }) {
    const out = { ...old, textCommitId: textCommit, cacheKey, bundleDate: now.toISOString(), fastFrom: old.cacheKey };
    delete out.contentDigest;
    // 按册暂缓表（ops/apply-hold.mjs）：这趟实际钉住旧版的册；不给＝沿用线上原来的
    if (Array.isArray(heldVolumes)) out.heldVolumes = heldVolumes;
    return out;
}
