'use client';

// 讨论区首页中间栏：最近的讨论话题，按时间新→旧的一条时间线（公开反馈＋各书最近有动静）。
import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { FEEDBACK_API, normalizeResourceId } from '@/lib/feedback';
import { useFeedback } from '@/components/feedback/FeedbackProvider';
import { useConvert } from 'book-index-ui';
import { boardLabel, boardOf } from '@/lib/discuss-boards';
import { useActiveBooks } from './useActiveBooks';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import PostCard from '@/components/discuss/PostCard';
import FeedbackImages from '@/components/feedback/FeedbackImages';

const line = { borderColor: 'var(--color-tint-2)' };

export interface FbRow { id: string; type: string; status: string; content: string; resourceId?: string; createdAt?: string; reply?: string; comments?: unknown[]; imageCount?: number }
export interface TimelineEvent { key: string; at: number; kind: 'feedback' | 'book'; fb?: FbRow; book?: string; open?: number; done?: number }

const ts = (s?: string) => { const n = s ? Date.parse(s) : NaN; return Number.isFinite(n) ? n : 0; };

/** 把公开反馈与各书最近动静合成一条时间线（新→旧）；没有时间的不进时间线 */
export function buildTimeline(fbs: FbRow[], books: { book: string; open: number; done: number; last?: string }[]): TimelineEvent[] {
    const out: TimelineEvent[] = [];
    for (const f of fbs) { const at = ts(f.createdAt); if (at) out.push({ key: `f${f.id}`, at, kind: 'feedback', fb: f }); }
    for (const b of books) { const at = ts(b.last); if (at) out.push({ key: `b${b.book}`, at, kind: 'book', book: b.book, open: b.open, done: b.done }); }
    return out.sort((a, b) => b.at - a.at);
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

export default function DiscussHome() {
    const { open } = useFeedback();
    const { rows, titles } = useActiveBooks();
    const { convert } = useConvert();
    const { source } = useSource();
    const [fbTitles, setFbTitles] = useState<Record<string, string>>({});
    const [fbs, setFbs] = useState<FbRow[] | null | undefined>(undefined);
    useEffect(() => {
        let live = true;
        fetch(`${FEEDBACK_API}?limit=30`).then((r) => r.json()).then((d) => { if (live) setFbs(d?.success ? (d.items ?? []) : null); }).catch(() => { if (live) setFbs(null); });
        return () => { live = false; };
    }, []);
    // 反馈指向的书：不一定在「最近有动静的书」里，单独查书名（同一本只查一次）
    useEffect(() => {
        let live = true;
        const ids = [...new Set((fbs ?? []).map((f) => normalizeResourceId(f.resourceId)).filter(Boolean))].slice(0, 40);
        for (const id of ids) {
            Promise.resolve(getTransport(source).getEntry?.(id)).then((e) => { if (live && e?.title) setFbTitles((t) => ({ ...t, [id]: e.title })); }).catch(() => { /* 查不到就显示书号 */ });
        }
        return () => { live = false; };
    }, [fbs, source]);
    const events = useMemo(() => buildTimeline(fbs ?? [], rows ?? []).slice(0, 40), [fbs, rows]);
    const loading = fbs === undefined || rows === undefined;
    let lastDay = '';
    return (
        <section data-testid="discuss-home" className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3">
                <h1 className="m-0 text-[24px]" style={{ fontFamily: 'var(--font-serif)' }}>最近讨论</h1>
                <button type="button" className="ml-auto rounded border px-3 py-1.5 text-[14px]" style={line} onClick={() => open({ context: null })}>发起讨论</button>
            </div>
            <p className="mt-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>各书里的字、元数据，和版块里的意见，按时间排。左边可按版块或书进入。</p>
            {loading && <p>读取中…</p>}
            {!loading && fbs === null && rows === null && <p role="alert">暂时读不到，请稍后再试。</p>}
            {!loading && events.length === 0 && !(fbs === null && rows === null) && <p className="text-[14px]" style={{ color: 'var(--color-ink-3)' }}>暂时还没有新的讨论。</p>}
            <ol className="m-0 mt-3 list-none border-l p-0 pl-4" style={line} data-testid="discuss-timeline">
                {events.map((e) => {
                    const d = day(e.at); const head = d !== lastDay; lastDay = d;
                    const rid = e.fb ? normalizeResourceId(e.fb.resourceId) : '';
                    return (
                        <li key={e.key} className="relative pb-4">
                            <span aria-hidden="true" className="absolute -left-[21px] top-[7px] h-2.5 w-2.5 rounded-full" style={{ background: e.kind === 'book' ? 'var(--color-zhu)' : 'var(--color-ink-3)' }} />
                            {head && <div className="mb-1 text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{d}</div>}
                            {e.kind === 'book' ? (
                                <div className="text-[14px]">
                                    <Link href={`/discuss?book=${e.book}`} className="text-[15px]">{convert(titles[e.book!] || e.book!)}</Link>
                                    <span className="ml-3 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>有新进展 · 待处理 {e.open} · 已处理 {e.done}</span>
                                </div>
                            ) : (
                                <PostCard id={e.fb!.id} refKind="feedback" body={e.fb!.content} replyHint={(e.fb!.reply ? 1 : 0) + (e.fb!.comments?.length ?? 0)}
                                    head={<>
                                        <Link href={`/discuss?board=${boardOf(e.fb!.type)}`} className="underline">{boardLabel(e.fb!.type)}</Link>
                                        {rid && <> · 《<Link href={`/discuss?book=${rid}&tab=meta`} className="underline">{convert(fbTitles[rid] || titles[rid] || rid)}</Link>》</>}
                                        {' · '}{new Date(e.at).toISOString().slice(0, 10)}
                                    </>}>
                                    <FeedbackImages id={e.fb!.id} count={e.fb!.imageCount} />
                                </PostCard>
                            )}
                        </li>
                    );
                })}
            </ol>
        </section>
    );
}
