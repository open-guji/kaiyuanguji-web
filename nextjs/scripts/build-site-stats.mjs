#!/usr/bin/env node
/**
 * build-site-stats.mjs — 全站统计数字的唯一产物 site-stats.json（数据根下，与 meta.json、stats.json 同级）
 *
 * 网站里凡是要显示「多少部作品／版本／实体／有文本／存佚」的地方，都读这一份（读法见 src/lib/site-stats/），
 * 不要各自去数、也不要各读各的文件。「作品」一律只数书（lib/work-kind.mjs），文、诗词等单篇另列。
 *
 * SiteStats (version 1) {
 *   works:       { books, pieces, total, bySubtype },   书／单篇／合计；bySubtype 不含 book，只列 article、poem 等
 *   editions, collections, entities,                    版本（Book）、丛编、实体数
 *   resources:   { hasText, hasImage },                 作品里标了有文本／有书影的数
 *   loss:        { extant, partially_extant, lost, unknown } | null,   存佚，取 meta-home/sections.json（逐部读详情算的）
 *   catalog:     { bu: [{ id, label, books, total, classes }], unclassified },   四部分类目录，books 只数书
 *   text:        { books, chars } | null,               本站自做文本（book-text）：快照 src/data/home-text-stats.json
 * }
 *
 * 数据来源：合并后的分片索引（计数、subtype）、book-index 产物 stats.json（有就以它为准的四个总数）、
 * catalog/tree.json、meta-home/sections.json、book-text 快照。缺哪份，对应项为 null／0，构建不失败。
 *
 * 用法：bundle-data.mjs 在 bundleExtraFiles 之后调用 bundleSiteStats()；
 *       node scripts/build-site-stats.mjs   单独重建（读 resolveDataDirs() 的数据目录，要先有 catalog/、meta-home/）
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { isBookWork, isModernStudy } from './lib/work-kind.mjs';

export const SITE_STATS_FILE = 'site-stats.json';
const HERE = dirname(fileURLToPath(import.meta.url));
const TEXT_SNAPSHOT = join(HERE, '..', 'src', 'data', 'home-text-stats.json');

function readJsonOrNull(p) {
    try {
        return JSON.parse(readFileSync(p, 'utf-8'));
    } catch {
        return null;
    }
}

const int = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/** 索引里直接数：书／单篇／subtype 直方图、有文本／有书影、四类总数 */
export function countIndex(index, hasTextOf = (w) => !!w.has_text) {
    const bySubtype = {};
    let books = 0, hasText = 0, hasImage = 0;
    const works = Object.values(index?.works ?? {}).filter((w) => !isModernStudy(w)); // 现代研究著作不入古籍统计
    for (const w of works) {
        if (isBookWork(w)) books++;
        else bySubtype[w.subtype.trim()] = (bySubtype[w.subtype.trim()] ?? 0) + 1;
        if (hasTextOf(w)) hasText++;
        if (w.has_image) hasImage++;
    }
    return {
        works: { books, pieces: works.length - books, total: works.length, bySubtype },
        editions: Object.keys(index?.books ?? {}).length,
        collections: Object.keys(index?.collections ?? {}).length,
        entities: Object.keys(index?.entities ?? {}).length,
        resources: { hasText, hasImage },
    };
}

/** 四部：每部的书数、总数（含单篇）、二级类数；tree 缺 books 字段（旧产物）时 books 为 null */
export function catalogStats(tree) {
    if (!Array.isArray(tree) || !tree.length) return { bu: [], unclassified: 0 };
    const bu = [];
    let unclassified = 0;
    for (const n of tree) {
        if (n.id === 'unclassified') { unclassified = int(n.books) ?? 0; continue; }
        bu.push({ id: n.id, label: n.label, books: int(n.books) ?? 0, total: int(n.count) ?? 0, classes: (n.children ?? []).length });
    }
    return { bu, unclassified };
}

/**
 * 纯函数：把各份读好的数据拼成 SiteStats。
 * upstream：book-index 产物 stats.json（{ work, work_by_subtype: { book }, book, collection, entity }，存活记录数），有就以它为准。
 */
export function buildSiteStats({ index, upstream, tree, loss, text, hasText }) {
    const c = countIndex(index, hasText);
    const up = upstream ?? {};
    const upBooks = int(up.work_by_subtype?.book);
    const upTotal = int(up.work);
    if (upBooks !== null && upTotal !== null) {
        const { book: _book, ...rest } = up.work_by_subtype ?? {};
        c.works = { books: upBooks, pieces: upTotal - upBooks, total: upTotal, bySubtype: rest };
    }
    return {
        version: 1,
        works: c.works,
        editions: int(up.book) ?? c.editions,
        collections: int(up.collection) ?? c.collections,
        entities: int(up.entity) ?? c.entities,
        resources: c.resources,
        loss: loss ?? null,
        catalog: catalogStats(tree),
        text: text && int(text.text_book) !== null ? { books: text.text_book, chars: int(text.text_char) ?? 0 } : null,
    };
}

/** bundle-data.mjs 的入口；dataDir 下要先有 catalog/tree.json、meta-home/sections.json、stats.json（有的话） */
export function bundleSiteStats({ index, dataDir, hasText, log = console.log }) {
    const stats = buildSiteStats({
        index,
        hasText,
        upstream: readJsonOrNull(join(dataDir, 'stats.json')),
        tree: readJsonOrNull(join(dataDir, 'catalog', 'tree.json')),
        loss: readJsonOrNull(join(dataDir, 'meta-home', 'sections.json'))?.stats?.loss,
        text: readJsonOrNull(TEXT_SNAPSHOT),
    });
    const out = join(dataDir, SITE_STATS_FILE);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(stats));
    log(`SITE-STATS ${SITE_STATS_FILE}：作品（书）${stats.works.books}，单篇 ${stats.works.pieces}，版本 ${stats.editions}，实体 ${stats.entities}，四部 ${stats.catalog.bu.length}`);
    return stats;
}

// ─── 单独运行 ───

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const { resolveDataDirs } = await import('./lib/data-dirs.mjs');
    const { indexDirFor } = await import('./lib/derived.mjs');
    const prodDir = resolve(process.argv[2] || process.env.BOOK_INDEX_PRODUCTION_DIR || join(HERE, '..', '..', 'book-index'));
    const index = { works: {}, books: {}, collections: {}, entities: {} };
    const colPath = join(indexDirFor(prodDir), 'collections.json');
    if (existsSync(colPath)) {
        for (const [id, e] of Object.entries(JSON.parse(readFileSync(colPath, 'utf-8')))) if (!e?.promoted_to) index.collections[id] = e;
    }
    for (const typeKey of ['works', 'books', 'entities']) {
        for (let i = 0; i < 16; i++) {
            const p = join(indexDirFor(prodDir), typeKey, `${i.toString(16)}.json`);
            if (!existsSync(p)) continue;
            for (const [id, e] of Object.entries(JSON.parse(readFileSync(p, 'utf-8')))) if (!e?.promoted_to) index[typeKey][id] = e;
        }
    }
    bundleSiteStats({ index, dataDir: resolveDataDirs().dataDir });
}
