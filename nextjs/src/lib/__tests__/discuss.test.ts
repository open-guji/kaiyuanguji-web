import { apiSearch, parseDiscuss, queryFromParams, queryToSearch, sourceOf, volKey, whereOf } from '../discuss';

describe('discuss', () => {
    it('来源分类与册号归一', () => {
        expect(sourceOf('human:reader', 'reader_report')).toBe('reader');
        expect(sourceOf('pipeline', 'vision_flagged')).toBe('ai');
        expect(sourceOf('pipeline', 'x')).toBe('machine');
        expect(volKey('004')).toBe('4');
        expect(volKey('vol000')).toBe('0');
        expect(whereOf('3:2:5a')).toBe('第 3 页 2 列 5 字');
    });
    it('解析列表：坏条目丢掉，候选走 cands/1', () => {
        const d = parseDiscuss({ success: true, total: 2, items: [
            { id: 'pi_000000000001', ver: 2, vol: '004', cell: '1:1:2', u: 7, state: 'open', src: 'human:reader', reason: 'reader_report', doc: { c: '己', cands: { v: 'cands/1', top: 2, list: [{ c: '已' }, { c: '巳' }] } } },
            { id: 5 },
        ], facets: { src: { reader: 1 }, cat: {}, vol: { '4': 2 } } });
        expect(d?.items).toHaveLength(1);
        expect(d?.items[0].source).toBe('reader');
        expect(d?.items[0].cands?.list.map((x) => x.c)).toEqual(['已', '巳']);
        expect(d?.facets.vol['4']).toBe(2);
        expect(parseDiscuss({ success: false })).toBeNull();
    });
    it('查询串往返与非法参数回默认', () => {
        const q = queryFromParams(new URLSearchParams('book=abcd1234&vol=004&src=ai&state=all&cat=x_y&q=曰'));
        expect(queryToSearch(q)).toBe('book=abcd1234&vol=004&src=ai&cat=x_y&q=%E6%9B%B0&state=all');
        const bad = queryFromParams(new URLSearchParams('book=!!&src=zz&state=zz'));
        expect(bad).toMatchObject({ book: '', src: 'all', state: 'open' });
        expect(apiSearch(q, 30)).toContain('offset=30');
    });
});

describe('老条目候选', () => {
    it('没有 cands/1 时由参校、AI、上下文、字形库、相似字拼出，同字合并来源', () => {
        const d = parseDiscuss({ items: [{ id: 'pi_000000000009', vol: '2', cell: '1:1:1', doc: {
            ref: { c: '夫' }, ctx: { c: '夫' }, lib_top: [{ c: '天' }, { c: '夫' }], alt: [{ c: '夭' }],
        } }] });
        const it = d!.items[0];
        expect(it.derived).toBe(true);
        expect(it.cands!.list.map((x) => x.c)).toEqual(['夫', '天', '夭']);
        expect(it.cands!.list[0].src).toEqual(['ref', 'ctx', 'lib']);
    });
});

describe('条目下的讨论', () => {
    it('解析 th：人数与回复，没有 th 就不带', () => {
        const d = parseDiscuss({ items: [
            { id: 'pi_000000000001', vol: '1', cell: '1:1:1', doc: {}, th: { agree: 2, disagree: 1, replies: [{ name: '甲', text: '己', ts: 4 }, { name: 1 }] } },
            { id: 'pi_000000000002', vol: '1', cell: '1:1:2', doc: {} },
        ] });
        expect(d!.items[0].th).toEqual({ agree: 2, disagree: 1, replies: [{ name: '甲', text: '己', ts: 4 }] });
        expect(d!.items[1].th).toBeUndefined();
    });
});
