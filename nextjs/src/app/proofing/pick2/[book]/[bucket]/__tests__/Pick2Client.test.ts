import { cropRectHalf, parsePick2Rows, refOnLeft, sortPick2, type Pick2Row } from '../Pick2Client';

const row = (o: Partial<Pick2Row>): Pick2Row => ({ vol: '01', a: '1', u: 1, ref_c: '甲', ch_c: '乙', ...o });

describe('二选一卡', () => {
    test('parse 丢掉缺字段的行', () => {
        expect(parsePick2Rows([row({}), { vol: '01' }])?.length).toBe(1);
        expect(parsePick2Rows({})).toBeNull();
    });
    test('排序：类别→字对→册→u，缺类别排最后', () => {
        const s = sortPick2([row({ u: 3, cat: 'b', pair: 'x' }), row({ u: 2, cat: 'a', pair: 'z' }), row({ u: 1, cat: 'a', pair: 'y' }), row({ u: 9 })]);
        expect(s.map((r) => r.u)).toEqual([1, 2, 3, 9]);
    });
    test('左右顺序同一格稳定，且两种都会出现', () => {
        expect(refOnLeft('b', '01', 5)).toBe(refOnLeft('b', '01', 5));
        const set = new Set(Array.from({ length: 40 }, (_, i) => refOnLeft('b', '01', i)));
        expect(set.size).toBe(2);
    });
    test('裁框：高上下各外扩半格、宽左右各外扩 12%、不越界', () => {
        const [sx, sy, sw, sh] = cropRectHalf([10, 20, 30, 40], 100, 200, 400);
        expect([sx, sy, sw, sh].map((n) => Math.round(n * 100) / 100)).toEqual([12.8, 0, 74.4, 160]);
        const [, , , h2] = cropRectHalf([10, 90, 30, 40], 100, 200, 400);
        expect(h2).toBeLessThanOrEqual(400);
    });
});
