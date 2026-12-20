/**
 * zi-publish.mjs — 把 hanzi 库导出的字典分片（`python -m guji_hanzi site <目录>` 的产物，已解包到 SRC）传到 COS [前缀/]zi/。
 * 设计见 open-guji/hanzi `doc/字典网站-数据存放-2026-12-11.md`：
 *   - 除 pointer.json 外文件名都带内容指纹：COS 上已有的跳过不传，新传的给 1 年 immutable；
 *   - 先传分片与索引，**最后**写 pointer.json（60 秒缓存），读者不会读到半截的版本；回滚＝把旧版的 pointer.json 再发一次。
 * 环境：COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET、COS_REGION（默认 ap-shanghai）、COS_PATH_PREFIX（staging 演练）、
 *       DRY_RUN=1 只核对不传、SRC（解包目录）、PURGE_URLS_OUT（写 pointer.json 的数据域名地址，给 purge-urls.py）。不打印任何密钥。
 */
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { DATA_ORIGIN } from '../../config/hosts.mjs';

const FORMAT = 1; // 同 src/lib/zi/data.ts 的 ZI_FORMAT
const IMMUTABLE = 'public, max-age=31536000, immutable';
const POINTER_CACHE = 'public, max-age=60';
const TYPE = 'application/json; charset=utf-8';
/** 刻例图 e/<sha256>.<扩展名>：文件名就是内容 sha256 */
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
/** basic 字体 f/open-hanzi-basic.<sha12>.woff2：文件名带内容 sha256 前 12 位 */
const FONT_RE = /^f\/[a-z0-9-]+\.([0-9a-f]{12})\.woff2$/;
/** 字形包 g/<碼位高位十六進制>.<sha12>.bin：deflate-raw 壓縮；文件名的 sha12 是解壓後內容 sha256 的前 12 位（跟庫版本無關，字形不變就不重傳）。索引 g/index.<sha12>.json 是普通 JSON */
const GLYPH_RE = /^g\/[0-9a-f]+\.([0-9a-f]{12})\.bin$/;
const typeOf = (rel) => (rel.endsWith('.json') ? TYPE : rel.endsWith('.woff2') ? 'font/woff2' : rel.endsWith('.bin') ? 'application/octet-stream' : IMAGE_TYPES[rel.split('.').pop()]);

function walk(dir) {
    return readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
    });
}

/**
 * 核对导出目录：pointer → index → 每个分片都在、都是合法 JSON；刻例图名＝内容 sha256；字形包名＝解压后内容的 sha 前 12 位。
 * 返回要传的相对路径（pointer.json 不在内）。目录里没有 pointer.json 只许是「字形包」（只有 g/ 下的文件）：这时只传文件、不动指针。
 * 字形包与库版本分开发：索引的 glyph 字段指向 g/index.*.json，不要求它在同一个包里（先发字形包再发库）。
 */
export function checkExport(root) {
    const all = walk(root).map((p) => relative(root, p).split(sep).join('/')).sort();
    const rels = all.filter((r) => r.endsWith('.json'));
    const images = all.filter((r) => r.startsWith('e/'));
    for (const r of images) {
        const m = r.match(/^e\/([0-9a-f]{64})\.([a-z]+)$/);
        if (!m || !IMAGE_TYPES[m[2]]) throw new Error(`${r} 不是 e/<sha256>.<png|jpg|webp>`);
        if (createHash('sha256').update(readFileSync(join(root, r))).digest('hex') !== m[1]) throw new Error(`${r} 内容与文件名的 sha256 不符`);
    }
    const fonts = all.filter((r) => r.startsWith('f/'));
    for (const r of fonts) {
        const m = r.match(FONT_RE);
        if (!m) throw new Error(`${r} 不是 f/<名>.<sha12>.woff2`);
        if (createHash('sha256').update(readFileSync(join(root, r))).digest('hex').slice(0, 12) !== m[1]) throw new Error(`${r} 内容与文件名的 sha 不符`);
    }
    const glyphs = all.filter((r) => r.startsWith('g/') && r.endsWith('.bin'));
    for (const r of glyphs) {
        const m = r.match(GLYPH_RE);
        if (!m) throw new Error(`${r} 不是 g/<码位高位>.<sha12>.bin`);
        if (createHash('sha256').update(inflateRawSync(readFileSync(join(root, r)))).digest('hex').slice(0, 12) !== m[1]) throw new Error(`${r} 解压后内容与文件名的 sha 不符`);
    }
    const other = all.filter((r) => !r.endsWith('.json') && !r.startsWith('e/') && !r.startsWith('f/') && !r.startsWith('g/'));
    if (other.length) throw new Error(`包里有认不得的文件，如 ${other[0]}`);
    for (const r of rels) {
        if (r !== 'pointer.json' && !/\.[0-9a-f]{12}\.json$/.test(r)) throw new Error(`${r} 文件名不带内容指纹`);
        JSON.parse(readFileSync(join(root, r), 'utf8'));
    }
    const upload = [...rels.filter((r) => r !== 'pointer.json'), ...images, ...fonts, ...glyphs];
    if (!rels.includes('pointer.json')) {
        if (all.some((r) => !r.startsWith('g/'))) throw new Error('缺 pointer.json');
        if (!upload.length) throw new Error('包是空的');
        const gi = rels.filter((r) => r.startsWith('g/index.'));
        for (const r of gi) {
            const g = JSON.parse(readFileSync(join(root, r), 'utf8'));
            const lost = Object.values(g.files).filter((f) => !all.includes(f));
            if (lost.length) throw new Error(`字形索引 ${r} 里有 ${lost.length} 个分片不在包里，如 ${lost[0]}`);
        }
        return { ptr: null, index: null, files: upload };
    }
    const ptr = JSON.parse(readFileSync(join(root, 'pointer.json'), 'utf8'));
    if (ptr.format !== FORMAT) throw new Error(`分片格式 ${ptr.format}，网站认 ${FORMAT}`);
    if (!rels.includes(ptr.index)) throw new Error(`pointer.json 指向的 ${ptr.index} 不在包里`);
    const index = JSON.parse(readFileSync(join(root, ptr.index), 'utf8'));
    if (index.version !== ptr.version) throw new Error('pointer.json 与索引的版本号对不上');
    const missing = [...Object.values(index.files), ...Object.values(index.exemplars ?? {}), ...(index.font ? [index.font] : [])].filter((f) => !all.includes(f));
    if (missing.length) throw new Error(`索引里有 ${missing.length} 个分片不在包里，如 ${missing[0]}`);
    return { ptr, index, files: upload };
}

async function main() {
    const root = resolve(process.env.SRC || '');
    const prefix = (process.env.COS_PATH_PREFIX || '').replace(/^\/+|\/+$/g, '');
    const dry = process.env.DRY_RUN === '1';
    const keyOf = (rel) => `${prefix ? `${prefix}/` : ''}zi/${rel}`;
    const { ptr, files } = checkExport(root);
    console.log(ptr ? `字典分片 ${ptr.version}（发布号 ${ptr.release || '—'}）：${files.length} 个文件 + pointer.json → ${keyOf('')}` : `字形包：${files.length} 个文件（不动 pointer.json）→ ${keyOf('')}`);
    if (dry) { console.log('· [dry] 核对通过，不传'); return; }

    const bucket = process.env.COS_BUCKET, region = process.env.COS_REGION || 'ap-shanghai';
    if (!process.env.COS_SECRET_ID || !process.env.COS_SECRET_KEY || !bucket) { console.error('❌ 缺 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET'); process.exit(1); }
    const { requireCosSdk } = await import('./lib/h1-sync-core.mjs');
    const COS = requireCosSdk();
    const cos = new COS({ SecretId: process.env.COS_SECRET_ID, SecretKey: process.env.COS_SECRET_KEY, Timeout: 180 * 1000 });
    const head = (Key) => new Promise((ok) => cos.headObject({ Bucket: bucket, Region: region, Key }, (e) => ok(!e)));
    // 大于 1 MB 的（如 z/all）分块传：整块单次上传在跨洋链路上会超时，重试时签名失效，报「签名无效」
    const put = (Key, Body, CacheControl, ContentType = TYPE) => new Promise((ok, ko) => {
        const done = (e) => (e ? ko(e) : ok());
        if (Body.length > 1048576) {
            const tmp = join(mkdtempSync(join(tmpdir(), 'zi-')), 'big');       // sliceUploadFile 只收文件路径
            writeFileSync(tmp, Body);
            cos.sliceUploadFile({ Bucket: bucket, Region: region, Key, FilePath: tmp, SliceSize: 1048576, ContentType, CacheControl }, done);
        }
        else cos.putObject({ Bucket: bucket, Region: region, Key, Body, ContentType, CacheControl }, done);
    });

    let sent = 0, kept = 0, bytes = 0;
    const queue = [...files];
    await Promise.all(Array.from({ length: Number(process.env.UPLOAD_PARALLEL) || 8 }, async () => {
        for (let rel; (rel = queue.shift()) !== undefined;) {
            const key = keyOf(rel);
            if (await head(key)) { kept += 1; continue; }
            const body = readFileSync(join(root, rel));
            try { await put(key, body, IMMUTABLE, typeOf(rel)); } catch (e) { throw new Error(`${key}（${body.length} 字节）：${e.message || e.code}`); }
            sent += 1; bytes += body.length;
        }
    }));
    console.log(`✓ 分片：新传 ${sent} 个（${(bytes / 1e6).toFixed(1)} MB），已有 ${kept} 个`);

    if (!ptr) return; // 字形包：只传文件，指针不动
    // 最后改指针
    await put(keyOf('pointer.json'), readFileSync(join(root, 'pointer.json')), POINTER_CACHE);
    const ptrUrl = `${DATA_ORIGIN}/${keyOf('pointer.json')}`;
    console.log(`✓ 指针 ${ptrUrl} → ${ptr.index}`);
    if (process.env.PURGE_URLS_OUT) writeFileSync(process.env.PURGE_URLS_OUT, `${ptrUrl}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
