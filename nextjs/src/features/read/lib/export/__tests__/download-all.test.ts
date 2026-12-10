/**
 * @jest-environment node
 *
 * buildWholeBook：逐册按同一格式生成、按目录顺序打成 zip；缺层或取数失败的册跳过并写进「說明.txt」；可取消。
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { strFromU8, unzipSync } from 'fflate';
import { buildWholeBook, downloadableChapters, wholeBookFilename } from '../download-all';
import type { ExportChapter } from '../download';

const fx = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'v020.json'), 'utf-8'));
const vol = (file: string, o: Partial<ExportChapter> = {}): ExportChapter => ({
    file, title: `第${file}冊`, char_file: `${file}.char.json`, reader_char_file: `${file}.char.reader.json`,
    punct_file: `${file}.punct.json`, reader_punct_file: `${file}.punct.reader.json`, entity_file: `${file}.entity.json`,
    text_version: '0.3.1', punct_version: '0.1.0', entity_version: '0.4.12', ...o,
});

function storage(fail: string[] = []) {
    return {
        getTextFile: async (_id: string, _key: string, file: string) => {
            if (fail.some((f) => file.startsWith(f))) throw new Error('404');
            if (file.endsWith('.char.reader.json')) return fx.char;
            if (file.endsWith('.punct.reader.json')) return fx.punct;
            if (file.endsWith('.entity.json')) return fx.entity;
            return null;
        },
    };
}
const blobBytes = async (b: Blob) => new Uint8Array(await new Response(b).arrayBuffer());
const base = { id: '96mid1ogzk', versionKey: 'default', bookTitle: '欽定四庫全書總目', versionLabel: '開源古籍自校本', license: 'CC BY-SA 4.0', links: false } as const;

describe('下载全书', () => {
    it('downloadableChapters：只留有字层的册', () => {
        expect(downloadableChapters({ chapters: [vol('001'), { file: '002' }, vol('003')] }).map((c) => c.file)).toEqual(['001', '003']);
        expect(downloadableChapters(null)).toEqual([]);
    });

    it('按目录顺序、文件名带序号打进 zip，进度从 1 数到总册数', async () => {
        const seen: number[] = [];
        const r = await buildWholeBook({ ...base, chapters: [vol('001'), vol('002'), vol('003')], format: 'punct', glyph: 'original' }, storage(), { onProgress: (p) => seen.push(p.done) });
        expect(r.count).toBe(3);
        expect(r.skipped).toEqual([]);
        expect(seen.sort()).toEqual([1, 2, 3]);
        expect(r.filename).toBe('欽定四庫全書總目-開源古籍自校本-全3冊-標點本.zip');
        const files = unzipSync(await blobBytes(r.blob));
        expect(Object.keys(files)).toEqual(['1-欽定四庫全書總目-第001冊-標點本.md', '2-欽定四庫全書總目-第002冊-標點本.md', '3-欽定四庫全書總目-第003冊-標點本.md']);
        expect(strFromU8(files['2-欽定四庫全書總目-第002冊-標點本.md'])).toContain('chapter: "002"');
    });

    it('缺专名层、取数失败的册跳过，写进說明.txt', async () => {
        const r = await buildWholeBook(
            { ...base, chapters: [vol('001'), vol('002', { entity_file: undefined }), vol('003')], format: 'entity', glyph: 'original' },
            storage(['003.']),
        );
        expect(r.count).toBe(1);
        expect(r.skipped.map((s) => s.file)).toEqual(['002', '003']);
        const files = unzipSync(await blobBytes(r.blob));
        expect(strFromU8(files['說明.txt'])).toContain('002');
    });

    it('取消：抛 AbortError，不出文件', async () => {
        const ctl = new AbortController();
        const p = buildWholeBook({ ...base, chapters: [vol('001'), vol('002'), vol('003'), vol('004')], format: 'lines', glyph: 'original' }, storage(), {
            concurrency: 1, signal: ctl.signal, onProgress: (x) => { if (x.done === 1) ctl.abort(); },
        });
        await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('文件名：简体／通行繁体写进去，原书字形不写', () => {
        expect(wholeBookFilename({ bookTitle: '史記', total: 130, format: 'lines', glyph: 'simplified' })).toBe('史記-全130冊-分行本-簡體.zip');
    });
});
