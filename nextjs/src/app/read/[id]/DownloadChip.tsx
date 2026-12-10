'use client';

/**
 * 阅读器书名栏里的「下载本冊」（A33 下载方案，sheldon 11-02 定）：点开一个小浮层，选格式、专名链接、字形，
 * 浏览器里当场生成 guji-markdown 存成 .md（lib/export/）。只给本项目自做的 original 版本（有 char 的章）出。
 * 开合方式同 TextVersionChip。浮层用 portal 挂到 body：书名栏的祖先有 backdrop-filter 之类，
 * position: fixed 会以它为参照、整体下移（实测偏一百多像素）；挂到 body 也就不受书名栏 <p> 只能放行内元素的限制。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useConvert } from 'book-index-ui/common';
import { availableFormats } from '@/features/read/lib/export/download';
import DownloadPanel, { type DownloadTarget } from './DownloadPanel';

export { FORMAT_NOTE, GLYPH_NOTE, GLYPHS, HINT } from './DownloadPanel';
export type { DownloadTarget } from './DownloadPanel';

export default function DownloadChip({ target, storage, variant = 'chip' }: { target: DownloadTarget; storage: object; variant?: 'chip' | 'tool' }) {
    const { convert } = useConvert();
    const formats = availableFormats(target.chapter);
    const btn = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const pop = useRef<HTMLSpanElement>(null);
    // 全書生成中不收起浮层（收起会卸掉表单、中止生成）
    const busy = useRef(false);

    const place = useCallback(() => {
        const r = btn.current?.getBoundingClientRect();
        if (!r) return;
        const width = 300;
        setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) });
    }, []);
    useLayoutEffect(() => { if (open) place(); }, [open, place]);
    // 点外面、按 Esc 收起（焦点落点由 DownloadPanel autoFocus 管）
    useEffect(() => {
        if (!open) return;
        const close = (e: Event) => {
            if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
            if (busy.current) return;
            if (e.type === 'pointerdown' && btn.current?.contains(e.target as Node)) return;
            if (e.type === 'pointerdown' && (e.target as Element | null)?.closest?.('[data-kyg-dl-pop]')) return;
            setOpen(false);
            // 按 Esc 关的，焦点回到按钮；点外面关的不抢焦点
            if (e.type === 'keydown') btn.current?.focus();
        };
        const move = () => place();
        document.addEventListener('pointerdown', close);
        document.addEventListener('keydown', close);
        window.addEventListener('scroll', move, true);
        window.addEventListener('resize', move);
        return () => {
            document.removeEventListener('pointerdown', close);
            document.removeEventListener('keydown', close);
            window.removeEventListener('scroll', move, true);
            window.removeEventListener('resize', move);
        };
    }, [open, place]);

    if (formats.length === 0) return null;

    return (
        <>
            {variant === 'tool' ? (
                <button
                    ref={btn}
                    type="button"
                    className="bim-rd-t"
                    data-testid="download-chip"
                    aria-expanded={open}
                    aria-haspopup="dialog"
                    title={convert('下載本冊（古籍 Markdown）')}
                    onClick={() => setOpen((o) => (busy.current ? true : !o))}
                >
                    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8m0 0-3-3m3 3 3-3M3 12.5v1h10v-1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    {convert('下載')}
                </button>
            ) : (
            <button
                ref={btn}
                type="button"
                data-testid="download-chip"
                aria-expanded={open}
                aria-haspopup="dialog"
                onClick={() => setOpen((o) => (busy.current ? true : !o))}
                style={{
                    font: 'inherit', fontSize: 12, lineHeight: '18px', padding: '0 6px', borderRadius: 4, cursor: 'pointer',
                    border: '1px solid var(--color-tint-2, rgba(0,0,0,.12))', background: 'transparent', color: 'var(--color-ink-2, #666)',
                    whiteSpace: 'nowrap',
                }}
            >
                {convert('下載本冊')}
            </button>
            )}
            {open && pos && createPortal(
                <span
                    role="dialog"
                    aria-label={convert('下載')}
                    ref={pop}
                    data-kyg-dl-pop=""
                    data-testid="download-pop"
                    style={{
                        position: 'fixed', top: pos.top, left: pos.left, width: 300, zIndex: 1000, padding: '10px 12px',
                        display: 'block', whiteSpace: 'normal', borderRadius: 8, fontSize: 13, lineHeight: 1.7,
                        background: 'var(--color-paper, #fff)', color: 'var(--color-ink, #222)',
                        border: '1px solid var(--color-tint-2, rgba(0,0,0,.12))', boxShadow: '0 6px 20px rgba(0,0,0,.12)',
                    }}
                >
                    <DownloadPanel target={target} storage={storage} dense autoFocus onBusyChange={(b) => { busy.current = b; }} />
                </span>,
                document.body,
            )}
        </>
    );
}
