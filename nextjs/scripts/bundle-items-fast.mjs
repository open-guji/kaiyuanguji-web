#!/usr/bin/env node
/**
 * bundle-items-fast.mjs — 增量快路径的打包：只重做变动的几本书的 items/<id>/（不碰 entry、聚合、搜索分片）。
 *
 * 与 bundle-data.mjs 里全量打包的每本书那一段逐步同口径，用同一份代码（lib/copy-item.mjs、reader-files、chapter-fonts、read-seed），
 * 差别只有：不读 book-index（不需要 build_derived），不写 entry／mentions（专名反查滞后到当晚全量，2026-12-08 sheldon 定）。
 * 对拍：bundle-data-new-text.test.mjs 里全量产物与本脚本产物的 items/ 逐字节相同。
 *
 * 用法：BOOK_TEXT_DIR=<book-text> KYG_DATA_ROOT=<输出根> node scripts/bundle-items-fast.mjs <变动清单.json>
 *   变动清单：[{ "id": "<书id>", "dir": "<相对 book-text 根的目录，如 Book/s/z/v/988g89tszv>" }, …]
 *   stdout 最后一行是 JSON：{ written: [id…], absent: [id…] }
 *     written＝产物里有 items/<id>/ 的书；absent＝book-text 里没有这个目录、或整本 visibility=internal（产物里不该有）。
 *   absent 的书同步端要把 COS 上 current/items/<id>/ 删掉（与全量里「条目目录不在了就不拷」一致）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDirs } from './lib/data-dirs.mjs';
import { copyItemDir, writeIfChanged } from './lib/copy-item.mjs';
import { buildItemReaderFiles } from './lib/reader-files.mjs';
import { buildReadSeed } from './lib/read-seed.mjs';
import { applyFontResults, chapterFontContext, collectFontJobs, runFontJobs } from './lib/chapter-fonts.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEXT_DIR = resolve(process.env.BOOK_TEXT_DIR || join(__dirname, '..', '..', 'book-text'));
const { dataDir: OUT_DIR } = resolveDataDirs();
const fontCtx = await chapterFontContext();

const listFile = process.argv[2];
if (!listFile) { console.error('用法：node scripts/bundle-items-fast.mjs <变动清单.json>'); process.exit(2); }
const list = JSON.parse(readFileSync(listFile, 'utf-8'));
if (!Array.isArray(list) || list.some((x) => !/^[\w-]+$/.test(x?.id || '') || typeof x?.dir !== 'string' || x.dir.includes('..'))) {
    console.error('变动清单格式不对：要 [{id, dir}]，id 只含字母数字，dir 不含 ..');
    process.exit(2);
}

const itemsDir = join(OUT_DIR, 'items');
const fontJobs = [];
const seedTargets = [];
const absent = [];
const written = [];
for (const { id, dir } of list) {
    const itemDir = join(TEXT_DIR, dir);
    // 先清这本书在本地产物里的旧目录（全量是整个 items/ 重来）
    rmSync(join(itemsDir, id), { recursive: true, force: true });
    if (!existsSync(itemDir) || !statSync(itemDir).isDirectory()) { absent.push(id); continue; }
    copyItemDir(itemDir, join(itemsDir, id));
    // 整本 visibility=internal：copyItemDir 一个文件都没拷，目录都不会建
    if (!existsSync(join(itemsDir, id))) { absent.push(id); continue; }
    buildItemReaderFiles(join(itemsDir, id), {});
    if (!fontCtx.skip) fontJobs.push(...collectFontJobs(join(itemsDir, id), fontCtx));
    seedTargets.push([itemDir, id]);
    written.push(id);
}
if (fontJobs.length > 0) {
    const n = applyFontResults(fontJobs, runFontJobs(fontJobs, fontCtx));
    console.log(`chapter-fonts: ${fontJobs.length} 章，${n} 章生成生僻字子集`);
} else if (fontCtx.skip) {
    console.warn(`⚠ chapter-fonts 跳过：${fontCtx.skip}`);
}
for (const [itemDir, id] of seedTargets) {
    const seed = buildReadSeed(itemDir, { indexDir: join(itemsDir, id) });
    if (seed.status === 'ok') writeIfChanged(join(itemsDir, id, 'read-seed.json'), seed.text);
}
mkdirSync(OUT_DIR, { recursive: true });
console.log(JSON.stringify({ written, absent }));
