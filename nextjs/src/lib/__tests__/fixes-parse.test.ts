/**
 * GUJI-597：lib/fixes 的解析与并组（原放在整册意见页的测试里，页并入讨论区后单列）。
 */
import { groupFixes, parsePublicFixes, cellCompare } from '@/lib/fixes';

const LIST = {
    book: '96mid1ogzk',
    volumes: {
        '002': [
            { kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'missing', old: '全總', new: '全書總', tv: '1.0.0', who: 'aaaaaa', ts: Date.UTC(2026, 9, 18) },
            { kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'missing', old: '全總', note: '漏「書」', tv: '1.0.0', who: 'bbbbbb', ts: Date.UTC(2026, 9, 19) },
            { kind: 'char', at: '10:2:1', old: '日', new: '曰', who: 'aaaaaa', ts: 1 },
            { kind: 'entity', at: '4:4:5', end: '4:4:6', old: '王弼', note: '不是人名', who: 'cccccc' },
            { kind: 'char', at: 'bad', who: 'x' },
            { kind: 'nope', at: '1:1:1', who: 'x' },
        ],
        '003': [{ kind: 'char', at: '100:7:-1', new: '世', who: 'dddddd' }],
    },
    threads: {
        '002': { 'span~3:1:5~3:1:6~missing': { agree: 3, disagree: 1, replies: [{ name: '甲', text: '原书确有「書」', ts: Date.UTC(2026, 9, 19) }] } },
    },
};

describe('lib/fixes', () => {
    it('解析：丢掉形状不对的；按处并组、数人数；按格位排（含抬头字 -1 格）', () => {
        const fixes = parsePublicFixes(LIST, '002');
        expect(fixes).toHaveLength(4);
        const groups = groupFixes(fixes);
        expect(groups.map((g) => `${g.kind}@${g.at}`)).toEqual(['span@3:1:5', 'entity@4:4:5', 'char@10:2:1']);
        expect(groups[0].people).toBe(2);
        expect(groups[0].items).toHaveLength(2);
        expect(parsePublicFixes(LIST, '003')[0].at).toBe('100:7:-1');
        expect(parsePublicFixes(LIST, '009')).toEqual([]);
        expect(parsePublicFixes(null, '002')).toEqual([]);
        expect(['2:1:1', '2:1:-1', '1:9:9'].sort(cellCompare)).toEqual(['1:9:9', '2:1:-1', '2:1:1']);
    });

    it('GUJI-737：说「是图形」的改字带 fig 与说明', () => {
        const list = { book: '96mid1ogzk', volumes: { '002': [{ kind: 'char', at: '5:2:1', old: '〇', new: '□', fig: 1, alt: '圈中一点', who: 'aaaaaa' }] } };
        expect(parsePublicFixes(list, '002')[0]).toMatchObject({ fig: true, alt: '圈中一点' });
    });
});
