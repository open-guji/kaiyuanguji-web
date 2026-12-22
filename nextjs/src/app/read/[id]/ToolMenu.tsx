'use client';

/**
 * 阅读器工具条上的下拉选单（「文本 ▾」「對校 ▾」）：一个按钮＋点开的小浮层。
 * 浮层用 portal 挂到 body（工具条有 backdrop-filter，fixed 定位会以它为参照偏位，同 DownloadChip）。
 * 选项可以是链接（换到别的条目，真链接）或按钮（本页内切换）；可分节。
 */
import Link from '@/components/common/SiteLink';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ToolMenuItem {
    key: string;
    label: ReactNode;
    /** 选项下方的小字说明 */
    note?: ReactNode;
    /** 当前选中 */
    on?: boolean;
    /** 链接（换页）；与 onSelect 二选一 */
    href?: string;
    onSelect?: () => void;
    testid?: string;
    title?: string;
    /** 选项的值（写到 data-value，测试与埋点用） */
    value?: string;
    /** 节标题：与上一项不同就在这项前面画一行小标题 */
    section?: string;
}

export default function ToolMenu({ caption, value, items, active, testid, ariaLabel, width = 260 }: {
    /** 按钮前的小字（「文本」「對校」） */
    caption: ReactNode;
    /** 按钮上的当前值 */
    value: ReactNode;
    items: ToolMenuItem[];
    /** 按钮高亮（如对校开着） */
    active?: boolean;
    testid?: string;
    ariaLabel?: string;
    width?: number;
}) {
    const btn = useRef<HTMLButtonElement>(null);
    const pop = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

    const place = useCallback(() => {
        const r = btn.current?.getBoundingClientRect();
        if (!r) return;
        setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) });
    }, [width]);
    useLayoutEffect(() => { if (open) place(); }, [open, place]);
    useEffect(() => {
        if (!open || !pos) return;
        const first = pop.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? pop.current?.querySelector<HTMLElement>('[role="menuitemradio"]');
        first?.focus();
    }, [open, pos !== null]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (!open) return;
        const close = (e: Event) => {
            if (e.type === 'keydown') {
                const k = (e as KeyboardEvent).key;
                if (k === 'ArrowDown' || k === 'ArrowUp') {
                    const list = Array.from(pop.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
                    const i = list.indexOf(document.activeElement as HTMLElement);
                    list[(i + (k === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
                    e.preventDefault();
                    return;
                }
                if (k !== 'Escape') return;
            }
            if (e.type === 'pointerdown' && (btn.current?.contains(e.target as Node) || pop.current?.contains(e.target as Node))) return;
            setOpen(false);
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

    let lastSection: string | undefined;
    return (
        <>
            <button
                ref={btn}
                type="button"
                className="bim-rd-t kyg-tm-btn"
                data-testid={testid}
                data-active={active ? '' : undefined}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={ariaLabel}
                onClick={() => setOpen((o) => !o)}
            >
                <span className="kyg-tm-cap">{caption}</span>
                <span className="kyg-tm-val">{value}</span>
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
            </button>
            {open && pos && typeof document !== 'undefined' && createPortal(
                <div ref={pop} role="menu" aria-label={ariaLabel} className="kyg-tm-pop" data-testid={testid ? `${testid}-menu` : undefined}
                    style={{ top: pos.top, left: pos.left, width }}>
                    {items.map((it) => {
                        const head = it.section && it.section !== lastSection ? <div className="kyg-tm-sec" role="presentation">{it.section}</div> : null;
                        lastSection = it.section;
                        const body = (
                            <>
                                <span className="kyg-tm-mark" aria-hidden="true">{it.on ? '✓' : ''}</span>
                                <span className="kyg-tm-txt">
                                    <span>{it.label}</span>
                                    {it.note && <span className="kyg-tm-note">{it.note}</span>}
                                </span>
                            </>
                        );
                        const common = {
                            role: 'menuitemradio' as const,
                            'aria-checked': !!it.on,
                            className: 'kyg-tm-item',
                            'data-testid': it.testid,
                            'data-value': it.value,
                            title: it.title,
                        };
                        return (
                            <div key={it.key} role="presentation">
                                {head}
                                {it.href && !it.on ? (
                                    <Link href={it.href} {...common} onClick={() => setOpen(false)}>{body}</Link>
                                ) : (
                                    <button type="button" {...common} onClick={() => { setOpen(false); if (!it.on || !it.href) it.onSelect?.(); }}>{body}</button>
                                )}
                            </div>
                        );
                    })}
                </div>,
                document.body,
            )}
        </>
    );
}
