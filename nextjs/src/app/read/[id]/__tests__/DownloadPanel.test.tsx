/**
 * 手机上「阅读设置」抽屉里的「下载本冊」面板（A41）：内联、无浮层，行为同 DownloadChip。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('book-index-ui', () => ({ useConvert: () => ({ convert: (s: string) => s }) }));
const buildExport = jest.fn(async () => ({ filename: 'a.md', text: 'x' }));
const saveText = jest.fn();
jest.mock('@/features/read/lib/export/download', () => ({
    ...jest.requireActual('@/features/read/lib/export/download'),
    buildExport: (...a: unknown[]) => (buildExport as (...x: unknown[]) => unknown)(...a),
    saveText: (...a: unknown[]) => saveText(...a),
}));

const buildWholeBook = jest.fn(async (_req: unknown, _s: unknown, o: { onProgress?: (p: { done: number; total: number }) => void }) => {
    o.onProgress?.({ done: 1, total: 2 });
    return { filename: 'all.zip', blob: new Blob(['z']), count: 2, skipped: [] };
});
const saveBlob = jest.fn();
jest.mock('@/features/read/lib/export/download-all', () => ({
    ...jest.requireActual('@/features/read/lib/export/download-all'),
    buildWholeBook: (...a: unknown[]) => (buildWholeBook as (...x: unknown[]) => unknown)(...a),
    saveBlob: (...a: unknown[]) => saveBlob(...a),
}));

import DownloadPanel from '../DownloadPanel';

const target = {
    id: '96mid1ogzk', versionKey: 'default', bookTitle: '欽定四庫全書總目',
    chapter: { file: '020', char_file: '020.char.json', punct_file: '020.punct.json', entity_file: '020.entity.json', text_version: '0.6.0' },
};

describe('DownloadPanel', () => {
    beforeEach(() => { buildExport.mockClear(); saveText.mockClear(); });

    it('直接铺开选项（不用先点开），按所选格式与字形生成并保存', async () => {
        render(<DownloadPanel target={target} storage={{}} />);
        fireEvent.click(screen.getByTestId('download-fmt-entity'));
        fireEvent.click(screen.getByTestId('download-glyph-simplified'));
        fireEvent.click(screen.getByTestId('download-go'));
        await waitFor(() => expect(saveText).toHaveBeenCalledTimes(1));
        expect(buildExport.mock.calls[0][0]).toMatchObject({ format: 'entity', glyph: 'simplified', links: true });
        expect(screen.getByTestId('download-go').textContent).toContain('已下載');
    });

    it('「带库内链接」只在专名本可选，别的格式置灰不隐藏', () => {
        render(<DownloadPanel target={target} storage={{}} />);
        expect((screen.getByTestId('download-links') as HTMLInputElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('download-fmt-entity'));
        expect((screen.getByTestId('download-links') as HTMLInputElement).disabled).toBe(false);
    });

    it('全書：版本目录有多册时出「範圍」，选全書按所选格式逐册打 zip 存下', async () => {
        const ch = (f: string) => ({ file: f, char_file: `${f}.char.json`, punct_file: `${f}.punct.json` });
        const storage = { getTextIndex: jest.fn(async () => ({ chapters: [ch('001'), ch('002'), { file: '003' }] })) };
        render(<DownloadPanel target={target} storage={storage} />);
        const book = await screen.findByTestId('download-scope-book');
        expect(book.closest('label')!.textContent).toContain('全書（2 冊）');
        expect(screen.getByTestId('download-go').textContent).toBe('下載本冊 .md');
        fireEvent.click(book);
        expect(screen.getByTestId('download-go').textContent).toBe('下載全書 .zip（2 冊）');
        fireEvent.click(screen.getByTestId('download-go'));
        await waitFor(() => expect(saveBlob).toHaveBeenCalledWith('all.zip', expect.any(Blob)));
        const req = (buildWholeBook.mock.calls[0] as unknown[])[0] as { chapters: { file: string }[]; format: string };
        expect(req.chapters.map((c) => c.file)).toEqual(['001', '002']);
        expect(req.format).toBe('punct');
        expect(saveText).not.toHaveBeenCalled();
        expect(screen.getByTestId('download-go').textContent).toContain('已下載 2 冊');
    });

    it('只有一册（或取不到目录）：不出「範圍」', async () => {
        render(<DownloadPanel target={target} storage={{ getTextIndex: async () => ({ chapters: [target.chapter] }) }} />);
        await waitFor(() => expect(screen.queryByTestId('download-scope-book')).toBeNull());
        expect(screen.getByTestId('download-go').textContent).toBe('下載 .md');
    });

    it('章条目没声明任何可导出层时整块不出', () => {
        const { container } = render(<DownloadPanel target={{ ...target, chapter: { file: '020' } }} storage={{}} />);
        expect(container.firstChild).toBeNull();
    });
});
