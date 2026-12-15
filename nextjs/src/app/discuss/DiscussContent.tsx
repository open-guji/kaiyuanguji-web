'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ALL_VOL, isAllVol, type PendingCell } from '@/lib/proofing';
import { ProofingEmbedded } from '@/app/proofing/[book]/[vol]/ProofingClient';
import { EMPTY_THREAD, NAME_MAX, REPLY_MAX, groupFixes, loadFixes, parsePublicFixes, parsePublicThreads, submitThread, type FixGroup, type FixThread, type Stance } from '@/lib/fixes';
import { useMember } from '@/lib/use-member';
import { addReply, deleteReply, editReply, keyOf, listReplies, refOf, replyCounts, type ReplyRow } from '@/lib/discussReply';
import FeedbackPageContent from '@/app/feedback/FeedbackPageContent';
import { MetaProposals } from './MetaProposals';
import FeedbackExtras, { type OwnerFields } from '@/app/feedback/FeedbackOwnerActions';
import { useFeedback } from '@/components/feedback/FeedbackProvider';
import { FEEDBACK_API } from '@/lib/feedback';
import { readerPath } from '@/lib/reader-route';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { useConvert } from 'book-index-ui';
import { queryFromParams, queryToSearch, volKey, whereOf, type DiscussQuery } from '@/lib/discuss';
import { BOARDS, boardLabel } from '@/lib/discuss-boards';
import DiscussNav from './DiscussNav';
import DiscussHome from './DiscussHome';
import DiscussHistory from './DiscussHistory';

const line = { borderColor: 'var(--color-tint-2)' };
const chip = (on: boolean): React.CSSProperties => ({
    border: '1px solid var(--color-tint-2)', borderRadius: 999, padding: '2px 10px', fontSize: 13, cursor: 'pointer',
    background: on ? 'var(--color-ink)' : 'transparent', color: on ? 'var(--color-paper)' : 'var(--color-ink)',
});

async function getJson(qs: string): Promise<unknown | null> {
    try {
        const r = await fetch(`/api/discuss?${qs}`);
        return r.ok ? await r.json() : null;
    } catch { return null; }
}

const NAME_KEY = 'kyg-th-name';
const readName = () => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } };
const stanceKey = (id: string) => `kyg-stance:item:${id}`;
const readStance = (id: string): Stance | null => { try { const v = localStorage.getItem(stanceKey(id)); return v === 'agree' || v === 'disagree' ? v : null; } catch { return null; } };

/** 條目下的討論：同意／有不同看法（一人一票可改，數字當場變）與回覆；回覆匿名讀者填稱呼，登錄會員用暱稱。 */
function Discussion({ id, vol, target, th, book, rn = 0 }: { id: string; vol: string; target: string; th?: { agree: number; disagree: number; replies: { name: string; text: string }[] }; book: string; rn?: number }) {
    const { state } = useMember();
    const memberName = state.status === 'member' ? (state.member.nickname || state.member.code || '') : '';
    const [stance, setStance] = useState<Stance | null>(null);
    const [counts, setCounts] = useState({ a: th?.agree ?? 0, d: th?.disagree ?? 0 });
    const [open, setOpen] = useState(false);
    const [name, setName] = useState('');
    const [text, setText] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const ref = refOf(target);
    const [rows, setRows] = useState<ReplyRow[] | null>(null);       // 新表裏的回覆（展開時讀）
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
    useEffect(() => { setStance(readStance(id)); setName(readName()); }, [id]);
    useEffect(() => {
        if (!open || rows) return;
        let live = true;
        listReplies(ref.kind, ref.id).then((r) => { if (live) setRows(r ?? []); });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);
    const msgs = { rate: '提交太頻繁，請稍後再試', failed: (n: number) => `提交失敗（${n}）`, network: '網絡出錯，請稍後再試' };
    const vote = async (s: 'agree' | 'disagree') => {
        if (busy || stance === s) return;
        const prev = stance, before = counts;
        setStance(s);
        setCounts((c) => ({ a: c.a + (s === 'agree' ? 1 : 0) - (prev === 'agree' ? 1 : 0), d: c.d + (s === 'disagree' ? 1 : 0) - (prev === 'disagree' ? 1 : 0) }));
        setBusy(true); setErr('');
        const e = await submitThread({ book, volume: vol, target, stance: s }, msgs);
        setBusy(false);
        if (e) { setStance(prev); setCounts(before); setErr(e); return; }
        try { localStorage.setItem(stanceKey(id), s); } catch { /* 存不了就算了 */ }
    };
    const who = memberName || name.trim();
    const send = async () => {
        if (busy || !who || !text.trim()) return;
        setBusy(true); setErr('');
        const r = await addReply({ kind: ref.kind, id: ref.id, book, volume: vol, name: who, text: text.trim() });
        setBusy(false);
        if (r.error || !r.reply) { setErr(r.error ?? '提交失敗'); return; }
        if (!memberName) { try { localStorage.setItem(NAME_KEY, who); } catch { /* 存不了就算了 */ } }
        setRows((m) => [...(m ?? []), r.reply!]);
        setText('');
    };
    const saveEdit = async () => {
        if (!editing || busy || !editing.text.trim()) return;
        setBusy(true); setErr('');
        const e = await editReply(editing.id, editing.text.trim());
        setBusy(false);
        if (e) { setErr(e); return; }
        setRows((m) => (m ?? []).map((r) => (r.id === editing.id ? { ...r, text: editing.text.trim(), edited_ts: Date.now() } : r)));
        setEditing(null);
    };
    const remove = async (rid: string) => {
        if (busy) return;
        setBusy(true); setErr('');
        const e = await deleteReply(rid);
        setBusy(false);
        if (e) { setErr(e); return; }
        setRows((m) => (m ?? []).filter((r) => r.id !== rid));
    };
    const old = th?.replies ?? [];                                      // 舊存儲（web_inbox thread）裏的回覆，只讀
    const count = old.length + (rows ? rows.length : rn);
    return (
        <div className="mt-2 border-t pt-2 text-[13px]" style={line} data-testid="discuss-thread">
            <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy} onClick={() => vote('agree')} aria-pressed={stance === 'agree'} style={chip(stance === 'agree')}>同意 {counts.a}</button>
                <button type="button" disabled={busy} onClick={() => vote('disagree')} aria-pressed={stance === 'disagree'} style={chip(stance === 'disagree')}>有不同看法 {counts.d}</button>
                <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={chip(false)}>回覆 {count}</button>
            </div>
            {open && (
                <div className="mt-2">
                    {old.map((r, i) => <p key={`o${i}`} className="my-1"><b data-no-convert>{r.name}</b><span data-no-convert>：{r.text}</span></p>)}
                    {rows === null && <p className="my-1" style={{ color: 'var(--color-ink-3)' }}>讀取中…</p>}
                    {(rows ?? []).map((r) => (
                        <p key={r.id} className="my-1" data-testid="discuss-reply">
                            <b data-no-convert>{r.name}</b>{r.staff && <span className="ml-1 rounded border px-1 text-[11px]" style={line}>站方</span>}：
                            {editing?.id === r.id ? (
                                <>
                                    <input value={editing.text} maxLength={REPLY_MAX} onChange={(e) => setEditing({ id: r.id, text: e.target.value })} aria-label="修改回覆" className="min-w-[200px] rounded border px-2 py-1" style={line} />
                                    <button type="button" disabled={busy} onClick={saveEdit} className="ml-1 underline">保存</button>
                                    <button type="button" onClick={() => setEditing(null)} className="ml-1 underline">取消</button>
                                </>
                            ) : (
                                <>
                                    <span data-no-convert>{r.text}</span>{r.edited_ts ? <span style={{ color: 'var(--color-ink-3)' }}>（已改）</span> : null}
                                    {keyOf(r.id) && (
                                        <span className="ml-2" style={{ color: 'var(--color-ink-3)' }}>
                                            <button type="button" onClick={() => setEditing({ id: r.id, text: r.text })} className="underline">改</button>
                                            <button type="button" disabled={busy} onClick={() => remove(r.id)} className="ml-1 underline">刪</button>
                                        </span>
                                    )}
                                </>
                            )}
                        </p>
                    ))}
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                        {!memberName && <input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="稱呼" aria-label="稱呼" className="w-[90px] rounded border px-2 py-1" style={line} />}
                        <input value={text} maxLength={REPLY_MAX} onChange={(e) => setText(e.target.value)} placeholder="寫回復" aria-label="回覆內容" className="min-w-[200px] flex-1 rounded border px-2 py-1" style={line} />
                        <button type="button" disabled={busy || !who || !text.trim()} onClick={send} className="rounded border px-2 py-1" style={line}>發送</button>
                    </div>
                </div>
            )}
            {err && <p className="mt-1 text-[12px]" style={{ color: 'var(--color-cinnabar, #b33)' }} role="alert">{err}</p>}
        </div>
    );
}

const SUB_LABEL: Record<string, string> = { wrong: '改字', missing: '缺字', extra: '衍字', order: '次序', punct: '標點', para: '分段', heading: '標題', note: '註文', entity: '專名', other: '其他' };

/** 讀者提出的一段類意見（標點、分段、專名、缺多字）：還不是條目，先在討論區裏按冊列出並可討論（沿用讀者意見頁的討論口徑，target＝`kind~首格~末格~類別`） */
function SpanSection({ book, vol }: { book: string; vol: string }) {
    const [raw, setRaw] = useState<unknown | null | undefined>(undefined);
    useEffect(() => {
        let live = true;
        setRaw(undefined);
        loadFixes(book, vol).then((r) => { if (live) setRaw(r); });
        return () => { live = false; };
    }, [book, vol]);
    const groups = useMemo(() => (raw ? groupFixes(parsePublicFixes(raw, vol)).filter((g) => g.kind !== 'char') : []), [raw, vol]);
    const threads = useMemo(() => parsePublicThreads(raw, vol), [raw, vol]);
    if (raw === undefined) return null;
    return (
        <section className="mt-6" data-testid="discuss-spans" aria-label="讀者提出的一段類意見">
            <h2 className="m-0 text-[16px]">讀者提出的一段類意見 · 第 {volKey(vol)} 冊</h2>
            {raw === null && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>暫時讀不到。</p>}
            {raw !== null && groups.length === 0 && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>這一冊還沒有讀者提出的標點、分段、專名或缺多字意見。</p>}
            <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
                {groups.map((g: FixGroup) => {
                    const th: FixThread = threads.get(g.target) ?? EMPTY_THREAD;
                    const first = g.items[0];
                    return (
                        <li key={g.key} className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="discuss-span-card">
                            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>
                                <span>{whereOf(g.at)}{g.end ? ` 至 ${whereOf(g.end)}` : ''}</span>
                                <span>{g.kind === 'entity' ? '專名' : SUB_LABEL[g.sub ?? 'other']}</span>
                                <span>讀者提出 · {g.people} 人</span>
                                <Link className="ml-auto text-[12px] underline" href={`/proofing/${book}/${vol}${g.u !== undefined ? `?u=${g.u}` : ''}`}>看原圖</Link>
                            </div>
                            <p className="my-1 text-[15px]" data-no-convert>{first?.old ? <>原文「{first.old}」</> : null}{first?.new ? <> → 建議「{first.new}」</> : null}</p>
                            {first?.note && <p className="my-1 text-[13px]" data-no-convert style={{ color: 'var(--color-ink-2)' }}>{first.note}</p>}
                            <Discussion id={g.target} vol={vol} target={g.target} th={th} book={book} />
                        </li>
                    );
                })}
            </ul>
        </section>
    );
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
    const hrefOf = useCallback((v: string) => `/discuss?${queryToSearch({ ...q, vol: v })}`, [q]);
    const renderExtra = useCallback((cell: PendingCell) => cell.item ? (
        <Discussion id={cell.item} vol={cell.vol ?? q.vol} target={`item~${cell.item}`} th={threads?.[cell.item]} rn={rcount[cell.item]?.n ?? 0} book={q.book} />
    ) : null, [threads, rcount, q.book, q.vol]);
    return (
        <div className="mx-auto max-w-[1400px] px-4 py-4" data-testid="discuss-book">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="discuss-book-head">
                <h1 className="m-0 text-[24px]">{convert(title || q.book)}</h1>
                <div className="flex gap-2" role="tablist" aria-label="討論類別">
                    <button type="button" role="tab" aria-selected={q.tab !== 'meta'} style={chip(q.tab !== 'meta')} onClick={() => go({ tab: 'text' })}>文本討論</button>
                    <button type="button" role="tab" aria-selected={q.tab === 'meta'} style={chip(q.tab === 'meta')} onClick={() => go({ tab: 'meta' })}>元數據討論</button>
                </div>
                <Link href="/discuss" className="ml-auto text-[13px] underline" style={{ color: 'var(--color-ink-3)' }}>← 討論區</Link>
            </div>
            {q.tab === 'meta' && <MetaDiscussion book={q.book} title={title} />}
            {q.tab !== 'meta' && (
                <>
                    {/* 文本討論＝原校對頁（目錄｜整頁圖｜卡片），卡片底部掛討論 */}
                    {threads !== null && <ProofingEmbedded book={q.book} vol={q.vol || ALL_VOL} hrefOf={hrefOf} renderExtra={renderExtra} />}
                    {q.vol && !isAllVol(q.vol) && <SpanSection book={q.book} vol={q.vol} />}
                </>
            )}
        </div>
    );
}

export default function DiscussContent() {
    const q = queryFromParams(useSearchParams());
    if (q.board === 'history') return <DiscussShell board="history"><DiscussHistory /></DiscussShell>;
    if (q.board) return <BoardView board={q.board} />;
    return q.book ? <BookView q={q} /> : <DiscussShell board=""><DiscussHome /></DiscussShell>;
}
