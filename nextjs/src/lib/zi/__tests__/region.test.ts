import { regionFontCovers, unpackRanges } from '../region';

describe('地区字形：思源宋体覆盖判定', () => {
    it('基本区、扩 A 收；思源没收的扩 B 字不收', () => {
        expect(regionFontCovers('图')).toBe(true);
        expect(regionFontCovers('骨')).toBe(true);
        expect(regionFontCovers('㐀')).toBe(true);
        expect(regionFontCovers('\u{20000}')).toBe(false);
        expect(regionFontCovers('\u{2000B}')).toBe(true);
        expect(regionFontCovers('a')).toBe(false);
        expect(regionFontCovers('')).toBe(false);
    });

    it('解包：间隔与段长都是 36 进制', () => {
        expect(unpackRanges('a9s.3,1.0')).toEqual([[0x3400, 0x3403], [0x3405, 0x3405]]);
    });
});
