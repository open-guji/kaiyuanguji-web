import { describe, it, expect, beforeEach } from '@jest/globals';
import { exemplarUrl, getUcharList, lookupAlias, resetZiCache, type ZiIndex } from '../data';
import { isForeignPua, isPrivateUse, looksLikeIds, placeholderText, ucharZone } from '../pua';

describe('私用区码位', () => {
    it('本标准两个区在第 16 平面；第 15 平面、基本平面私用区是外来码', () => {
        expect(ucharZone(0x100000)).toBe('formal');
        expect(ucharZone(0x10bfff)).toBe('formal');
        expect(ucharZone(0x10c000)).toBe('draft');
        expect(ucharZone(0xf102e)).toBeNull();
        expect(isForeignPua(0xf102e)).toBe(true);
        expect(isForeignPua(0xe7b8)).toBe(true);
        expect(isForeignPua(0x10c000)).toBe(false);
        expect(isPrivateUse(0x6b77)).toBe(false);
    });
    it('占位框写码位末四位；IDS 输入认得出', () => {
        expect(placeholderText(0x10c000)).toBe('C000');
        expect(looksLikeIds('⿰玉旦')).toBe(true);
        expect(looksLikeIds('歷')).toBe(false);
    });
});

describe('别名表、码表、刻例图', () => {
    beforeEach(() => resetZiCache());
    const ix = {
        format: 1, version: 'v', release: '', blocks: {}, sources: [], chars: 1,
        files: { 'x:pua': 'x/pua.aaaaaaaaaaaa.json', 'u:list': 'u/list.bbbbbbbbbbbb.json' },
        exemplars: { ['7'.repeat(64)]: `e/${'7'.repeat(64)}.png` },
    } as ZiIndex;
    const data: Record<string, unknown> = {
        'B/x/pua.aaaaaaaaaaaa.json': { '\u{F102E}': [['local:zibiao', '⿰⿱上示欠', '款']] },
        'B/u/list.bbbbbbbbbbbb.json': [['\u{10C000}', 'draft', 'draft', '⿰玉旦', '']],
    };
    const fetcher = async (url: string) => ({ ok: data[url] !== undefined, status: data[url] ? 200 : 404, json: async () => data[url] } as Response);

    it('外来码查到正字；没有的给空', async () => {
        expect(await lookupAlias(ix, '\u{F102E}', 'B', fetcher)).toEqual([['local:zibiao', '⿰⿱上示欠', '款']]);
        expect(await lookupAlias(ix, '\u{F0001}', 'B', fetcher)).toEqual([]);
    });
    it('码表与刻例图地址', async () => {
        expect((await getUcharList(ix, 'B', fetcher))[0][3]).toBe('⿰玉旦');
        expect(exemplarUrl(ix, '7'.repeat(64), 'B')).toBe(`B/e/${'7'.repeat(64)}.png`);
        expect(exemplarUrl(ix, '8'.repeat(64), 'B')).toBeNull();
        expect(exemplarUrl(ix, undefined, 'B')).toBeNull();
    });
});
