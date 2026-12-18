/**
 * @jest-environment node
 *
 * 阅读页「编辑正文」：编辑稿与原文比对，拆成改字意见（文本线）与标点意见（标点线）。
 */
import { alignChars, buildParas, diffChapter, diffPara, paraText, parseEdited, type EditCell, type EditPunct } from '../text-edit';

const cellsOf = (s: string, page = 1, col = 1): EditCell[] => Array.from(s).map((c, i) => ({ anchor: `${page}:${col}:${i + 1}`, char: c }));
const uOf = (a: string) => Number(a.split(':')[2]) + 100;

describe('buildParas', () => {
    it('分段符断段、标题符起段；点号按 before／after 放进字间', () => {
        const cells = cellsOf('卷一子曰學而時習之');
        const puncts: EditPunct[] = [
            { anchor: '1:1:1', mark: '#', kind: 'heading', pos: 'before' },
            { anchor: '1:1:2', mark: '\n\n', kind: 'break', pos: 'after' },
            { anchor: '1:1:4', mark: '：', kind: 'point', pos: 'after' },
            { anchor: '1:1:5', mark: '「', kind: 'point', pos: 'before' },
            { anchor: '1:1:9', mark: '」', kind: 'point', pos: 'after' },
        ];
        const paras = buildParas(cells, puncts);
        expect(paras).toHaveLength(2);
        expect(paras[0].heading).toBe(1);
        expect(paraText(paras[0])).toBe('卷一');
        expect(paraText(paras[1])).toBe('子曰：「學而時習之」');
    });

    it('夹注（格位带 a／b）用〔〕括起来', () => {
        const cells: EditCell[] = [
            { anchor: '1:1:1', char: '易' }, { anchor: '1:1:2a', char: '音' }, { anchor: '1:1:2b', char: '亦' }, { anchor: '1:1:3', char: '傳' },
        ];
        const [p] = buildParas(cells, [{ anchor: '1:1:2b', mark: '。', pos: 'after' }]);
        expect(paraText(p)).toBe('易〔音亦。〕傳');
    });
});

describe('parseEdited', () => {
    it('字与字间标点分开；空格不算；组字式与原有的多码点字整体认', () => {
        const orig: EditCell[] = [{ anchor: '1:1:1', char: '{{⿰虫斤}}' }];
        const r = parseEdited(' 甲，{{⿰虫斤}} 乙。\n丙', orig);
        expect(r.chars).toEqual(['甲', '{{⿰虫斤}}', '乙', '丙']);
        expect(r.gaps).toEqual(['', '，', '', '。\n', '']);
    });
});

describe('alignChars', () => {
    it('最长公共子序列对位', () => {
        const a = Array.from('子曰學而時習之');
        const b = Array.from('子曰學時時習之乎');
        const pairs = alignChars(a, b);
        expect(pairs.map(([i]) => a[i]).join('')).toBe('子曰學時習之');
    });
});

describe('diffPara', () => {
    const para = () => buildParas(cellsOf('子曰學而時習之不亦說乎'), [
        { anchor: '1:1:2', mark: '：', pos: 'after' },
        { anchor: '1:1:7', mark: '，', pos: 'after' },
        { anchor: '1:1:11', mark: '。', pos: 'after' },
    ])[0];

    it('没改：没有意见', () => {
        const p = para();
        expect(diffPara(p, paraText(p), 0, uOf)).toEqual([]);
    });

    it('改一个字 → kind=char，带格位与 u', () => {
        const items = diffPara(para(), '子曰：學而時習之，不亦悅乎。', 0, uOf);
        expect(items).toEqual([{ kind: 'char', para: 0, cell_id: '1:1:10', u: 110, old_char: '說', new_char: '悅' }]);
    });

    it('补字 → missing，记在前一个原字上（new_text＝前字＋补的字）', () => {
        const items = diffPara(para(), '子曰：學而時習之，不亦說樂乎。', 0, uOf);
        expect(items).toEqual([{ kind: 'span', para: 0, sub: 'missing', start: '1:1:10', end: '1:1:10', u_start: 110, u_end: 110, old_text: '說', new_text: '說樂' }]);
    });

    it('删字 → extra；调次序 → order；多字改 → wrong', () => {
        expect(diffPara(para(), '子曰：學時習之，不亦說乎。', 0, uOf)).toEqual([
            { kind: 'span', para: 0, sub: 'extra', start: '1:1:4', end: '1:1:4', u_start: 104, u_end: 104, old_text: '而', new_text: '' },
        ]);
        expect(diffPara(para(), '子曰：學而時習之，亦不說乎。', 0, uOf)[0]).toMatchObject({ sub: 'order', old_text: '不亦', new_text: '亦不' });
        expect(diffPara(para(), '子曰：學而時習之，豈不樂乎。', 0, uOf)[0]).toMatchObject({ sub: 'wrong', start: '1:1:8', end: '1:1:10', old_text: '不亦說', new_text: '豈不樂' });
    });

    it('只改标点 → 标点线（sub=punct），前后各带一个字', () => {
        const items = diffPara(para(), '子曰：學而時習之。不亦說乎？', 0, uOf);
        expect(items).toEqual([
            { kind: 'span', para: 0, sub: 'punct', start: '1:1:7', end: '1:1:8', u_start: 107, u_end: 108, old_text: '之，不', new_text: '之。不' },
            { kind: 'span', para: 0, sub: 'punct', start: '1:1:11', end: '1:1:11', u_start: 111, u_end: 111, old_text: '乎。', new_text: '乎？' },
        ]);
    });

    it('加标点、删标点', () => {
        expect(diffPara(para(), '子曰：學而時習之，不亦說乎', 0, uOf)).toEqual([
            expect.objectContaining({ sub: 'punct', old_text: '乎。', new_text: '乎' }),
        ]);
        expect(diffPara(para(), '子曰：學而，時習之，不亦說乎。', 0, uOf)).toEqual([
            expect.objectContaining({ sub: 'punct', start: '1:1:4', end: '1:1:5', old_text: '而時', new_text: '而，時' }),
        ]);
    });

    it('同一处又改字又改标点：两条线各一条', () => {
        const items = diffPara(para(), '子曰：學而時習之。豈不亦說乎。', 0, uOf);
        expect(items.map((x) => (x.kind === 'span' ? x.sub : x.kind)).sort()).toEqual(['missing', 'punct']);
        expect(items.find((x) => x.kind === 'span' && x.sub === 'punct')).toMatchObject({ old_text: '之，不', new_text: '之。豈不' });
    });

    it('段内换行 → 另起一段（sub=para，记号 ¶）', () => {
        const items = diffPara(para(), '子曰：學而時習之，\n不亦說乎。', 0, uOf);
        expect(items).toEqual([expect.objectContaining({ sub: 'para', old_text: '之，不', new_text: '之，¶不' })]);
    });

    it('夹注括号挪了 → sub=note', () => {
        const cells: EditCell[] = [
            { anchor: '1:1:1', char: '易' }, { anchor: '1:1:2a', char: '音' }, { anchor: '1:1:2b', char: '亦' }, { anchor: '1:1:3', char: '傳' },
        ];
        const [p] = buildParas(cells, []);
        expect(paraText(p)).toBe('易〔音亦〕傳');
        const items = diffPara(p, '易〔音亦傳〕', 0, () => undefined);
        // 括号只挪了一个字的位置：并成一处
        expect(items.map((x) => (x.kind === 'span' ? x.sub : x.kind))).toEqual(['note']);
    });

    it('删一对书名号《》：隔着几个字也并成一处（一句话里的标点改动合并）', () => {
        const cells = [...'子曰學而時習之'].map((c, i) => ({ anchor: `1:1:${i + 1}`, char: c }));
        const puncts = [{ anchor: '1:1:2', mark: '《', pos: 'before' as const }, { anchor: '1:1:6', mark: '》', pos: 'after' as const }];
        const [p] = buildParas(cells, puncts);
        expect(paraText(p)).toBe('子《曰學而時習》之');
        const items = diffPara(p, '子曰學而時習之', 0, () => undefined);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ kind: 'span', sub: 'punct', old_text: '子《曰學而時習》之', new_text: '子曰學而時習之' });
    });

    it('两处标点改动隔着句号：不并', () => {
        const cells = [...'子曰學而時習之'].map((c, i) => ({ anchor: `1:1:${i + 1}`, char: c }));
        const puncts = [{ anchor: '1:1:2', mark: '，', pos: 'after' as const }, { anchor: '1:1:4', mark: '。', pos: 'after' as const }, { anchor: '1:1:7', mark: '，', pos: 'after' as const }];
        const [p] = buildParas(cells, puncts);
        const items = diffPara(p, '子曰學而時習之。', 0, () => undefined);
        expect(items.length).toBeGreaterThan(1);
    });

    it('段首补字记在首字上；同一个字前后都补，并成一条', () => {
        const [p] = buildParas(cellsOf('之'), []);
        expect(diffPara(p, '甲之乙', 0, uOf)).toEqual([
            { kind: 'span', para: 0, sub: 'missing', start: '1:1:1', end: '1:1:1', u_start: 101, u_end: 101, old_text: '之', new_text: '甲之乙' },
        ]);
    });

    it('整段删光 → 一条 extra', () => {
        const items = diffPara(para(), '', 0, uOf);
        expect(items.find((x) => x.kind === 'span' && x.sub === 'extra')).toMatchObject({ start: '1:1:1', end: '1:1:11', old_text: '子曰學而時習之不亦說乎', new_text: '' });
    });
});

describe('diffChapter', () => {
    it('只比动过的段，段号带上', () => {
        const paras = buildParas(cellsOf('甲乙丙丁'), [{ anchor: '1:1:2', mark: '\n\n', kind: 'break' }]);
        expect(paras.map(paraText)).toEqual(['甲乙', '丙丁']);
        const items = diffChapter(paras, new Map([[0, '甲乙'], [1, '丙戊']]), uOf);
        expect(items).toEqual([{ kind: 'char', para: 1, cell_id: '1:1:4', u: 104, old_char: '丁', new_char: '戊' }]);
    });
});

describe('叠格（char v0.8）', () => {
  it('叠格格号的格序：同格号的叠格按 .1、.2 排，夹注格带 .n 仍算夹注格', async () => {
    const m = await import('../fixes');
    expect(['27:7:6', '27:7:5.2', '27:7:5.1', '27:7:5'].sort(m.cellCompare)).toEqual(['27:7:5', '27:7:5.1', '27:7:5.2', '27:7:6']);
    expect(['27:7:5b.1', '27:7:5a.2', '27:7:5a.1'].sort(m.cellCompare)).toEqual(['27:7:5a.1', '27:7:5a.2', '27:7:5b.1']);
  });
});
