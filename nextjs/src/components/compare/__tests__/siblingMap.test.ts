import { withSiblingChapterMap } from '../useCompare';

const idx: Record<string, { chapters: { file: string; n: number; title: string }[] }> = {
    default: { chapters: [{ file: '01', n: 1, title: '卷首' }, { file: '02', n: 2, title: '易類' }] },
    'wyg-cd': { chapters: [{ file: '001', n: 1, title: '卷首' }, { file: '002', n: 2, title: '易類' }] },
};

function make() {
    const getChapter = jest.fn(async (_id: string, key: string, ch: string) => ({ md: `${key}/${ch}` }));
    const transport = { getChapter, getTextIndex: async (_id: string, key: string) => idx[key] } as never;
    return { getChapter, t: withSiblingChapterMap(transport, 'b', 'default') as unknown as { getChapter: typeof getChapter } };
}

describe('withSiblingChapterMap', () => {
    it('同书对照本章名不同时按章序号换成对照本自己的 file', async () => {
        const { t, getChapter } = make();
        await t.getChapter('b', 'wyg-cd', '02');
        expect(getChapter).toHaveBeenLastCalledWith('b', 'wyg-cd', '002', undefined);
    });
    it('底本自己、别的作品、对照本已有同名文件时原样放行', async () => {
        const { t, getChapter } = make();
        await t.getChapter('b', 'default', '02');
        expect(getChapter).toHaveBeenLastCalledWith('b', 'default', '02', undefined);
        await t.getChapter('other', 'wikisource', '02');
        expect(getChapter).toHaveBeenLastCalledWith('other', 'wikisource', '02', undefined);
        await t.getChapter('b', 'wyg-cd', '002');
        expect(getChapter).toHaveBeenLastCalledWith('b', 'wyg-cd', '002', undefined);
    });
});
