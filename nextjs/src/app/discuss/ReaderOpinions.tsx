'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from '@/components/common/SiteLink';
import { EMPTY_THREAD, groupFixes, loadFixes, parseNicknames, parsePublicFixes, parsePublicThreads, proposedBy, splitNoteMeta, type FixGroup, type FixKind, type PublicFix, type FixState, type FixThread } from '@/lib/fixes';
import { volKey, whereOf } from '@/lib/discuss';
import { cellHref } from '@/lib/cell-u';
import { loadSpanVotes, spanVoteKey, EMPTY_TALLY, type SpanTally } from '@/lib/spanVote';
import { Discussion } from './Discussion';
import { ReaderCellImage } from './ReaderCellImage';
import { SpanVote, type Mine } from './SpanVote';
import { chip, line } from './style';

const SUB_LABEL: Record<string, string> = { wrong: '改字', missing: '缺字', extra: '衍字', order: '次序', punct: '標點', para: '分段', heading: '標題', note: '註文', entity: '專名', other: '其他' };
const KIND_LABEL: Record<FixKind, string> = { char: '改字', span: '一段', entity: '專名' };
const STATE_LABEL: Record<FixState, string> = { confirmed: '已確認', rejected: '未採納', discussing: '討論中' };
const KINDS: FixKind[] = ['char', 'span', 'entity'];
export type StatusFilter = 'pending' | 'done' | 'all';
const STATUS_FILTER_LABEL: Record<StatusFilter, string> = { pending: '待處理', done: '已處理', all: '全部' };

function labelOf(g: FixGroup): string {
    return g.kind === 'entity' ? '專名' : g.kind === 'char' ? '改字' : SUB_LABEL[g.sub ?? 'other'];
}

/**
 * 讀者在閱讀頁提出的意見（改字、標點、分段、專名、缺衍），按冊列出，帶整理組的處理結果，可表態、回覆。
 * 原獨立的整冊意見頁 /feedback/text 並入這裏（12-19）。單格改字若已被 `guji pending readers` 併進待審條目，也會在上面的卡片裏出現；
 * 這裏仍全列，是因為沒有字格編號的老意見進不了條目、且處理結果只在這裏顯示。
 */
export function ReaderOpinions({ book, vol, preloaded, bare, selected, onSelect, kindFilter, statusFilter: extStatusFilter }: { book: string; vol: string; /** 整书页已取好的清单（本册那份），不再单取 */ preloaded?: unknown; /** 不带「读者提出的意见 · 第 N 冊」标题（整书页已有册标题） */ bare?: boolean; /** 左边整页图正在标出的那处（FixGroup.key）；点卡片就选中它 */ selected?: string; onSelect?: (g: FixGroup) => void; /** 由外面统一筛类别（整书页各册共用一组按钮）；给了就不再显示本册自己的类别按钮 */ kindFilter?: FixKind | ''; /** 由外面统一筛处理状态（整书页各册共用一组按钮）；给了就不再显示本册自己的状态按钮 */ statusFilter?: StatusFilter }) {
    const [raw, setRaw] = useState<unknown | null | undefined>(preloaded);
    const [ownKind, setKind] = useState<FixKind | ''>('');
    const [ownStatusFilter, setStatusFilter] = useState<StatusFilter>('pending');
    const kind = kindFilter ?? ownKind;
    const statusFilter = extStatusFilter ?? ownStatusFilter;
    const [tallies, setTallies] = useState<Record<string, SpanTally>>({});
    useEffect(() => {
        if (preloaded !== undefined) { setRaw(preloaded); return; }
        let live = true;
        setRaw(undefined);
        loadFixes(book, vol).then((r) => { if (live) setRaw(r); });
        return () => { live = false; };
    }, [book, vol, preloaded]);
    useEffect(() => {
        let live = true;
        setTallies({});
        loadSpanVotes(book, vol).then((t) => { if (live && t) setTallies(t); });
        return () => { live = false; };
    }, [book, vol]);
    /** 自己投完票當場改票數（改票時先扣舊的）；另有寫法的各種寫法也跟著增減 */
    const onVoted = (key: string, prev: Mine | null, next: Mine) => setTallies((all) => {
        const t: SpanTally = { ...(all[key] ?? EMPTY_TALLY), texts: [...(all[key]?.texts ?? [])] };
        const bump = (m: Mine, d: number) => {
            t[m.choice] = Math.max(0, t[m.choice] + d);
            if (m.choice === 'other' && m.text) {
                const e = t.texts.findIndex((x) => x.text === m.text);
                if (e >= 0) t.texts[e] = { ...t.texts[e], n: t.texts[e].n + d }; else if (d > 0) t.texts.push({ text: m.text, n: d });
                t.texts = t.texts.filter((x) => x.n > 0);
            }
        };
        if (prev) bump(prev, -1);
        bump(next, 1);
        return { ...all, [key]: t };
    });
    const groups = useMemo(() => (raw ? groupFixes(parsePublicFixes(raw, vol)) : []), [raw, vol]);
    const threads = useMemo(() => parsePublicThreads(raw, vol), [raw, vol]);
    const nicknames = useMemo(() => parseNicknames(raw), [raw]);
    const byKind = kind ? groups.filter((g) => g.kind === kind) : groups;
    const isDone = (g: FixGroup) => {
        const st = threads.get(g.target)?.status?.state;
        return st === 'confirmed' || st === 'rejected';
    };
    const pendingCount = byKind.filter((g) => !isDone(g)).length;
    const doneCount = byKind.length - pendingCount;
    const shown = statusFilter === 'all' ? byKind : statusFilter === 'pending' ? byKind.filter((g) => !isDone(g)) : byKind.filter(isDone);
    if (raw === undefined) return null;
    return (
        <section className="mt-6" data-testid="discuss-spans" aria-label="讀者提出的意見">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {!bare && <h2 className="m-0 text-[16px]">讀者提出的意見 · 第 {volKey(vol)} 冊</h2>}
                {groups.length > 0 && kindFilter === undefined && (
                    <KindTabs kind={kind} onChange={setKind} />
                )}
                {byKind.length > 0 && extStatusFilter === undefined && (
                    <StatusTabs value={statusFilter} onChange={setStatusFilter} pending={pendingCount} done={doneCount} total={byKind.length} />
                )}
            </div>
            {raw === null && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>暫時讀不到。</p>}
            {raw !== null && groups.length === 0 && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>這一冊還沒有讀者在閱讀頁提出的意見。</p>}
            {raw !== null && byKind.length > 0 && shown.length === 0 && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>{statusFilter === 'pending' ? '這一冊沒有待處理的意見。' : '這一冊沒有已處理的意見。'}</p>}
            <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
                {shown.map((g: FixGroup) => {
                    const th: FixThread = threads.get(g.target) ?? EMPTY_THREAD;
                    const first = g.items[0];
                    const voteKey = spanVoteKey(g);
                    const suggestions = [...new Set(g.items.map((x) => (x.fig ? `圖形${x.alt ? `（${x.alt}）` : ''}` : x.new ?? '')).filter(Boolean))];
                    return (
                        <OpinionCard key={g.key} g={g} book={book} vol={vol} th={th} tally={tallies[voteKey ?? ''] ?? EMPTY_TALLY} voteKey={voteKey} first={first} suggestions={suggestions}
                            nicknames={nicknames} selected={selected === g.key} onSelect={onSelect} onVoted={onVoted} />
                    );
                })}
            </ul>
        </section>
    );
}

/** 意见类别按钮（全部／改字／一段／专名）；整书页由外面放一组统一筛 */
export function KindTabs({ kind, onChange }: { kind: FixKind | ''; onChange: (k: FixKind | '') => void }) {
    return (
        <div className="flex gap-2" role="tablist" aria-label="意見類別">
            {(['', ...KINDS] as const).map((k) => (
                <button key={k || 'all'} type="button" role="tab" aria-selected={kind === k} style={chip(kind === k)} onClick={() => onChange(k)}>{k ? KIND_LABEL[k] : '全部'}</button>
            ))}
        </div>
    );
}

/** 意见处理状态按钮（待處理／已處理／全部）；整书页由外面放一组统一筛 */
export function StatusTabs({ value, onChange, pending, done, total }: { value: StatusFilter; onChange: (s: StatusFilter) => void; pending: number; done: number; total: number }) {
    return (
        <div className="flex gap-2" role="tablist" aria-label="處理狀態">
            {(['pending', 'done', 'all'] as const).map((sf) => {
                const cnt = sf === 'pending' ? pending : sf === 'done' ? done : total;
                return <button key={sf} type="button" role="tab" aria-selected={value === sf} style={chip(value === sf)} onClick={() => onChange(sf)}>{STATUS_FILTER_LABEL[sf]} {cnt}</button>;
            })}
        </div>
    );
}

/** 一处读者意见的卡片：左边小图，右边是意见、整理组处理结果、表态与自由讨论（外框与判字卡一致） */
function OpinionCard({ g, book, vol, th, tally, voteKey, first, suggestions, nicknames, selected, onSelect, onVoted }: {
    g: FixGroup; book: string; vol: string; th: FixThread; tally: SpanTally; voteKey: string | null; first?: PublicFix; suggestions: string[]; nicknames?: Record<string, string>;
    selected: boolean; onSelect?: (g: FixGroup) => void; onVoted: (key: string, prev: Mine | null, next: Mine) => void;
}) {
    const [detail, setDetail] = useState(false);
    // 备注开头的机器批注（[batch=… | source=… | level=…]）不进正文，收在右下角「显示详细信息」里
    const notes = g.items.filter((x) => x.note).map((x) => splitNoteMeta(x.note!));
    const meta = notes.flatMap((n) => n.meta);
    return (
        <li id={`op-${vol}-${g.key}`} className="flex flex-col rounded border p-3 sm:flex-row" data-testid="discuss-span-card" data-selected={selected ? '1' : undefined} onClick={() => onSelect?.(g)}
            style={{ ...line, backgroundColor: 'var(--color-raise)', ...(selected ? { borderColor: 'var(--color-ink-3)', boxShadow: '0 0 0 1px var(--color-ink-3)' } : {}) }}>
            <ReaderCellImage book={book} vol={vol} at={g.at} end={g.end} />
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>
                    <span>{whereOf(g.at)}{g.end && g.end !== g.at ? ` 至 ${whereOf(g.end)}` : ''}</span>
                    <span>{labelOf(g)}</span>
                    <span data-testid="opinion-by" data-no-convert>{proposedBy(g, nicknames)}</span>
                    <Link className="ml-auto text-[12px] underline" href={cellHref(book, vol, { a: g.at, u: g.u, ...(g.u && g.ue ? { uEnd: g.ue } : {}) })}>在閱讀頁看</Link>
                </div>
                {th.status && (
                    <p className="my-1 text-[13px]" data-testid="fix-status">
                        <b>{STATE_LABEL[th.status.state]}</b>
                        {th.status.version && <span className="ml-2" data-no-convert>{th.status.version}</span>}
                        {th.status.reason && <span className="ml-2" data-no-convert>{th.status.reason}</span>}
                    </p>
                )}
                <p className="my-1 text-[15px]" data-no-convert>
                    {first?.old ? <>原文「{first.old}」</> : null}
                    {suggestions.map((x) => <span key={x}> → 建議「{x}」</span>)}
                </p>
                {notes.filter((n) => n.body).map((n, i) => <p key={i} className="my-1 text-[13px]" data-no-convert style={{ color: 'var(--color-ink-2)' }}>{n.body}</p>)}
                {voteKey && <SpanVote book={book} vol={vol} voteKey={voteKey} tally={tally} suggestion={suggestions.length === 1 ? suggestions[0] : undefined} onVoted={onVoted} />}
                <Discussion id={g.target} vol={vol} target={g.target} th={th} book={book} hideStance={!!voteKey} />
                {meta.length > 0 && (
                    <div className="mt-2 text-right">
                        <button type="button" data-testid="opinion-detail-toggle" aria-expanded={detail} onClick={(e) => { e.stopPropagation(); setDetail((v) => !v); }}
                            className="cursor-pointer border-0 bg-transparent p-0 text-[11px] underline" style={{ color: 'var(--color-ink-3)' }}>{detail ? '收起詳細信息' : '顯示詳細信息'}</button>
                        {detail && (
                            <dl data-testid="opinion-detail" className="m-0 mt-1 text-left text-[12px]" style={{ color: 'var(--color-ink-3)' }} data-no-convert>
                                {meta.map((m, i) => <div key={i}><dt className="inline">{m.key}：</dt><dd className="m-0 inline">{m.value}</dd></div>)}
                            </dl>
                        )}
                    </div>
                )}
            </div>
        </li>
    );
}
