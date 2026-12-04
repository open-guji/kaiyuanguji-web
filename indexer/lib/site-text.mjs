import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { insideRoot } from './shards.mjs';

function readJsonSafe(path) {
    try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

/**
 * 站内可阅读（has_site_text，GUJI-359）：与网站 /read 同一道闸（nextjs/src/lib/server/reader-check.ts）——
 * book-text 里 items 对应目录有 manifest.json，未标 internal，且至少一个非 internal 版本。
 * 不看条目上的 has_text／has_collated 标志（数据仓标志会滞后）。textDir 没给＝false。
 */
export function hasSiteText(textDir, entry) {
    if (!textDir || !entry || !entry.path) return false;
    const itemDir = resolve(textDir, dirname(entry.path), entry.id);
    if (!insideRoot(textDir, itemDir)) return false;
    const m = readJsonSafe(join(itemDir, 'manifest.json'));
    if (!m || m.visibility === 'internal' || !Array.isArray(m.versions) || m.versions.length === 0) return false;
    return m.versions.some((v) => v && typeof v.key === 'string' && v.visibility !== 'internal');
}

