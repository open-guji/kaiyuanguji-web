'use client';

// 討論歷史：登錄會員自己提交過的判字、改字、條目討論、反饋，按時間新→舊。數據來自 /api/my-history（服務端按登錄身份取，別人看不到）。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from '@/components/common/SiteLink';
import { useConvert } from 'book-index-ui';
import { useMember } from '@/lib/use-member';
import { describe, hrefOfHistory, HISTORY_FILTERS, parseHistory, type HistoryItem } from '@/lib/myHistory';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { useDiscussTitle } from './useDiscussTitle';

const line = { borderColor: 'var(--color-tint-2)' };
const PAGE = 50;
const chip = (on: boolean): React.CSSProperties => ({
    border: '1px solid var(--color-tint-2)', borderRadius: 999, padding: '2px 10px', fontSize: 13, cursor: 'pointer',
    background: on ? 'var(--color-ink)' : 'transparent', color: on ? 'var(--color-paper)' : 'var(--color-ink)',
});
const stamp = (ts: number) => (ts ? new Date(ts).toISOString().slice(0, 16).replace('T', ' ') : '');

/** 當前這批裏出現的書名（取不到就顯示書號） */
function useTitles(books: string[]) {
    const { source } = useSource();
    const [titles, setTitles] = useState<Record<string, string>>({});
    const key = books.join(',');
    useEffect(() => {
        let live = true;
        for (const b of books) {
            if (titles[b] !== undefined) continue;
            Promise.resolve(getTransport(source).getEntry?.(b)).then((e) => { if (live && e?.title) setTitles((t) => ({ ...t, [b]: e.title })); }).catch(() => { /* 無書名就顯示書號 */ });
        }
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, source]);
    return titles;
}

/** 一句话里「…」括着的是读者选的字、改的字等数据：加 data-no-convert，简体界面也原样显示（蘇／蘓、從／从 不能并成一个字），括外的固定文本照旧随繁简转换 */
function quotedAsData(text: string): React.ReactNode {
    return text.split(/(「[^」]*」)/).map((part, i) => (i % 2 === 1 ? <span key={i} data-no-convert="">{part}</span> : part));
}

export default function DiscussHistory() {
    useDiscussTitle(['討論歷史']);
    const { state } = useMember({ verify: true });
    const { convert } = useConvert();
    const [items, setItems] = useState<HistoryItem[]>([]);
    const [total, setTotal] = useState(0);
    const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
    const [more, setMore] = useState(false);
    const [filter, setFilter] = useState('all');
    const load = useCallback(async (offset: number) => {
        if (offset) setMore(true); else setStatus('loading');
        try {
            const r = await fetch(`/api/my-history?limit=${PAGE}${offset ? `&offset=${offset}` : ''}`, { credentials: 'include', cache: 'no-store' });
            const page = r.ok ? parseHistory(await r.json().catch(() => null)) : null;
            if (!page) { setStatus('error'); return; }
            setItems((cur) => (offset ? [...cur, ...page.items] : page.items));
            setTotal(page.total);
            setStatus('ok');
        } catch { setStatus('error'); } finally { setMore(false); }
    }, []);
    useEffect(() => { if (state.status === 'member') void load(0); }, [state.status, load]);
    const kinds = HISTORY_FILTERS.find((f) => f.id === filter)?.kinds ?? [];
    const shown = useMemo(() => items.filter((i) => kinds.includes(i.t)), [items, kinds]);
    const titles = useTitles([...new Set(shown.map((i) => i.book).filter(Boolean))].slice(0, 30));
    const counts = useMemo(() => Object.fromEntries(HISTORY_FILTERS.map((f) => [f.id, items.filter((i) => f.kinds.includes(i.t)).length])), [items]);
    let lastDay = '';
    return (
        <main className="min-w-0 flex-1" data-testid="discuss-history">
            <h1 className="m-0 text-[24px]">討論歷史</h1>
            <p className="mt-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>你登錄後提交過的判字、改字、條目討論和反饋，按時間排，只有你自己看得到。登錄前以匿名身份提交的不在這裏。</p>
            {state.status === 'loading' && <p>讀取中…</p>}
            {state.status === 'anon' && <p data-testid="history-login">登錄後才能看到自己的討論歷史。<Link href="/register" className="underline">去登錄</Link></p>}
            {state.status === 'member' && (
                <>
                    <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="歷史類別">
                        {HISTORY_FILTERS.map((f) => (
                            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} style={chip(filter === f.id)} onClick={() => setFilter(f.id)}>{f.label} {counts[f.id]}</button>
                        ))}
                    </div>
                    {status === 'loading' && <p>讀取中…</p>}
                    {status === 'error' && <p role="alert">暫時讀不到，請稍後再試。</p>}
                    {status === 'ok' && shown.length === 0 && <p className="text-[14px]" style={{ color: 'var(--color-ink-3)' }}>{items.length === 0 ? '還沒有提交記錄。在書裏判字、改字或在討論區發言後，會出現在這裏。' : '這一類還沒有記錄。'}</p>}
                    {status === 'ok' && <ol className="m-0 mt-3 list-none p-0" data-testid="history-list">
                        {shown.map((it, i) => {
                            const d = describe(it);
                            const day = stamp(it.ts).slice(0, 10); const head = day !== lastDay; lastDay = day;
                            return (
                                <li key={`${it.t}-${it.ts}-${i}`} className="mb-2">
                                    {head && <div className="mb-1 mt-3 text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{day}</div>}
                                    <div className="rounded border p-3 text-[14px]" style={{ ...line, backgroundColor: 'var(--color-raise)' }}>
                                        <div className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>
                                            {d.tag}{it.book && <> · <Link href={hrefOfHistory(it)} className="underline">{convert(titles[it.book] || it.book)}{it.vol ? ` · 第 ${it.vol.replace(/^vol/i, '').replace(/^0+(?=.)/, '')} 冊` : ''}</Link></>}
                                            {it.ts ? ` · ${stamp(it.ts).slice(11)}` : ''}
                                        </div>
                                        <div className="mt-1">{it.t === 'feedback' ? <Link href={hrefOfHistory(it)} className="underline">{quotedAsData(d.head)}</Link> : quotedAsData(d.head)}</div>
                                        {d.body && <p className="og-fb-body my-1 text-[13px]" data-no-convert style={{ color: 'var(--color-ink-2)' }}>{d.body.length > 200 ? `${d.body.slice(0, 200)}…` : d.body}</p>}
                                        {it.t === 'feedback' && it.reply && <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-2)' }}>站方回覆：{it.reply}</p>}
                                    </div>
                                </li>
                            );
                        })}
                    </ol>}
                    {status === 'ok' && items.length < total && (
                        <button type="button" disabled={more} className="mt-2 rounded border px-3 py-1.5 text-[14px]" style={line} onClick={() => load(items.length)}>{more ? '讀取中…' : '再看更早的'}</button>
                    )}
                </>
            )}
        </main>
    );
}
