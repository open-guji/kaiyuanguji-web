/**
 * 全站统计数字（数据根下 site-stats.json，由 scripts/build-site-stats.mjs 构建；字段说明见那里）。
 * 「作品」一律只数书，文、诗词等单篇另列在 works.pieces。
 */
export interface SiteStats {
    works: { books: number; pieces: number; total: number; bySubtype: Record<string, number> };
    editions: number;
    collections: number;
    entities: number;
    resources: { hasText: number; hasImage: number };
    loss: { extant: number; partially_extant: number; lost: number; unknown: number } | null;
    catalog: { bu: { id: string; label: string; books: number; total: number; classes: number }[]; unclassified: number };
    text: { books: number; chars: number } | null;
}
