'use client';

/**
 * 下载表单（A33 下载方案，sheldon 11-02 定；12-06 加「全書」）：选范围、格式、专名链接、字形，浏览器里当场生成 guji-markdown。
 * - 本冊：存成一个 .md；
 * - 全書：本版本目录里的每一册逐册生成（lib/export/download-all），打成 zip，有进度、可取消。
 * 宽屏放在工具条「下載」的小浮层里（DownloadChip，dense），窄屏放在设置抽屉的「下載」组里（触控目标 ≥44px）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConvert } from 'book-index-ui/common';
import {
    availableFormats, buildExport, saveText, FORMAT_LABEL, GLYPH_LABEL,
    type ExportChapter, type ExportFormat, type ExportGlyph,
} from '@/features/read/lib/export/download';
import { buildWholeBook, downloadableChapters, saveBlob } from '@/features/read/lib/export/download-all';

export interface DownloadTarget {
    id: string;
    versionKey: string;
    chapter: ExportChapter;
    bookTitle: string;
    versionLabel?: string;
    edition?: string;
    license?: string;
    dataVersion?: string;
}

export const FORMAT_NOTE: Record<ExportFormat, string> = {
    lines: '照原書一列一行，不加標點',
    punct: '標點、分段、標題，書名加書名號',
    entity: '再加專名號 /人名/',
};

export const GLYPH_NOTE: Record<ExportGlyph, string> = {
    original: '不改字',
    traditional: '異體字歸一',
    simplified: '歸一後轉簡',
};

export const GLYPHS: ExportGlyph[] = ['original', 'traditional', 'simplified'];
export const HINT = '古籍 Markdown（guji-format），文件開頭記書名與各項版本號；生僻字需裝相應字庫才顯示。';

type Scope = 'volume' | 'book';

/** 本版本可下载的各册（全書用）；取不到为 null，取到但只有一册也不出「全書」 */
function useBookChapters(storage: object, id: string, versionKey: string): ExportChapter[] | null {
    const [list, setList] = useState<ExportChapter[] | null>(null);
    useEffect(() => {
        let dead = false;
        const get = (storage as { getTextIndex?: (id: string, key: string) => Promise<unknown> }).getTextIndex;
        if (typeof get !== 'function') return;
        get.call(storage, id, versionKey).then((idx) => { if (!dead) setList(downloadableChapters(idx)); }, () => {});
        return () => { dead = true; };
    }, [storage, id, versionKey]);
    return list;
}

export default function DownloadPanel({ target, storage, dense = false, autoFocus = false, onBusyChange }: {
    target: DownloadTarget;
    storage: object;
    /** 浮层里的紧凑样式（宽屏）；缺省是抽屉里的大号样式（窄屏） */
    dense?: boolean;
    autoFocus?: boolean;
    /** 生成中／结束（外层浮层据此决定能不能收起） */
    onBusyChange?: (busy: boolean) => void;
}) {
    const { convert } = useConvert();
    const formats = availableFormats(target.chapter);
    const chapters = useBookChapters(storage, target.id, target.versionKey);
    const [scope, setScope] = useState<Scope>('volume');
    const [format, setFormat] = useState<ExportFormat>('punct');
    const [links, setLinks] = useState(true);
    const [glyph, setGlyph] = useState<ExportGlyph>('original');
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const abort = useRef<AbortController | null>(null);
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => () => { if (doneTimer.current) clearTimeout(doneTimer.current); abort.current?.abort(); }, []);
    useEffect(() => { if (autoFocus) root.current?.querySelector<HTMLInputElement>('input')?.focus(); }, [autoFocus]);
    const busyCb = useRef(onBusyChange);
    busyCb.current = onBusyChange;
    useEffect(() => { busyCb.current?.(busy); }, [busy]);
    const fmt = formats.includes(format) ? format : formats[formats.length - 1];
    const bookTotal = chapters && chapters.length > 1 ? chapters.length : 0;

    const flash = (msg: string, ms = 2000) => {
        setDone(msg);
        if (doneTimer.current) clearTimeout(doneTimer.current);
        doneTimer.current = setTimeout(() => setDone(null), ms);
    };

    const run = useCallback(async () => {
        if (!fmt) return;
        setBusy(true);
        setDone(null);
        setError(null);
        const pageUrl = typeof window !== 'undefined' ? window.location.origin + window.location.pathname : undefined;
        try {
            if (scope === 'book' && chapters && chapters.length > 1) {
                const ctl = new AbortController();
                abort.current = ctl;
                setProgress({ done: 0, total: chapters.length });
                const { chapter: _c, ...rest } = target; // eslint-disable-line @typescript-eslint/no-unused-vars
                const r = await buildWholeBook({ ...rest, chapters, format: fmt, links, glyph, pageUrl }, storage, { signal: ctl.signal, onProgress: setProgress });
                saveBlob(r.filename, r.blob);
                flash(r.skipped.length ? `已下載 ${r.count} 冊（${r.skipped.length} 冊跳過，見包內說明）` : `已下載 ${r.count} 冊 ✓`, 5000);
            } else {
                saveText(await buildExport({ ...target, format: fmt, links, glyph, pageUrl }, storage));
                flash('已下載 ✓');
            }
        } catch (e) {
            if ((e as { name?: string })?.name !== 'AbortError') setError(e instanceof Error ? e.message : String(e));
        } finally {
            abort.current = null;
            setProgress(null);
            setBusy(false);
        }
    }, [fmt, links, glyph, target, storage, scope, chapters]);

    if (!fmt) return null;

    const fs = dense ? 13 : 14;
    const row = dense
        ? { display: 'flex', gap: 6, alignItems: 'baseline', fontSize: fs, cursor: 'pointer' } as const
        : { display: 'flex', gap: 8, alignItems: 'center', minHeight: 44, fontSize: fs, cursor: 'pointer' } as const;
    const radio = (name: string, checked: boolean, onChange: () => void, label: string, note?: string, testid?: string) => (
        <label key={`${name}-${label}`} style={row}>
            <input type="radio" name={name} checked={checked} onChange={onChange} data-testid={testid} disabled={busy} />
            <span style={{ whiteSpace: 'nowrap' }}>{convert(label)}</span>
            {note && <span style={{ fontSize: 12, color: 'var(--color-ink-3, #888)' }}>{convert(note)}</span>}
        </label>
    );
    const head = (t: string) => <span style={{ display: 'block', marginTop: dense ? 8 : 4, marginBottom: dense ? 2 : 0, fontSize: 12, color: 'var(--color-ink-2, #666)' }}>{convert(t)}</span>;
    const btnStyle = {
        display: 'block', width: '100%', marginTop: dense ? 10 : 8, minHeight: dense ? undefined : 44, padding: dense ? '4px 0' : undefined,
        borderRadius: dense ? 4 : 6, fontSize: fs, cursor: busy ? 'wait' : 'pointer',
        border: '1px solid var(--color-tint-2, rgba(0,0,0,.2))', background: 'var(--color-tint, rgba(0,0,0,.04))', color: 'var(--color-ink, #222)',
    } as const;
    const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
    const label = busy
        ? (progress ? `生成中 ${progress.done}/${progress.total} 冊…` : '生成中…')
        : done ?? (scope === 'book' ? `下載全書 .zip（${bookTotal} 冊）` : bookTotal ? '下載本冊 .md' : '下載 .md');

    return (
        <div ref={root} data-testid="download-panel" style={{ display: 'block', whiteSpace: 'normal', lineHeight: dense ? 1.7 : 1.6 }}>
            {bookTotal > 0 && (
                <>
                    {head('範圍')}
                    {radio('kyg-dl-scope', scope === 'volume', () => setScope('volume'), '本冊', undefined, 'download-scope-volume')}
                    {radio('kyg-dl-scope', scope === 'book', () => setScope('book'), `全書（${bookTotal} 冊）`, '逐冊生成，打成 zip', 'download-scope-book')}
                </>
            )}
            {head('格式')}
            {formats.map((f) => radio('kyg-dl-fmt', fmt === f, () => setFormat(f), FORMAT_LABEL[f], FORMAT_NOTE[f], `download-fmt-${f}`))}
            {/* 只有专名本用得上；别的格式下置灰不隐藏，免得高度跳动 */}
            {formats.includes('entity') && (
                <label style={{ ...row, marginLeft: dense ? 20 : 22, cursor: fmt === 'entity' ? 'pointer' : 'default', opacity: fmt === 'entity' ? 1 : 0.45 }}>
                    <input type="checkbox" checked={links} disabled={fmt !== 'entity' || busy} onChange={(e) => setLinks(e.target.checked)} data-testid="download-links" />
                    <span>{convert('帶庫內鏈接')}</span>
                </label>
            )}
            {head('字形')}
            {GLYPHS.map((g) => radio('kyg-dl-glyph', glyph === g, () => setGlyph(g), GLYPH_LABEL[g], GLYPH_NOTE[g], `download-glyph-${g}`))}
            <button type="button" data-testid="download-go" aria-live="polite" disabled={busy} onClick={run} style={btnStyle}>
                {convert(label)}
            </button>
            {progress && (
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                    <span role="progressbar" aria-valuenow={progress.done} aria-valuemin={0} aria-valuemax={progress.total} data-testid="download-progress"
                        style={{ flex: 1, height: 4, borderRadius: 2, background: 'var(--color-tint-2, rgba(0,0,0,.1))', overflow: 'hidden' }}>
                        <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: 'var(--color-zhu, #9c3a2c)' }} />
                    </span>
                    <button type="button" data-testid="download-cancel" onClick={() => abort.current?.abort()}
                        style={{ border: 0, background: 'none', color: 'var(--color-ink-2, #666)', font: 'inherit', fontSize: 12, cursor: 'pointer', minHeight: dense ? undefined : 44 }}>
                        {convert('取消')}
                    </button>
                </span>
            )}
            {error && <span role="alert" style={{ display: 'block', marginTop: 6, fontSize: 12, color: '#b42318' }}>{convert('沒能生成：')}{error}</span>}
            <span
                title={dense ? convert(HINT) : undefined}
                data-testid="download-hint"
                style={dense ? {
                    display: 'block', marginTop: 12, paddingTop: 6, borderTop: '1px solid var(--color-tint-2, rgba(0,0,0,.08))',
                    fontSize: 11, lineHeight: 1.5, color: 'var(--color-ink-3, #888)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                } : { display: 'block', marginTop: 8, fontSize: 12, color: 'var(--color-ink-3, #888)' }}
            >
                {convert(HINT)}
            </span>
        </div>
    );
}
