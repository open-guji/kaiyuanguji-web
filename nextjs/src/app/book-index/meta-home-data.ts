/**
 * 元数据首页（/book-index 无检索词，overview#322 块 D）的取数：构建期产物 meta-home/sections.json（scripts/build-meta-home.mjs）。
 *
 * /book-index 在正式站是静态导出页，取不到服务端数据，只能在浏览器里取：
 * - cos：`${COS_BASE}/current/meta-home/sections.json?v=<版本键>`（版本键 cache-bust，与 BundleStorage 同口径）
 * - bundle：同站 `/data/meta-home/sections.json`
 * - github／local：没有构建期产物，返回 null（页面只出检索框与最近浏览）
 * 取不到（404、网络错、格式不对）一律 null：没数据的板块整块隐藏，不报错。
 */
import type { MetaHomeSections } from 'book-index-ui';
import type { DataSource } from '@/lib/constants';
import { COS_BASE, resolveCosVersion } from '@/lib/cos-storage';
import type { SiteStats } from '@/lib/site-stats/types';

export const META_HOME_PATH = 'meta-home/sections.json';

export async function metaHomeUrl(source: DataSource): Promise<string | null> {
    if (source === 'cos') {
        if (!COS_BASE) return null;
        const v = await resolveCosVersion();
        return `${COS_BASE}/current/${META_HOME_PATH}?v=${encodeURIComponent(v)}`;
    }
    if (source === 'bundle') return `/data/${META_HOME_PATH}`;
    return null;
}

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 补齐缺字段：旧版产物或字段漏了也能渲染（缺的板块为空，整块不出） */
export function normalizeMetaHome(raw: unknown): MetaHomeSections | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, any>;
    const counts = {
        works: num(r.counts?.works), books: num(r.counts?.books),
        collections: num(r.counts?.collections), entities: num(r.counts?.entities),
    };
    const st = r.stats ?? {};
    return {
        counts,
        shelf: r.shelf && Array.isArray(r.shelf.items) && r.shelf.items.length ? { label: String(r.shelf.label ?? ''), items: r.shelf.items } : null,
        related_catalogs: arr(r.related_catalogs),
        catalog_progress: arr(r.catalog_progress),
        bu: arr(r.bu),
        unclassified: num(r.unclassified),
        collection_groups: arr(r.collection_groups),
        bibliographers: arr(r.bibliographers),
        lineage: arr(r.lineage),
        sites: arr(r.sites),
        stats: {
            ...counts,
            ...Object.fromEntries(['works', 'books', 'collections', 'entities'].filter((k) => k in st).map((k) => [k, num(st[k])])),
            has_image: num(st.has_image), has_text: num(st.has_text), article: num(st.article), poem: num(st.poem),
            loss: {
                extant: num(st.loss?.extant), partially_extant: num(st.loss?.partially_extant),
                lost: num(st.loss?.lost), unknown: num(st.loss?.unknown),
            },
        },
    };
}

export async function fetchMetaHome(source: DataSource, fetchImpl: typeof fetch = fetch): Promise<MetaHomeSections | null> {
    try {
        const url = await metaHomeUrl(source);
        if (!url) return null;
        const res = await fetchImpl(url);
        if (!res.ok) return null;
        return applyStatsFloor(normalizeMetaHome(await res.json()));
    } catch {
        return null;
    }
}

/**
 * 「数据规模」数字的下限：2026-10-30 按 book-index main 直接数文件（去掉已并条墓碑）得到。
 * 数据发布（data.yml flow=index）单次同步超时、book-index 在线上钉在 10-19，线上 sections.json 的数字落后很多；
 * 线上数字比下限小就用下限，发布追上之后线上数字更大，这里自动不起作用，可以删掉。
 * entities 记的是人物（entity_type=people）。
 */
export const STATS_FLOOR = { works: 249808, books: 386275, collections: 2925, entities: 104063 } as const;

export function applyStatsFloor(s: MetaHomeSections | null): MetaHomeSections | null {
    if (!s) return s;
    const stats = { ...s.stats };
    for (const k of Object.keys(STATS_FLOOR) as (keyof typeof STATS_FLOOR)[]) {
        if (stats[k] < STATS_FLOOR[k]) stats[k] = STATS_FLOOR[k];
    }
    return { ...s, stats };
}

/** 数据版本行：「501935e · 2026-09-27」；取不到为 null */
export function formatDataVersion(v: { commitId?: string; commitDate?: string } | null | undefined): string | null {
    if (!v?.commitId || v.commitId === 'unknown') return null;
    const short = v.commitId.slice(0, 7);
    const d = v.commitDate ? new Date(v.commitDate) : null;
    const date = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
    return date ? `${short} · ${date}` : short;
}

/**
 * 用全站统计（lib/site-stats）覆盖分区数据里的数字：类型签与「数据规模」的数都以它为准，
 * 作品只数书（单篇的文、诗词在「数据规模」里另有 article／poem 两项），存佚也取它。没有全站统计原样返回。
 */
export function applySiteStats(s: MetaHomeSections | null, site: SiteStats | null): MetaHomeSections | null {
    if (!s || !site) return s;
    const counts = { works: site.works.books, books: site.editions, collections: site.collections, entities: site.entities };
    return {
        ...s,
        counts,
        stats: {
            ...s.stats,
            ...counts,
            has_image: site.resources.hasImage,
            has_text: site.resources.hasText,
            article: site.works.bySubtype.article ?? 0,
            poem: site.works.bySubtype.poem ?? 0,
            loss: site.loss ?? s.stats.loss,
        },
    };
}
