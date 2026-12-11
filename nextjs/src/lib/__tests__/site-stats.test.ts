import { catalogSummary, normalizeSiteStats } from '@/lib/site-stats/normalize';
import { fetchSiteStats, siteStatsUrl } from '@/lib/site-stats/client';
import { fromLegacyStats } from '@/lib/site-stats/server';

jest.mock('@/lib/server/item-data', () => ({ getCurrentJsonServer: jest.fn() }));

describe('site-stats', () => {
    it('normalize：缺字段补零；没有 works 返回 null', () => {
        expect(normalizeSiteStats(null)).toBeNull();
        expect(normalizeSiteStats({})).toBeNull();
        const s = normalizeSiteStats({ works: { books: 5 }, editions: 'x' })!;
        expect(s.works).toEqual({ books: 5, pieces: 0, total: 0, bySubtype: {} });
        expect(s.editions).toBe(0);
        expect(s.loss).toBeNull();
        expect(s.text).toBeNull();
        expect(s.catalog).toEqual({ bu: [], unclassified: 0 });
    });

    it('catalogSummary：书数之和＋未分类，部、类；没有四部数据返回 null', () => {
        const s = normalizeSiteStats({
            works: {},
            catalog: { bu: [{ id: 'a', label: '經', books: 3, total: 9, classes: 2 }, { id: 'b', label: '史', books: 4, total: 5, classes: 3 }], unclassified: 1 },
        });
        expect(catalogSummary(s)).toEqual({ works: 8, bu: 2, classes: 5 });
        expect(catalogSummary(normalizeSiteStats({ works: {} }))).toBeNull();
        expect(catalogSummary(null)).toBeNull();
    });

    it('取数：bundle 走同站 /data；github／local 没有产物；取不到为 null', async () => {
        expect(await siteStatsUrl('bundle')).toBe('/data/site-stats.json');
        expect(await siteStatsUrl('github')).toBeNull();
        expect(await fetchSiteStats('local', jest.fn() as unknown as typeof fetch)).toBeNull();
        const ok = jest.fn(async () => ({ ok: true, json: async () => ({ works: { books: 7 } }) }) as unknown as Response);
        expect((await fetchSiteStats('bundle', ok as unknown as typeof fetch))!.works.books).toBe(7);
        const bad = jest.fn(async () => ({ ok: false }) as unknown as Response);
        expect(await fetchSiteStats('bundle', bad as unknown as typeof fetch)).toBeNull();
    });

    it('旧 stats.json 折算：work_by_subtype.book 是书数，其余是单篇', () => {
        const s = fromLegacyStats({ work: 911812, work_by_subtype: { book: 259023, poem: 424860 }, book: 428776, entity: 177362 })!;
        expect(s.works).toEqual({ books: 259023, pieces: 652789, total: 911812, bySubtype: { poem: 424860 } });
        expect(s.editions).toBe(428776);
        expect(s.text).toEqual({ books: 7, chars: 5537641 });
    });
});
