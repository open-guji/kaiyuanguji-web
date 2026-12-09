/**
 * proof-static-upload.mjs — 把仓里 ops/proof-static/** 的静态文件原样传到 COS [前缀/]proof/<相对路径>，传完读回数据域名比对。
 * 用途：参校复核集 ref_review/<册>.json、形近字簇页 family/<族>/<cluster_id>/clusters.json 与簇图等，出数据的会话够不着 COS 时放进仓里由这里发。
 * 环境：COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET、COS_REGION（默认 ap-shanghai）、COS_PATH_PREFIX（staging 演练）、DRY_RUN=1 只列不传、
 *       SRC（默认 ../ops/proof-static）、PURGE_URLS_OUT（写本次传了的数据域名地址，给 purge-urls.py 用）。不打印任何密钥。
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep, extname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_ORIGIN } from '../../config/hosts.mjs';

const SRC = resolve(process.env.SRC || join(process.cwd(), '..', 'ops', 'proof-static'));
const PREFIX = (process.env.COS_PATH_PREFIX || '').replace(/^\/+|\/+$/g, '');
const DRY = process.env.DRY_RUN === '1';
const TYPES = { '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' };

function walk(dir) {
    return readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
    });
}

export function planFiles(root) {
    return walk(root).filter((p) => TYPES[extname(p).toLowerCase()]).map((p) => ({ full: p, rel: relative(root, p).split(sep).join('/') })).sort((a, b) => a.rel.localeCompare(b.rel));
}

async function main() {
    const files = planFiles(SRC);
    if (!files.length) { console.log('· ops/proof-static 下没有可发的文件'); return; }
    const keyOf = (rel) => `${PREFIX ? `${PREFIX}/` : ''}proof/${rel}`;
    let cos = null;
    const bucket = process.env.COS_BUCKET, region = process.env.COS_REGION || 'ap-shanghai';
    if (!DRY) {
        if (!process.env.COS_SECRET_ID || !process.env.COS_SECRET_KEY || !bucket) { console.error('❌ 缺 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET'); process.exit(1); }
        const { requireCosSdk } = await import('./lib/h1-sync-core.mjs');
        const COS = requireCosSdk();
        cos = new COS({ SecretId: process.env.COS_SECRET_ID, SecretKey: process.env.COS_SECRET_KEY, Timeout: 60 * 1000 });
    }
    const uploaded = [];
    let bad = 0;
    for (const f of files) {
        const body = readFileSync(f.full);
        const key = keyOf(f.rel);
        if (extname(f.full).toLowerCase() === '.json') JSON.parse(body.toString('utf8')); // 不是合法 JSON 就别发
        if (DRY) { console.log(`· [dry] ${key}（${body.length} 字节）`); continue; }
        await new Promise((ok, ko) => cos.putObject({
            Bucket: bucket, Region: region, Key: key, Body: body,
            ContentType: TYPES[extname(f.full).toLowerCase()], CacheControl: 'public, max-age=300',
        }, (e) => (e ? ko(e) : ok())));
        uploaded.push(key);
        console.log(`✓ 已传 ${key}（${body.length} 字节）`);
        // 读回：数据域名同一路径取回，字节哈希要一致（CDN 可能缓存旧值，清缓存后再核）
        const url = `${DATA_ORIGIN}/${key.split('/').map(encodeURIComponent).join('/')}`;
        try {
            const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
            const got = Buffer.from(await res.arrayBuffer());
            const same = res.ok && createHash('sha256').update(got).digest('hex') === createHash('sha256').update(body).digest('hex');
            console.log(`  读回 ${res.status} ${same ? '一致' : '不一致（可能是 CDN 缓存，清缓存后再核）'}`);
            if (!same) bad += 1;
        } catch (e) { console.log(`  读回失败：${e.message}`); bad += 1; }
    }
    if (process.env.PURGE_URLS_OUT && uploaded.length) {
        writeFileSync(process.env.PURGE_URLS_OUT, uploaded.map((k) => `${DATA_ORIGIN}/${k.split('/').map(encodeURIComponent).join('/')}\n`).join(''));
    }
    console.log(`共 ${files.length} 个文件，读回不一致 ${bad} 个`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
