'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { EMPTY_THREAD, groupFixes, loadFixes, parsePublicFixes, parsePublicThreads, type FixGroup, type FixKind, type FixState, type FixThread } from '@/lib/fixes';
import { volKey, whereOf } from '@/lib/discuss';
import { cellHref } from '@/lib/cell-u';
import { loadSpanVotes, spanVoteKey, EMPTY_TALLY, type SpanTally } from '@/lib/spanVote';
import { Discussion } from './Discussion';
import { SpanVote, type Mine } from './SpanVote';
import { chip, line } from './style';

const SUB_LABEL: Record<string, string> = { wrong: '改字', missing: '缺字', extra: '衍字', order: '次序', punct: '標點', para: '分段', heading: '標題', note: '註文', entity: '專名', other: '其他' };
const KIND_LABEL: Record<FixKind, string> = { char: '改字', span: '一段', entity: '專名' };
const STATE_LABEL: Record<FixState, string> = { adopted: '已採納', rejected: '未採納', discussing: '討論中' };
const KINDS: FixKind[] = ['char', 'span', 'entity'];

function labelOf(g: FixGroup): string {
    return g.kind === 'entity' ? '專名' : g.kind === 'char' ? '改字' : SUB_LABEL[g.sub ?? 'other'];
}

/**
 * 讀者在閱讀頁提出的意見（改字、標點、分段、專名、缺衍），按冊列出，帶整理組的處理結果，可表態、回覆。
 * 原獨立的整冊意見頁 /feedback/text 並入這裏（12-19）。單格改字若已被 `guji pending readers` 併進待審條目，也會在上面的卡片裏出現；
 * 這裏仍全列，是因為沒有字格編號的老意見進不了條目、且處理結果只在這裏顯示。
 */
export function ReaderOpinions({ book, vol }: { book: string; vol: string }) {
    const [raw, setRaw] = useState<unknown | null | undefined>(undefined);
    const [kind, setKind] = useState<FixKind | ''>('');
    const [tallies, setTallies] = useState<Record<string, SpanTally>>({});
    useEffect(() => {
        let live = true;
        setRaw(undefined);
        loadFixes(book, vol).then((r) => { if (live) setRaw(r); });
        return () => { live = false; };
    }, [book, vol]);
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
    const shown = kind ? groups.filter((g) => g.kind === kind) : groups;
    if (raw === undefined) return null;
    return (
        <section className="mt-6" data-testid="discuss-spans" aria-label="讀者提出的意見">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 className="m-0 text-[16px]">讀者提出的意見 · 第 {volKey(vol)} 冊</h2>
                {groups.length > 0 && (
                    <div className="flex gap-2" role="tablist" aria-label="意見類別">
                        {(['', ...KINDS] as const).map((k) => (
                            <button key={k || 'all'} type="button" role="tab" aria-selected={kind === k} style={chip(kind === k)} onClick={() => setKind(k)}>{k ? KIND_LABEL[k] : '全部'}</button>
                        ))}
                    </div>
                )}
            </div>
            {raw === null && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>暫時讀不到。</p>}
            {raw !== null && groups.length === 0 && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>這一冊還沒有讀者在閱讀頁提出的意見。</p>}
            <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
                {shown.map((g: FixGroup) => {
                    const th: FixThread = threads.get(g.target) ?? EMPTY_THREAD;
                    const first = g.items[0];
                    const voteKey = spanVoteKey(g);
                    const suggestions = [...new Set(g.items.map((x) => (x.fig ? `圖形${x.alt ? `（${x.alt}）` : ''}` : x.new ?? '')).filter(Boolean))];
                    return (
                        <li key={g.key} className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="discuss-span-card">
                            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>
                                <span>{whereOf(g.at)}{g.end && g.end !== g.at ? ` 至 ${whereOf(g.end)}` : ''}</span>
                                <span>{labelOf(g)}</span>
                                <span>讀者提出 · {g.people} 人</span>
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
                            {g.items.filter((x) => x.note).map((x, i) => <p key={i} className="my-1 text-[13px]" data-no-convert style={{ color: 'var(--color-ink-2)' }}>{x.note}</p>)}
                            {voteKey && <SpanVote book={book} vol={vol} voteKey={voteKey} tally={tallies[voteKey] ?? EMPTY_TALLY} suggestion={suggestions.length === 1 ? suggestions[0] : undefined} onVoted={onVoted} />}
                            <Discussion id={g.target} vol={vol} target={g.target} th={th} book={book} hideStance={!!voteKey} />
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
