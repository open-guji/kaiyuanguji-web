import { describe, it, expect, beforeEach } from '@jest/globals';
import { getZidList, lookupAlias, resetZiCache, type ZiIndex } from '../data';
import { basicPua, basicZid, isPrivateUse, looksLikeIds } from '../pua';
import { filterZids, findIds, findXref, findZid, hasGlyph, parseZidQuery, toZid, zidChar, zidPua, type ZidRow } from '../zid';

describe('私用区码位', () => {
    it('basic 字体码位 = 基址 + zid − 1，基址随数据走（A 区 U+F0000 或旧的 U+100000）', () => {
        expect(basicZid(0xf0000, 0xf0000, 7441)).toBe(1);
        expect(basicZid(0xf1d10, 0xf0000, 7441)).toBe(7441);
        expect(basicZid(0xf1d11, 0xf0000, 7441)).toBeNull();
        expect(basicZid(0xefffff, 0xf0000, 7441)).toBeNull();
        expect(basicPua(1, 0x100000)).toBe(0x100000);
        expect(basicPua(300, 0xf0000)).toBe(0xf0000 + 299);
        expect(basicZid(0x100001, 0x100000, 7441)).toBe(2);
    });
    it('私用区判断只看私用区，不分谁的码（A 区与字表码同号段）', () => {
        expect(isPrivateUse(0xf102e)).toBe(true);
        expect(isPrivateUse(0xe7b8)).toBe(true);
        expect(isPrivateUse(0x100000)).toBe(true);
        expect(isPrivateUse(0x6b77)).toBe(false);
    });
    it('IDS 输入认得出', () => {
        expect(looksLikeIds('⿰玉旦')).toBe(true);
        expect(looksLikeIds('歷')).toBe(false);
    });
});

const ROWS: ZidRow[] = [
    [1, '⿰玉旦', '', 'draft', '', 'none', [], 'CV3', '2026-12-06', '全唐文 007 左王右旦'],
    [2, '⿰木鳥', '梟', 'draft', '', 'src', ['han:han-102998', 'irgws:WS2024-02701'], 'Claude', '2026-12-13', ''],
    [3, '⿱木木鳥', '', 'withdrawn', '', 'src', ['gb:G2-8275'], 'Claude', '2026-12-13', ''],
];

describe('未收字 zid', () => {
    it('查字框的输入', () => {
        expect(parseZidQuery('Z12')).toEqual({ kind: 'zid', zid: 12 });
        expect(parseZidQuery('z1')).toEqual({ kind: 'zid', zid: 1 });
        expect(parseZidQuery('han-102998')).toEqual({ kind: 'xref', scheme: 'han', code: 'han-102998' });
        expect(parseZidQuery('ws2024-02701')).toEqual({ kind: 'xref', scheme: 'irgws', code: 'WS2024-02701' });
        expect(parseZidQuery('G2-8275')).toEqual({ kind: 'xref', scheme: 'gb', code: 'G2-8275' });
        expect(parseZidQuery('U+F0001')).toBeNull();     // 私用码按码位查，不当 zid
        expect(parseZidQuery('⿰木鳥')).toEqual({ kind: 'ids', ids: '⿰木鳥' });
        expect(parseZidQuery('國')).toBeNull();
        expect(parseZidQuery('U+570B')).toBeNull();
        expect(parseZidQuery('lgyi')).toBeNull();
    });
    it('按编号、外界编号、IDS 找', () => {
        expect(findZid(ROWS, 2)?.[1]).toBe('⿰木鳥');
        expect(findZid(ROWS, 9)).toBeUndefined();
        expect(findXref(ROWS, 'gb', 'G2-8275')?.[0]).toBe(3);
        expect(findIds(ROWS, '⿰玉旦').map((r) => r[0])).toEqual([1]);
    });
    it('浏览页筛选：部件全含、最近字、编号前缀、状态', () => {
        expect(filterZids(ROWS, '').length).toBe(3);
        expect(filterZids(ROWS, '木').map((r) => r[0])).toEqual([2, 3]);
        expect(filterZids(ROWS, '木鳥').map((r) => r[0])).toEqual([2, 3]);
        expect(filterZids(ROWS, '梟').map((r) => r[0])).toEqual([2]);
        expect(filterZids(ROWS, '玉木')).toEqual([]);
        expect(filterZids(ROWS, 'WS2024').map((r) => r[0])).toEqual([2]);
        expect(filterZids(ROWS, 'Z3').map((r) => r[0])).toEqual([3]);
        expect(filterZids(ROWS, '木', 'draft').map((r) => r[0])).toEqual([2]);
    });
    it('字形：glyph 不是 none 且还能用才显示；字符按 U+100000 + zid − 1', () => {
        expect(hasGlyph(ROWS[0])).toBe(false);
        expect(hasGlyph(ROWS[1])).toBe(true);
        expect(hasGlyph(ROWS[2])).toBe(false);
        expect(zidChar(2, 0xf0000).codePointAt(0)).toBe(0xf0001);
    });
    it('字体码位只给草稿、已审定的', () => {
        expect(zidPua(toZid(ROWS[1]), 0xf0000)).toBe(0xf0001);
        expect(zidPua(toZid(ROWS[2]), 0xf0000)).toBeNull();
        expect(toZid(ROWS[1]).xref).toEqual([{ scheme: 'han', code: 'han-102998' }, { scheme: 'irgws', code: 'WS2024-02701' }]);
    });
});

describe('别名表、登记册整册', () => {
    beforeEach(() => resetZiCache());
    const ix = {
        format: 1, version: 'v', release: '', blocks: {}, sources: [], chars: 1,
        files: { 'x:pua': 'x/pua.aaaaaaaaaaaa.json', 'z:all': 'z/all.bbbbbbbbbbbb.json' },
    } as ZiIndex;
    const data: Record<string, unknown> = {
        'B/x/pua.aaaaaaaaaaaa.json': { '\u{F102E}': [['local:zibiao', '⿰⿱上示欠', '款']] },
        'B/z/all.bbbbbbbbbbbb.json': ROWS,
    };
    const fetcher = async (url: string) => ({ ok: data[url] !== undefined, status: data[url] ? 200 : 404, json: async () => data[url] } as Response);

    it('外来码查到正字；没有的给空', async () => {
        expect(await lookupAlias(ix, '\u{F102E}', 'B', fetcher)).toEqual([['local:zibiao', '⿰⿱上示欠', '款']]);
        expect(await lookupAlias(ix, '\u{F0001}', 'B', fetcher)).toEqual([]);
    });
    it('整册；这一版没有就给空', async () => {
        expect((await getZidList(ix, 'B', fetcher))[0][1]).toBe('⿰玉旦');
        expect(await getZidList({ ...ix, files: {} }, 'B', fetcher)).toEqual([]);
    });
});
