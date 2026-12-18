import { isSingleChar, parseStackInput, parseStackKey, stackGroups, stackPosName } from '../stack-cell';
import { pageColOf, estimateBox } from '../proofing';

describe('叠格格键', () => {
    it('parseStackKey：只认 .1–.9 后缀，保留合审前缀与夹注子列', () => {
        expect(parseStackKey('27:7:5.1')).toEqual({ base: '27:7:5', n: 1 });
        expect(parseStackKey('27:7:5a.2')).toEqual({ base: '27:7:5a', n: 2 });
        expect(parseStackKey('27:7:6ba.3')).toEqual({ base: '27:7:6ba', n: 3 });
        expect(parseStackKey('vol02|27:7:5.2')).toEqual({ base: 'vol02|27:7:5', n: 2 });
        for (const a of ['27:7:5', '27:7:5.0', '27:7:5.10', '27:7:5.', '27:7:5.1a', '27:7:-1.1x', 'x']) expect(parseStackKey(a)).toBeNull();
    });

    it('页列解析与估框认叠格后缀，同整格一样', () => {
        expect(pageColOf('27:7:5.1')).toEqual([27, 7]);
        expect(pageColOf('vol02|27:7:5.2')).toEqual([27, 7]);
        expect(pageColOf('27:7:5.x')).toBeNull();
        const cord = { boxes: new Map<string, [number, number, number, number]>([['1:1:1', [0, 0, 10, 10]], ['1:1:3', [0, 20, 10, 10]]]) };
        expect(estimateBox('1:1:2.1', cord as never)).toEqual(estimateBox('1:1:2', cord as never));
    });
});

describe('stackGroups', () => {
    const cells = (...as: string[]) => as.map(a => ({ a }));
    it('同一格号下序号 1..k（k≥2）齐全才成组，按序号升序', () => {
        const g = stackGroups(cells('27:7:4', '27:7:5.2', '27:7:5.1', '27:7:6'));
        expect(g.map(x => x.map(c => c.a))).toEqual([['27:7:5.1', '27:7:5.2']]);
        expect(stackGroups(cells('27:7:5.1', '27:7:5.2', '27:7:5.3'))[0]).toHaveLength(3);
    });
    it('只有一项、缺 .1、序号不连续、重复的都不成组（页面照旧一格一卡）', () => {
        expect(stackGroups(cells('27:7:5.1'))).toEqual([]);
        expect(stackGroups(cells('27:7:5.2', '27:7:5.3'))).toEqual([]);
        expect(stackGroups(cells('27:7:5.1', '27:7:5.3'))).toEqual([]);
        expect(stackGroups(cells('27:7:5.1', '27:7:5.1'))).toEqual([]);
    });
    it('不同格号、不同册各自成组', () => {
        const g = stackGroups(cells('27:7:5.1', '28:1:2.1', '27:7:5.2', '28:1:2.2', 'v2|27:7:5.1', 'v2|27:7:5.2'));
        expect(g).toHaveLength(3);
    });
});

describe('parseStackInput', () => {
    it('一次写 n 个字，自上而下拆开；空白与顿号逗号不算字', () => {
        expect(parseStackInput('十五', 2)).toEqual({ chars: ['十', '五'] });
        expect(parseStackInput(' 十 五 ', 2)).toEqual({ chars: ['十', '五'] });
        expect(parseStackInput('十、五', 2)).toEqual({ chars: ['十', '五'] });
        expect(parseStackInput('九十九', 3)).toEqual({ chars: ['九', '十', '九'] });
    });
    it('BMP 外的字算一个；数目不对给说明', () => {
        expect(parseStackInput('十𠀀', 2)).toEqual({ chars: ['十', '𠀀'] });
        expect(parseStackInput('十', 2).error).toMatch(/叠了 2 个字.*写了 1 个/);
        expect(parseStackInput('十五五', 2).error).toMatch(/写了 3 个/);
        expect(parseStackInput('', 2).error).toMatch(/自上而下/);
        expect(parseStackInput('  ', 2).error).toMatch(/自上而下/);
    });
    it('控制符、零宽字符不是字', () => {
        expect(parseStackInput('十\u200b', 2).error).toMatch(/不是一个字/);
        expect(isSingleChar('十')).toBe(true);
        expect(isSingleChar('\u200b')).toBe(false);
        expect(isSingleChar('十五')).toBe(false);
    });
});

it('stackPosName', () => {
    expect(stackPosName(1, 2)).toBe('上');
    expect(stackPosName(2, 2)).toBe('下');
    expect(['上', '中', '下']).toEqual([1, 2, 3].map(n => stackPosName(n, 3)));
    expect(stackPosName(4, 4)).toBe('第 4');
});
