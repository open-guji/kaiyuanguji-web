import type { SiteStats } from './types';

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** 补齐缺字段；不是对象（或没有作品数）返回 null——旧版数据没有 site-stats.json 时调用方据此不显示 */
export function normalizeSiteStats(raw: unknown): SiteStats | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, any>;
    if (!r.works || typeof r.works !== 'object') return null;
    const bySubtype: Record<string, number> = {};
    for (const [k, v] of Object.entries(r.works.bySubtype ?? {})) bySubtype[k] = num(v);
    const loss = r.loss && typeof r.loss === 'object'
        ? { extant: num(r.loss.extant), partially_extant: num(r.loss.partially_extant), lost: num(r.loss.lost), unknown: num(r.loss.unknown) }
        : null;
    return {
        works: { books: num(r.works.books), pieces: num(r.works.pieces), total: num(r.works.total), bySubtype },
        editions: num(r.editions),
        collections: num(r.collections),
        entities: num(r.entities),
        resources: { hasText: num(r.resources?.hasText), hasImage: num(r.resources?.hasImage) },
        loss,
        catalog: {
            bu: (Array.isArray(r.catalog?.bu) ? r.catalog.bu : []).map((b: any) => ({
                id: str(b?.id), label: str(b?.label), books: num(b?.books), total: num(b?.total), classes: num(b?.classes),
            })),
            unclassified: num(r.catalog?.unclassified),
        },
        text: r.text && typeof r.text === 'object' ? { books: num(r.text.books), chars: num(r.text.chars) } : null,
    };
}

/** 四部分类目录卡的三个数：作品（只数书，含未分类）、部、类；没有分类数据返回 null */
export function catalogSummary(s: SiteStats | null): { works: number; bu: number; classes: number } | null {
    if (!s || !s.catalog.bu.length) return null;
    return {
        works: s.catalog.bu.reduce((n, b) => n + b.books, 0) + s.catalog.unclassified,
        bu: s.catalog.bu.length,
        classes: s.catalog.bu.reduce((n, b) => n + b.classes, 0),
    };
}
