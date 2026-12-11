/**
 * 服务端（首页等）读全站统计：数据根下的 site-stats.json。
 * 数据还没按新脚本重发布时没有这个文件，退回旧的 stats.json（book-index 产物）＋ 本站文本快照，字段口径与新产物一致。
 */
import { getCurrentJsonServer } from '@/lib/server/item-data';
import textSnapshot from '@/data/home-text-stats.json';
import { normalizeSiteStats } from './normalize';
import type { SiteStats } from './types';

interface LegacyStats { work?: number; work_by_subtype?: Record<string, number>; book?: number; collection?: number; entity?: number }

export function fromLegacyStats(s: LegacyStats | null): SiteStats | null {
    if (!s) return null;
    const { book: books = 0, ...rest } = s.work_by_subtype ?? {};
    return normalizeSiteStats({
        works: { books, pieces: Math.max(0, (s.work ?? 0) - books), total: s.work ?? 0, bySubtype: rest },
        editions: s.book, collections: s.collection, entities: s.entity,
        text: { books: textSnapshot.text_book, chars: textSnapshot.text_char },
    });
}

export async function getSiteStatsServer(): Promise<SiteStats | null> {
    try {
        const fresh = normalizeSiteStats(await getCurrentJsonServer<unknown>('site-stats.json'));
        if (fresh) return fresh;
        return fromLegacyStats((await getCurrentJsonServer<LegacyStats>('stats.json')) ?? {});
    } catch {
        return fromLegacyStats({});
    }
}
