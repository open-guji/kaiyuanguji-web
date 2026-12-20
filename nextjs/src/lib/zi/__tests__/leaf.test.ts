import { describe, it, expect } from '@jest/globals';
import { parseLeafRows, querySequence, searchLeaf } from '../leaf';

// 取自 2026.12.6 版 d/leaf（節選）
const T = parseLeafRows([
    '明\t日月', '昍\t日日', '晶\t日日日', '林\t木木', '森\t木木木', '歷\t厂禾禾止', '曆\t厂禾禾日',
    '休\t\t亻木', '咻\t口休', '串\t丨吕', '吕\t口口', 'Z5\t日月丨',
]);

describe('拆分樹檢索', () => {
    it('日月 → 明（正好）在前，含日月的未收字在後', () => {
        const { hits } = searchLeaf(T, ['日', '月']);
        expect(hits.map((h) => h.key)).toEqual(['明', 'Z5']);
        expect(hits.map((h) => h.extra)).toEqual([0, 1]);
    });
    it('按個數：木 → 林、森、休（一層部件亻木）；木木 → 林、森', () => {
        expect(searchLeaf(T, ['木']).hits.map((h) => h.key)).toEqual(['木', '休', '林', '森']);
        expect(searchLeaf(T, ['木', '木']).hits.map((h) => h.key)).toEqual(['林', '森']);
    });
    it('複合部件展開：輸入明 ≈ 日月；基本部件原樣', () => {
        expect(querySequence(T, ['明'])).toEqual(['日', '月']);
        expect(querySequence(T, ['木'])).toEqual(['木']);
        expect(searchLeaf(T, ['明']).hits[0].key).toBe('明');
    });
    it('亻木 → 休；多出的原子越少越靠前', () => {
        expect(searchLeaf(T, ['亻', '木']).hits[0]).toEqual({ key: '休', extra: 0 });
    });
    it('粒度表裏的原子（休）當部件：咻 含 口 休', () => {
        expect(searchLeaf(T, ['口', '休']).hits[0].key).toBe('咻');
    });
    it('沒有結構的字就是它自己的原子', () => {
        expect(searchLeaf(T, ['丨']).hits.map((h) => h.key)).toEqual(expect.arrayContaining(['串', 'Z5']));
    });
    it('空輸入、無結果', () => {
        expect(searchLeaf(T, []).hits).toEqual([]);
        expect(searchLeaf(T, ['龍']).hits.map((h) => h.key)).toEqual(['龍']);
    });
});
