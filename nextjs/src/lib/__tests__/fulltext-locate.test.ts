/**
 * GUJI-163 F6 步 4：阅读页 ?ft=／?ftq= 解析（定位本身见 fulltext-plugin.test）。
 */
import { findHitInCells, parseFtParams, snippetContextBefore } from '../fulltext/fulltext-locate';

describe('parseFtParams', () => {
    it('正常：ft=<章>:<起>-<止> ＋ ftq', () => {
        expect(parseFtParams('?ft=001%3A3-8&ftq=%E5%AD%B8%E8%80%8C')).toEqual({ chapter: '001', start: 3, end: 8, q: '學而', ctx: '' });
    });
    it('复制时 & 变成 &amp; 的链接也认', () => {
        expect(parseFtParams('?ft=002%3A1055-1060&amp;ftq=%E5%AD%B8%E8%80%8C&amp;ftc=%E7%94%B2')).toEqual({ chapter: '002', start: 1055, end: 1060, q: '學而', ctx: '甲' });
    });
    it('无 ft：返回 null（阅读页行为不变）', () => {
        expect(parseFtParams('')).toBeNull();
        expect(parseFtParams('?foo=1')).toBeNull();
    });
    it.each(['abc', '001:3', '001:8-3', '001:-1-2', ':1-2', '001:1-2-3', '1234567:1-2', '001:99999999999-2'])('非法 ft=%s 返回 null', (v) => {
        expect(parseFtParams(`?ft=${encodeURIComponent(v)}`)).toBeNull();
    });
    it('ftq 过长截断、控制字符去掉；缺省为空串', () => {
        expect(parseFtParams('?ft=001:1-2')?.q).toBe('');
        const long = 'x'.repeat(500);
        expect(parseFtParams(`?ft=001:1-2&ftq=${long}`)?.q.length).toBe(100);
        expect(parseFtParams(`?ft=001:1-2&ftq=${encodeURIComponent('a\u0000b\nc')}`)?.q).toBe('abc');
    });
    it('ftq 原样保留尖括号（只当文本，由调用方用文本节点显示）', () => {
        expect(parseFtParams(`?ft=001:1-2&ftq=${encodeURIComponent('<img src=x onerror=alert(1)>')}`)?.q).toBe('<img src=x onerror=alert(1)>');
    });
});

describe('ftc 与逐字序列找命中', () => {
    it('parseFtParams 读 ftc：去空白与控制字符，最多 8 字', () => {
        expect(parseFtParams('?ft=001%3A3-8&ftq=x&ftc=%E7%94%B2%20%E4%B9%99')!.ctx).toBe('甲乙');
        expect(parseFtParams('?ft=001%3A3-8&ftq=x&ftc=' + encodeURIComponent('一二三四五六七八九十'))!.ctx).toBe('三四五六七八九十');
    });
    it('snippetContextBefore：取命中前几个字，去掉省略号、小注符号、标点与组字式', () => {
        expect(snippetContextBefore('…賢可與則以<mark>天下為公</mark>而')).toBe('賢可與則以');
        expect(snippetContextBefore('史册&gt;春秋大義，公天下<mark>天</mark>', 4)).toBe('大義公天下'.slice(1));
        expect(snippetContextBefore('甲:zi[亻爾]乙<mark>丙</mark>')).toBe('乙');
        expect(snippetContextBefore('<mark>丙</mark>')).toBe('');
    });
    it('findHitInCells：前文＋查询词优先；否则离起点最近；也试阅读器繁简写法', () => {
        const chars = Array.from('天下為公甲乙天下為公丙');
        expect(findHitInCells(chars, { q: '天下為公', ctx: '甲乙', start: 0 })).toEqual({ index: 6, length: 4 });
        expect(findHitInCells(chars, { q: '天下為公', ctx: '', start: 9 })).toEqual({ index: 6, length: 4 });
        expect(findHitInCells(chars, { q: '天下為公', ctx: '', start: 1 })).toEqual({ index: 0, length: 4 });
        const simp = Array.from('天下为公');
        expect(findHitInCells(simp, { q: '天下為公', ctx: '', start: 0 }, (x) => x.replace('為', '为'))).toEqual({ index: 0, length: 4 });
        expect(findHitInCells(chars, { q: '乎', ctx: '', start: 0 })).toBeNull();
        expect(findHitInCells(['𠀀', '甲'], { q: '甲', ctx: '𠀀', start: 0 })).toEqual({ index: 1, length: 1 });
    });
});
