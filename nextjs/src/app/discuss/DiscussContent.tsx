'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from '@/components/common/SiteLink';
import { useRouter, useSearchParams } from 'next/navigation';
import { ALL_VOL, isAllVol, type PendingCell } from '@/lib/proofing';
import { ProofingPanel } from '@/components/proof/ProofingPanel';
import { replyCounts } from '@/lib/discussReply';
import FeedbackPageContent from '@/app/feedback/FeedbackPageContent';
import { MetaProposals } from './MetaProposals';
import FeedbackExtras, { type OwnerFields } from '@/app/feedback/FeedbackOwnerActions';
import { useFeedback } from '@/components/feedback/FeedbackProvider';
import { FEEDBACK_API } from '@/lib/feedback';
import { readerPath } from '@/lib/reader-route';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { useConvert } from 'book-index-ui';
import { DISCUSS_TABS, queryFromParams, queryToSearch, type DiscussQuery } from '@/lib/discuss';
import { BOARDS, boardLabel } from '@/lib/discuss-boards';
import DiscussNav from './DiscussNav';
import DiscussHome from './DiscussHome';
import DiscussHistory from './DiscussHistory';
import ContribRankPage, { BookBoard } from './ContribBoard';
import { Discussion } from './Discussion';
import { TextDiscussion } from './TextDiscussion';
import { chip, line } from './style';
import { useDiscussTitle } from './useDiscussTitle';

async function getJson(qs: string): Promise<unknown | null> {
    try {
        const r = await fetch(`/api/discuss?${qs}`);
        return r.ok ? await r.json() : null;
    } catch { return null; }
}

const FB_DONE = new Set(['resolved', 'wontfix', 'duplicate']);
const FB_STATUS: Record<string, string> = { pending: '待處理', in_progress: '處理中', resolved: '已解決', wontfix: '不採納', duplicate: '重複' };

/** 元數據討論：這本書（條目頁）上提的反饋，按 resourceId 讀公開反饋；新反饋走全站反饋彈窗並帶上這本書 */
function MetaDiscussion({ book, title }: { book: string; title: string }) {
    const { open } = useFeedback();
    const [rows, setRows] = useState<(OwnerFields & { id: string; type: string; status: string; content: string; reply?: string; createdAt?: string })[] | null | undefined>(undefined);
    const load = useCallback((fresh = false) => {
        setRows(undefined);
        fetch(`${FEEDBACK_API}?limit=50&resourceId=${encodeURIComponent(book)}${fresh ? '&fresh=1' : ''}`)
            .then((r) => r.json())
            .then((d) => setRows(d?.success ? (d.items ?? []) : null))
            .catch(() => setRows(null));
    }, [book]);
    useEffect(() => { load(); }, [load]);
    const [showDone, setShowDone] = useState(false);
    const shown = (rows ?? []).filter((it) => showDone || !FB_DONE.has(it.status));
    const hidden = (rows?.length ?? 0) - shown.length;
    return (
        <section className="mt-3" data-testid="discuss-meta">
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-4 py-2.5 text-[14px]" style={{ backgroundColor: 'var(--color-raise)', border: '1px solid var(--color-tint-2)', color: 'var(--color-ink-2)' }}>
                <button type="button" className="rounded border px-3 py-1.5 text-[14px]" style={{ ...line, background: 'var(--color-ink)', color: 'var(--color-paper)' }} onClick={() => open({ context: { resourceId: book, label: title || book }, type: 'bug', onSubmitted: () => load(true) })}>提一條元數據反饋</button>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px]">
                    <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
                    顯示已處理{hidden > 0 && !showDone ? `（${hidden}）` : ''}
                </label>
                <span className="ml-auto inline-flex items-center gap-4">
                    <Link className="text-[13px] underline" href={`/item/${book}`} style={{ color: 'var(--color-ink-3)' }}>條目頁</Link>
                    <Link href={readerPath(book)} className="og-ph-back" data-testid="meta-back">
                        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        返回閱讀
                    </Link>
                </span>
            </div>
            <MetaProposals record={book} title={title} />
            <h2 className="mt-4 mb-2 text-[16px]">其他元數據反饋</h2>
            {rows === undefined && <p>讀取中…</p>}
            {rows === null && <p role="alert">暫時讀不到，請稍後再試。</p>}
            {rows && shown.length === 0 && <p className="text-[14px]" style={{ color: 'var(--color-ink-3)' }}>{rows.length === 0 ? '這本書還沒有元數據（書名、作者、版本等）的反饋。' : '沒有待處理的元數據反饋。'}</p>}
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {shown.map((it) => (
                    <li key={it.id} className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }}>
                        <div className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{boardLabel(it.type)}{it.author && <> · <span data-no-convert>{it.author}</span></>} · {FB_STATUS[it.status] ?? it.status}{it.createdAt ? ` · ${it.createdAt.slice(0, 10)}` : ''}{it.editedAt ? ' · 已修改' : ''}</div>
                        <p className="my-1 text-[14px]" data-no-convert>{it.content}</p>
                        {it.reply && <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-2)' }}>回覆：<span data-no-convert>{it.reply}</span></p>}
                        <FeedbackExtras item={it} onChanged={() => load(true)} />
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** 板塊討論（原 /feedback）：左邊板塊，右邊該板塊的意見列表；「想參與」永不公開，不在其中 */
function BoardView({ board }: { board: string }) {
    const cur = BOARDS.find((b) => b.id === board) ?? BOARDS[0];
    useDiscussTitle([cur.label]);
    return (
        <DiscussShell board={cur.id}>
            <main className="min-w-0 flex-1" data-testid="discuss-board">
                <h1 className="m-0 text-[24px]">{cur.label}</h1>
                <p className="mt-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>{cur.hint}</p>
                <FeedbackPageContent board={cur.id} />
            </main>
        </DiscussShell>
    );
}

/** 首頁與版塊頁的外殼：左邊常駐導航，右邊是換來換去的內容 */
function DiscussShell({ board, children }: { board: string; children: React.ReactNode }) {
    return (
        <div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 py-4 lg:flex-row">
            <DiscussNav board={board} />
            {children}
        </div>
    );
}

/** 一本書裏各條目下的討論彙總（同意／不同看法人數、回覆），掛在校對頁卡片底部 */
type ItemThreads = Record<string, { agree: number; disagree: number; replies: { name: string; text: string }[] }>;
function useItemThreads(book: string): ItemThreads | null {
    const [th, setTh] = useState<ItemThreads | null>(null);
    useEffect(() => {
        let live = true;
        setTh(null);
        getJson(`book=${encodeURIComponent(book)}&threads=1`).then((r) => {
            if (!live) return;
            const items = (r as { items?: unknown } | null)?.items;
            setTh(items && typeof items === 'object' ? (items as ItemThreads) : {});
        });
        return () => { live = false; };
    }, [book]);
    return th;
}

function BookView({ q }: { q: DiscussQuery }) {
    const router = useRouter();
    const { source } = useSource();
    const [title, setTitle] = useState('');
    const { convert } = useConvert();
    const threads = useItemThreads(q.book);
    const [rcount, setRcount] = useState<Record<string, { n: number }>>({});
    useEffect(() => { let live = true; replyCounts('item', q.book).then((r) => { if (live) setRcount(r ?? {}); }); return () => { live = false; }; }, [q.book]);
    const go = useCallback((patch: Partial<DiscussQuery>) => router.replace(`/discuss?${queryToSearch({ ...q, ...patch })}`), [router, q]);
    useEffect(() => {
        let live = true;
        Promise.resolve(getTransport(source).getEntry?.(q.book)).then((e) => { if (live && e?.title) setTitle(e.title); }).catch(() => { /* 無書名就顯示書號 */ });
        return () => { live = false; };
    }, [q.book, source]);
    useDiscussTitle([title || q.book, q.vol && !isAllVol(q.vol) ? `冊 ${q.vol}` : undefined, DISCUSS_TABS.find((t) => t.id === q.tab)?.label]);
    const hrefOf = useCallback((v: string) => `/discuss?${queryToSearch({ ...q, vol: v })}`, [q]);
    const renderExtra = useCallback((cell: PendingCell) => cell.item ? (
        <Discussion id={cell.item} vol={cell.vol ?? q.vol} target={`item~${cell.item}`} th={threads?.[cell.item]} rn={rcount[cell.item]?.n ?? 0} book={q.book} />
    ) : null, [threads, rcount, q.book, q.vol]);
    return (
        <div className="mx-auto max-w-[1400px] px-4 py-4" data-testid="discuss-book">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="discuss-book-head">
                <h1 className="m-0 text-[24px]">{convert(title || q.book)}</h1>
                <div className="flex gap-2" role="tablist" aria-label="討論類別">
                    {DISCUSS_TABS.map((t) => (
                        <button key={t.id} type="button" role="tab" aria-selected={q.tab === t.id} style={chip(q.tab === t.id)} onClick={() => go({ tab: t.id })}>{t.label}</button>
                    ))}
                </div>
                <Link href="/discuss" className="ml-auto text-[13px] underline" style={{ color: 'var(--color-ink-3)' }}>← 討論區</Link>
            </div>
            {q.tab === 'meta' && <MetaDiscussion book={q.book} title={title} />}
            {q.tab === 'char' && (
                <>
                    {/* 判字＝原校對頁（目錄｜整頁圖｜卡片），卡片底部掛討論 */}
                    {threads !== null && <ProofingPanel book={q.book} vol={q.vol || ALL_VOL} hrefOf={hrefOf} renderExtra={renderExtra} />}
                    <BookBoard book={q.book} />
                </>
            )}
            {q.tab === 'text' && (
                <>
                    {/* 文本討論＝讀者意見：骨架與判字相同（目錄｜整頁圖｜卡片），卡片是一處意見加自由討論 */}
                    <TextDiscussion book={q.book} vol={q.vol || ALL_VOL} hrefOf={hrefOf} />
                    <BookBoard book={q.book} />
                </>
            )}
        </div>
    );
}

export default function DiscussContent() {
    const q = queryFromParams(useSearchParams());
    if (q.board === 'history') return <DiscussShell board="history"><DiscussHistory /></DiscussShell>;
    if (q.board === 'rank') return <DiscussShell board="rank"><ContribRankPage /></DiscussShell>;
    if (q.board) return <BoardView board={q.board} />;
    return q.book ? <BookView q={q} /> : <DiscussShell board=""><DiscussHome /></DiscussShell>;
}
