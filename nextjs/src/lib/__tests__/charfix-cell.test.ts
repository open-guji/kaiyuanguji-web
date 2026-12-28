import { CELL_RE, cellWhere } from '../charfix';

describe('表格格位（guji-format spec/12：列号 7 位）', () => {
    it('格位正则收 7 位列号，8 位不收', () => {
        expect(CELL_RE.test('111:1010101:4')).toBe(true);
        expect(CELL_RE.test('9:12:-1')).toBe(true);
        expect(CELL_RE.test('111:10101011:4')).toBe(false);
    });
    it('说给人听时拆成竖栏-横栏与格内列；普通列照旧', () => {
        expect(cellWhere('111:1030201:4')).toEqual({ page: '111', col: '表格 3-2 第 1', slot: '4' });
        expect(cellWhere('9:12:3a')).toEqual({ page: '9', col: '12', slot: '3' });
    });
});
