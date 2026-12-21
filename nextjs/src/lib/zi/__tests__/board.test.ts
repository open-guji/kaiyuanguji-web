import { describe, it, expect } from '@jest/globals';
import { bookTree, blockShardKeys, formatView, irgSets, parseView, viewSearch, viewTitle } from '../board';
import type { ZiIndex } from '../data';

const index = {
    srcnames: { G0: ['GB/T 2312', 'ch_ma', 'proposal'], G1: ['GB/T 12345', 'ch_ma', 'proposal'], G10: ['x', 'ch_ma', 'proposal'], T13: ['CNS 十三區', 'ch_tw', 'proposal'] },
    books: { G0: 6763, G1: 6866, G10: 9, T13: 3203, WS2021: 100, WS2015: 80 },
    files: { 'c:4e': 'a', 'c:4f': 'b', 'c:9f': 'c', 'c:34': 'd', 'c:f9': 'e', 'c:2f8': 'f', 'p:4e': 'x', 'k:wb-a': 'y' },
} as unknown as ZiIndex;

describe('視圖地址', () => {
    it('解析與還原', () => {
        expect(parseView('book:G0')).toEqual({ kind: 'book', key: 'G0' });
        expect(parseView('q:日月')).toEqual({ kind: 'q', key: '日月' });
        expect(parseView('home')).toEqual({ kind: 'home', key: '' });
        expect(parseView('bogus')).toBeNull();
        expect(parseView('book:')).toBeNull();
        expect(formatView({ kind: 'irg', key: 'WS2021' })).toBe('irg:WS2021');
    });
    it('簡介頁不寫地址；字表 G0 要寫（/zi 本身是簡介頁）', () => {
        expect(viewSearch({ kind: 'home', key: '' }, '')).toBe('');
        expect(viewSearch({ kind: 'book', key: 'G0' }, '')).toBe('?v=book%3AG0');
        expect(viewSearch({ kind: 'book', key: 'G0' }, '歷')).toBe('?v=book%3AG0&c=%E6%AD%B7');
        expect(viewSearch(null, '歷')).toBe('?c=%E6%AD%B7');
    });
});

describe('來源樹', () => {
    it('地區 → 類別 → 來源，按 G0、G1、G10 的自然序；WS 不在樹裏', () => {
        const t = bookTree(index);
        expect(t.map((r) => r.label)).toEqual(['中國大陸', '中國臺灣']);
        expect(t[0].cats[0].label).toBe('提案');
        expect(t[0].cats[0].books.map((b) => b.key)).toEqual(['G0', 'G1', 'G10']);
        expect(t[0].count).toBe(3);
    });
    it('檢索：按代號、名稱、地區', () => {
        expect(bookTree(index, 'cns')[0].cats[0].books.map((b) => b.key)).toEqual(['T13']);
        expect(bookTree(index, '大陸')).toHaveLength(1);
        expect(bookTree(index, 'zzz')).toEqual([]);
    });
    it('IRG 各輪', () => expect(irgSets(index).map((b) => b.key)).toEqual(['WS2015', 'WS2021']));
});

describe('區的分片', () => {
    it('基本區 4E00–9FFF 讀 c:4e…c:9f，按碼位序', () => expect(blockShardKeys(index, 'URO')).toEqual(['c:4e', 'c:4f', 'c:9f']));
    it('兼容區兩段', () => expect(blockShardKeys(index, 'compat')).toEqual(['c:f9', 'c:2f8']));
    it('標題', () => {
        expect(viewTitle({ kind: 'block', key: 'A' }, index).sub).toBe('U+3400–U+4DBF');
        expect(viewTitle({ kind: 'book', key: 'G0' }, index).sub).toBe('GB/T 2312');
    });
});
