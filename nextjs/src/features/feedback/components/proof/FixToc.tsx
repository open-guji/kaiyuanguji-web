'use client';
// 读者意见页的册目录：桌面是左侧栏，窄屏是顶部一条＋底部抽屉。选册＝走链接，留在这本书的意见页。
import { useState } from 'react';
import Link from 'next/link';
import { useResizableWidth } from '@/components/common/useResizableWidth';
import { fixesPageHref } from '@/lib/fixes';

export interface FixTocEntry { vol: string; title: string }

function List({ book, vol, toc, onPick }: { book: string; vol: string; toc: FixTocEntry[]; onPick?: () => void }) {
    const [q, setQ] = useState('');
    const list = toc.filter((e) => !q.trim() || e.vol.includes(q.trim()) || e.title.includes(q.trim()));
    return (
        <>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="输入册号或名称查找" aria-label="查找册"
                className="mb-2 w-full rounded border px-2 py-1.5 text-[14px]" style={{ borderColor: 'var(--color-tint-2)', backgroundColor: 'var(--color-paper)' }} />
            <ul className="m-0 list-none p-0">
                {list.map((e) => (
                    <li key={e.vol}>
                        <Link href={fixesPageHref(book, e.vol)} onClick={onPick} className="og-fxt-item truncate" aria-current={e.vol === vol ? 'page' : undefined} data-testid="fix-toc-item">{e.title}</Link>
                    </li>
                ))}
                {list.length === 0 && <li className="px-2 py-2 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>没有匹配的册</li>}
            </ul>
        </>
    );
}

export default function FixToc({ book, vol, toc }: { book: string; vol: string; toc: FixTocEntry[] }) {
    const [open, setOpen] = useState(false);
    const rz = useResizableWidth('kyg-fix-toc-w', 240, 160, 480);
    if (toc.length < 2) return null;
    const label = toc.find((e) => e.vol === vol)?.title ?? `册 ${vol}`;
    return (
        <>
            <div className="relative hidden shrink-0 self-start xl:flex" style={{ width: rz.width }}>
                <nav aria-label="册目录" data-testid="fix-toc" className="sticky top-[calc(var(--nav-h)+1rem)] max-h-[calc(100vh-var(--nav-h)-3rem)] min-w-0 flex-1 self-start overflow-y-auto border-r pr-3" style={{ borderColor: 'var(--color-tint-2)' }}>
                    <div className="mb-2 text-[12px]" style={{ color: 'var(--color-ink-3)' }}>目录 · 共 {toc.length} 册</div>
                    <List book={book} vol={vol} toc={toc} />
                </nav>
                <div role="separator" aria-orientation="vertical" aria-label="拖动调整目录宽度" tabIndex={0} title="拖动调整目录宽度（双击还原）"
                    onPointerDown={rz.onPointerDown} onKeyDown={rz.onKeyDown} onDoubleClick={rz.reset}
                    className="absolute inset-y-0 -right-1.5 w-3 cursor-col-resize touch-none hover:bg-[var(--color-tint-2)]" style={{ opacity: 0.6 }} />
            </div>
            <div className="mb-3 xl:hidden">
                <button type="button" onClick={() => setOpen(true)} aria-expanded={open} data-testid="fix-toc-open"
                    className="flex w-full items-center justify-between rounded-lg border px-3 py-2 text-[15px]" style={{ borderColor: 'var(--color-tint-2)', backgroundColor: 'var(--color-raise)', color: 'var(--color-ink)' }}>
                    <span className="truncate">▾ <b>{label}</b></span><span className="shrink-0" style={{ color: 'var(--color-ink-3)' }}>共 {toc.length} 册</span>
                </button>
                {open && (
                    <div className="fixed inset-0 z-50" role="dialog" aria-label="选择册">
                        <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
                        <div className="absolute inset-x-0 bottom-0 top-24 overflow-y-auto rounded-t-2xl p-4" style={{ backgroundColor: 'var(--color-paper)' }}>
                            <div className="mb-2 flex items-center justify-between"><b>选择册</b><button type="button" onClick={() => setOpen(false)} aria-label="关闭" className="px-2 text-[20px]">×</button></div>
                            <List book={book} vol={vol} toc={toc} onPick={() => setOpen(false)} />
                        </div>
                    </div>
                )}
            </div>
        </>
    );
}
