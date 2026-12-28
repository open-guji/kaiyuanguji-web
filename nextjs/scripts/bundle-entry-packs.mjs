#!/usr/bin/env node
/**
 * bundle-entry-packs.mjs — 把 public/data/entry/*.json 聚类打包成「条目包」（只输出到目录，不上传、不影响现有发布）。
 *
 * 必须在 bundle-data.mjs 之后运行（与 bundle-hashed.mjs 读同一份 entry/）。算法与参数见 lib/entry-packs.mjs、docs/book-index-packs.md。
 *
 * 产出（默认 <KYG_DATA_ROOT 或 public>/data-packs/，可用 PACKS_OUT_DIR 指定）：
 *   pk/<首条id>.<hash8>.json   包：{ <条目 id>: 条目, … }，文件名含内容哈希，可设一年不可变缓存
 *   m/<id 末 2 位>.json      分片：{ <条目 id>: "<首条id>.<hash8>" }，短缓存
 *   packs-root.json          指针：{ version, root, shardKeyLength, packCount, entryCount, h1Root, dataCommit }，短缓存
 *                            h1Root＝同一次发布的 h1 root 文件名，读取端据此写页面版本 packs:<h1Root>
 *   _headers                 Cloudflare 静态资源／Pages 的缓存头
 *
 * 每次运行清空输出目录再写。旧包保留：设 PACKS_PREV_URL＝上一次部署的站点地址（CI）或 PACKS_PREV_DIR＝上一次部署的目录，会把最近 PACKS_KEEP_GENERATIONS（默认 20）次发布引用过的旧包
 * 从那里复制过来，并写 packs-history.json 供下次用（见 docs/book-index-packs.md〈旧包保留〉）。
 *
 * 用法： node scripts/bundle-entry-packs.mjs [--T 150] [--min 40] [--max 600]
 */
import { readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, copyFileSync } from 'fs';
import { resolve } from 'path';
import { join, dirname } from 'path';
import { resolveDataDirs } from './lib/data-dirs.mjs';
import { buildPacksLazy, slimEntry, DEFAULT_PACK_OPTIONS, stableStringify, planRetention } from './lib/entry-packs.mjs';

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
// 内存：第一遍只留瘦条目（排序分包用），第二遍每个包按需再读文件、写完即丢；全量 150 万条、2GB+ 不能一次读进内存（12-28 CI 实测 4GB 堆爆）
const files = readdirSync(entryDir).filter((f) => f.endsWith('.json'));
const slims = [];
for (const f of files) {
    const text = readFileSync(join(entryDir, f), 'utf8');
    slims.push(slimEntry(JSON.parse(text), text.length));
}
const entryCount = slims.length;

// 旧包保留：PACKS_PREV_DIR＝上一次部署的目录（含 pk/ 与 packs-history.json）；不设就只保留本次的包
const prevDir = process.env.PACKS_PREV_DIR?.trim() ? resolve(process.env.PACKS_PREV_DIR) : null;
if (prevDir && prevDir === resolve(outDir)) {
    console.error('PACKS_PREV_DIR 不能与输出目录相同（输出前会清空）');
    process.exit(1);
}
// 或 PACKS_PREV_URL＝上一次部署的站点地址（CI 用：从线上取 packs-history.json，只下载要带的旧包）
const prevUrl = process.env.PACKS_PREV_URL?.trim().replace(/\/$/, '') || null;
let prevHistory = null;
if (!prevDir && prevUrl) {
    try {
        const res = await fetch(`${prevUrl}/packs-history.json`);
        if (res.ok) prevHistory = await res.json();
        else console.warn(`上一次部署的 packs-history.json HTTP ${res.status}，不带旧包`);
    } catch (e) { console.warn(`取不到上一次部署的 packs-history.json（${e.message}），不带旧包`); }
}
if (prevDir) {
    try { prevHistory = JSON.parse(readFileSync(join(prevDir, 'packs-history.json'), 'utf8')); } catch { console.warn('上一次部署没有 packs-history.json，不带旧包'); }
}
rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, 'pk'), { recursive: true });
mkdirSync(join(outDir, 'm'), { recursive: true });
const names = [];
const { shards, root, packCount } = buildPacksLazy(
    slims,
    (id) => JSON.parse(readFileSync(join(entryDir, `${id}.json`), 'utf8')),
    (p) => { writeFileSync(join(outDir, 'pk', `${p.name}.json`), p.body); names.push(p.name); },
    options,
);
for (const [k, sh] of Object.entries(shards)) writeFileSync(join(outDir, 'm', `${k}.json`), stableStringify(sh));
const retention = planRetention(names, root, prevHistory, {
    keep: Number(process.env.PACKS_KEEP_GENERATIONS || 20),
    fixedFiles: Object.keys(shards).length + 5,
});
// 同一次发布的 h1 root 文件名（指针 h1Dir/manifest-root.json 的 root 字段）：条目页的 data-ssr-version 用它，item-cache-verify 才对得上
let carried = 0;
if (prevDir) {
    for (const name of retention.carry) {
        try { copyFileSync(join(prevDir, 'pk', `${name}.json`), join(outDir, 'pk', `${name}.json`)); carried++; } catch { console.warn(`旧包 ${name} 在上一次部署里找不到，跳过`); }
    }
} else if (prevUrl && retention.carry.length) {
    // 并发 16 下载；某个包取不到只跳过（读者读到旧指针时回退原路径，不致命）
    const queue = [...retention.carry];
    const worker = async () => {
        for (let name = queue.pop(); name; name = queue.pop()) {
            try {
                const res = await fetch(`${prevUrl}/pk/${name}.json`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                writeFileSync(join(outDir, 'pk', `${name}.json`), Buffer.from(await res.arrayBuffer()));
                carried++;
            } catch (e) { console.warn(`旧包 ${name} 下载失败（${e.message}），跳过`); }
        }
    };
    await Promise.all(Array.from({ length: 16 }, worker));
}
writeFileSync(join(outDir, 'packs-history.json'), stableStringify(retention.history));
let h1Root = null;
try { h1Root = JSON.parse(readFileSync(join(h1Dir, 'manifest-root.json'), 'utf8')).root ?? null; } catch { /* 没有 h1 产物就不写 */ }
let dataCommit = null;
try { dataCommit = JSON.parse(readFileSync(join(dataDir, 'version.json'), 'utf8')); } catch { /* 没有就不写 */ }
writeFileSync(
    join(outDir, 'packs-root.json'),
    stableStringify({ version: 1, root, shardKeyLength: DEFAULT_PACK_OPTIONS.shardKeyLength, packCount, entryCount, h1Root, dataCommit }),
);
writeFileSync(
    join(outDir, '_headers'),
    ['/pk/*', '  Cache-Control: public, max-age=31536000, immutable', '/m/*', '  Cache-Control: public, max-age=60', '/packs-root.json', '  Cache-Control: public, max-age=30', ''].join('\n'),
);
console.log(`条目 ${entryCount} → 包 ${packCount}、分片 ${Object.keys(shards).length}，root=${root}，${((Date.now() - t0) / 1000).toFixed(1)}s，带旧包 ${carried}，输出 ${outDir}`);
