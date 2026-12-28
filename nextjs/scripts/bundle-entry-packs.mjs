#!/usr/bin/env node
/**
 * bundle-entry-packs.mjs — 把 public/data/entry/*.json 聚类打包成「条目包」（只输出到目录，不上传、不影响现有发布）。
 *
 * 必须在 bundle-data.mjs 之后运行（与 bundle-hashed.mjs 读同一份 entry/）。算法与参数见 lib/entry-packs.mjs、docs/book-index-packs.md。
 *
 * 产出（默认 <KYG_DATA_ROOT 或 public>/data-packs/，可用 PACKS_OUT_DIR 指定）：
 *   pk/<序号>.<hash8>.json   包：{ <条目 id>: 条目, … }，文件名含内容哈希，可设一年不可变缓存
 *   m/<id 末 2 位>.json      分片：{ <条目 id>: "<序号>.<hash8>" }，短缓存
 *   packs-root.json          指针：{ version, root, shardKeyLength, packCount, entryCount, dataCommit }，短缓存
 *   _headers                 Cloudflare 静态资源／Pages 的缓存头
 *
 * 每次运行清空输出目录再写（旧包的跨发布保留是上传步骤的事，见 docs/book-index-packs.md〈旧包保留〉）。
 *
 * 用法： node scripts/bundle-entry-packs.mjs [--T 150] [--min 40] [--max 600]
 */
import { readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { resolveDataDirs } from './lib/data-dirs.mjs';
import { buildPacks, DEFAULT_PACK_OPTIONS, stableStringify } from './lib/entry-packs.mjs';

const { dataDir, h1Dir } = resolveDataDirs();
const outDir = process.env.PACKS_OUT_DIR?.trim() || join(dirname(h1Dir), 'data-packs');
const entryDir = join(dataDir, 'entry');

function arg(name, def) {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? Number(process.argv[i + 1]) : def;
}
const options = { T: arg('T', DEFAULT_PACK_OPTIONS.T), min: arg('min', DEFAULT_PACK_OPTIONS.min), max: arg('max', DEFAULT_PACK_OPTIONS.max) };

if (!existsSync(entryDir)) {
    console.error(`找不到 ${entryDir}；先运行 bundle-data.mjs`);
    process.exit(1);
}
const t0 = Date.now();
const entries = [];
for (const f of readdirSync(entryDir)) {
    if (!f.endsWith('.json')) continue;
    entries.push(JSON.parse(readFileSync(join(entryDir, f), 'utf8')));
}
const { packs, shards, root } = buildPacks(entries, options);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, 'pk'), { recursive: true });
mkdirSync(join(outDir, 'm'), { recursive: true });
for (const p of packs) writeFileSync(join(outDir, 'pk', `${p.name}.json`), p.body);
for (const [k, s] of Object.entries(shards)) writeFileSync(join(outDir, 'm', `${k}.json`), stableStringify(s));
let dataCommit = null;
try { dataCommit = JSON.parse(readFileSync(join(dataDir, 'version.json'), 'utf8')); } catch { /* 没有就不写 */ }
writeFileSync(
    join(outDir, 'packs-root.json'),
    stableStringify({ version: 1, root, shardKeyLength: DEFAULT_PACK_OPTIONS.shardKeyLength, packCount: packs.length, entryCount: entries.length, dataCommit }),
);
writeFileSync(
    join(outDir, '_headers'),
    ['/pk/*', '  Cache-Control: public, max-age=31536000, immutable', '/m/*', '  Cache-Control: public, max-age=60', '/packs-root.json', '  Cache-Control: public, max-age=30', ''].join('\n'),
);
console.log(`条目 ${entries.length} → 包 ${packs.length}、分片 ${Object.keys(shards).length}，root=${root}，${((Date.now() - t0) / 1000).toFixed(1)}s，输出 ${outDir}`);
