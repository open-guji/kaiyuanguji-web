/**
 * 「下载全书」：本版本目录里每一册都按同一格式、同一字形各生成一份 .md（逐册走 buildExport，与「下载本冊」同一套规则），
 * 打成一个 zip。全在浏览器里做，不预生成、不缓存生成物（同 A33 下载方案）。
 *
 * - 并发取数（缺省 3 册同时），按目录顺序放进 zip，文件名前补序号，解压后顺序与目录一致；
 * - 某册没有所选格式（没有字、标点或专名层）或取数失败：跳过，写进 zip 里的「說明.txt」；
 * - 可以中途取消（AbortSignal），已生成的丢弃。
 */
import { availableFormats, buildExport, type ExportChapter, type ExportFormat, type ExportGlyph, type ExportRequest } from './download';
import { FORMAT_LABEL, GLYPH_LABEL } from 'book-text-util';

export interface WholeBookRequest extends Omit<ExportRequest, 'chapter'> {
    /** 版本目录里的各册（阅读顺序） */
    chapters: ExportChapter[];
}

export interface WholeBookProgress {
    done: number;
    total: number;
}

export interface WholeBookResult {
    filename: string;
    blob: Blob;
    /** 实际打进去的册数 */
    count: number;
    /** 跳过的册：册号＋原因 */
    skipped: { file: string; reason: string }[];
}

/** 版本目录 → 能下载的册（有字层）；没有可下载的册返回空数组 */
export function downloadableChapters(index: unknown): ExportChapter[] {
    const chapters = (index as { chapters?: unknown } | null | undefined)?.chapters;
    if (!Array.isArray(chapters)) return [];
    return (chapters as ExportChapter[]).filter((c) => c && availableFormats(c).length > 0);
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '_');

/** zip 文件名：书名-版本-全N冊-格式-字形.zip（原书字形不写） */
export function wholeBookFilename(o: { bookTitle: string; versionLabel?: string; total: number; format: ExportFormat; glyph: ExportGlyph }): string {
    const parts = [o.bookTitle, o.versionLabel, `全${o.total}冊`, FORMAT_LABEL[o.format], o.glyph === 'original' ? '' : GLYPH_LABEL[o.glyph]];
    return `${safe(parts.filter(Boolean).join('-'))}.zip`;
}

export async function buildWholeBook(
    req: WholeBookRequest,
    storage: object,
    opts: { concurrency?: number; signal?: AbortSignal; onProgress?: (p: WholeBookProgress) => void } = {},
): Promise<WholeBookResult> {
    const { chapters, ...rest } = req;
    const total = chapters.length;
    const out: ({ filename: string; text: string } | null)[] = new Array(total).fill(null);
    const skipped: { file: string; reason: string }[] = [];
    let next = 0;
    let done = 0;
    const aborted = () => opts.signal?.aborted;
    const worker = async () => {
        while (!aborted()) {
            const i = next++;
            if (i >= total) return;
            const ch = chapters[i];
            const label = String(ch.file ?? i + 1);
            if (!availableFormats(ch).includes(req.format)) {
                skipped.push({ file: label, reason: `本冊沒有${FORMAT_LABEL[req.format]}所需的數據` });
            } else {
                try {
                    out[i] = await buildExport({ ...rest, chapter: ch }, storage);
                } catch (e) {
                    skipped.push({ file: label, reason: `取數失敗：${e instanceof Error ? e.message : String(e)}` });
                }
            }
            done++;
            opts.onProgress?.({ done, total });
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, total)) }, worker));
    if (aborted()) throw new DOMException('已取消', 'AbortError');

    const width = String(total).length;
    const files: Record<string, Uint8Array> = {};
    const { strToU8, zipSync } = await import('fflate');
    let count = 0;
    out.forEach((r, i) => {
        if (!r) return;
        files[`${String(i + 1).padStart(width, '0')}-${r.filename}`] = strToU8(r.text);
        count++;
    });
    if (skipped.length) {
        skipped.sort((a, b) => a.file.localeCompare(b.file, 'en', { numeric: true }));
        const note = ['以下各冊沒有打進本包：', ...skipped.map((s) => `- ${s.file}：${s.reason}`), ''].join('\n');
        files['說明.txt'] = strToU8(note);
    }
    const data = zipSync(files, { level: 6 });
    return {
        filename: wholeBookFilename({ bookTitle: req.bookTitle, versionLabel: req.versionLabel, total: count, format: req.format, glyph: req.glyph }),
        blob: new Blob([data as BlobPart], { type: 'application/zip' }),
        count,
        skipped,
    };
}

/** 浏览器里存文件 */
export function saveBlob(filename: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
