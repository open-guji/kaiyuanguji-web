'use client';
// 参校本二遍复核卡：书文字 vs 参校字，三选一（照书文／照参校字／另写一字）加「看不清」。点选即提交，沿用 /api/cellreview kind=ref_review（不带 item，要 a＋u）。
// 字一律原码位显示，按钮下注 U+XXXX；缺字不换相近字。参校本没有字形图，原图在阅读页（?u=）。
import { useEffect, useState } from 'react';
import { PROOF_BASE, getAid, submitReview, type ReviewChoice } from '@/lib/proofing';

export interface RefRow {
    set?: string; ref?: string; vol: string; a: string; u: number;
    book_c: string; ref_c: string; ctx_book?: string; ctx_ref?: string; group?: string;
}

export function parseRefRows(raw: unknown): RefRow[] | null {
    if (!Array.isArray(raw)) return null;
    return raw.filter((r): r is RefRow => !!r && typeof r.a === 'string' && Number.isInteger(r.u) && typeof r.book_c === 'string' && typeof r.ref_c === 'string' && typeof r.vol === 'string');
}

export const cp = (c: string): string => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

/** 上下文里把差异字标红（找不到就原样） */
function Ctx({ text, mark }: { text?: string; mark: string }) {
    if (!text) return null;
    const i = text.indexOf(mark);
    if (i < 0) return <>{text}</>;
    return <>{text.slice(0, i)}<b style={{ color: '#dc2626' }}>{mark}</b>{text.slice(i + mark.length)}</>;
}

function Card({ book, row }: { book: string; row: RefRow }) {
    const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
    const [custom, setCustom] = useState('');
    const send = async (choice: 'book' | 'ref' | 'char' | 'unclear', ch?: string) => {
        setState('busy');
        const err = await submitReview({
            kind: 'ref_review', book, vol: row.vol, a: row.a, u: row.u, choice: choice as ReviewChoice,
            ...(row.set ? { set: row.set } : {}), ...(row.ref ? { ref: row.ref } : {}), book_c: row.book_c, ref_c: row.ref_c,
            ...(ch ? { char: ch } : {}),
        } as unknown as Parameters<typeof submitReview>[0], getAid());
        setState(err ?? 'done');
    };
    const busy = state === 'busy' || state === 'done';
    const err = state !== 'idle' && state !== 'busy' && state !== 'done' ? state : '';
    const big = { fontSize: 40, lineHeight: 1.2 } as const;
    const btn = { padding: '8px 14px', borderRadius: 6, border: '1px solid #d6d3d1', background: '#fff' } as const;
    return (
        <li data-testid="ref-card" style={{ border: '1px solid #e7e5e4', borderRadius: 8, padding: 12, margin: '12px 0', opacity: state === 'done' ? 0.55 : 1 }}>
            <div style={{ fontSize: 12, color: '#78716c' }}>
                参校本二遍{row.ref ? `·${row.ref}` : ''} · 册 {row.vol} · 格 {row.a}（u={row.u}）{row.group ? ` · ${row.group}` : ''}
                {' '}<a href={`/read/${book}/${row.vol}?u=${row.u}`} target="_blank" rel="noreferrer" style={{ color: '#b45309' }}>在阅读页看原图</a>
            </div>
            <div style={{ display: 'flex', gap: 24, margin: '8px 0' }}>
                <div style={{ textAlign: 'center' }}><div style={big}>{row.book_c}</div><div style={{ fontSize: 11, color: '#78716c' }}>书文 {cp(row.book_c)}</div></div>
                <div style={{ textAlign: 'center' }}><div style={big}>{row.ref_c}</div><div style={{ fontSize: 11, color: '#78716c' }}>参校 {cp(row.ref_c)}</div></div>
            </div>
            <div style={{ fontSize: 14, color: '#44403c' }}>书文：<Ctx text={row.ctx_book} mark={row.book_c} /></div>
            <div style={{ fontSize: 14, color: '#44403c' }}>参校：<Ctx text={row.ctx_ref} mark={row.ref_c} /></div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' }}>
                <button type="button" disabled={busy} onClick={() => send('book')} style={btn}>照书文「{row.book_c}」</button>
                <button type="button" disabled={busy} onClick={() => send('ref')} style={btn}>照参校字「{row.ref_c}」</button>
                <input value={custom} maxLength={4} onChange={(e) => setCustom(e.target.value)} placeholder="另写一字" aria-label="另写一字" disabled={busy}
                    style={{ width: 80, border: '1px solid #d6d3d1', borderRadius: 4, padding: '6px 8px' }} />
                <button type="button" disabled={busy || [...custom.trim()].length !== 1} onClick={() => send('char', custom.trim())} style={btn}>用这个字</button>
                <button type="button" disabled={busy} onClick={() => send('unclear')} style={btn}>看不清</button>
                {state === 'done' && <span style={{ fontSize: 13, color: '#16a34a' }}>已提交</span>}
                {err && <span role="alert" style={{ fontSize: 13, color: '#b91c1c' }}>{err}</span>}
            </div>
        </li>
    );
}

export default function RefReviewClient({ book, vol }: { book: string; vol: string }) {
    const [rows, setRows] = useState<RefRow[] | null | 'loading'>('loading');
    useEffect(() => {
        let dead = false;
        (async () => {
            try {
                const res = await fetch(`${PROOF_BASE}/${encodeURIComponent(book)}/ref_review/${encodeURIComponent(vol)}.json`);
                const r = res.ok ? parseRefRows(await res.json()) : null;
                if (!dead) setRows(r);
            } catch { if (!dead) setRows(null); }
        })();
        return () => { dead = true; };
    }, [book, vol]);
    return (
        <main style={{ maxWidth: 760, margin: '0 auto', padding: '16px 12px' }}>
            <h1 style={{ fontSize: 20, fontWeight: 600 }}>参校本复核</h1>
            {rows === 'loading' ? <p>读取中…</p> : rows === null ? <p role="alert">这一册还没有参校复核数据。</p> : (
                <>
                    <p style={{ fontSize: 14, color: '#57534e' }}>共 {rows.length} 格：书文与独立参校本这一格不同。点「在阅读页看原图」对照原书，选哪个对；看不清就选「看不清」，会放回待审。</p>
                    <ul style={{ listStyle: 'none', padding: 0 }}>{rows.map((r) => <Card key={`${r.a}:${r.u}`} book={book} row={r} />)}</ul>
                </>
            )}
        </main>
    );
}
