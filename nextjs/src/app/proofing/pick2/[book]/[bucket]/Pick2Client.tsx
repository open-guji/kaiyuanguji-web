'use client';
// 二选一审核卡（GUJI-786）：一格一卡，单字大图（上下各外扩半字，不带整列），参校字／机器字两个大按钮，
// 另有「都不是（输入）」「切分有问题」「看不清」。不预选、不显示机器分／倾向。键盘 1／2 选左右、3 都不是、4 切分、5 看不清。
// 左右位置按 book:u 哈希定（可复现），票里记 order。票走 /api/cellreview kind=pick2，字一律原码位。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PROOF_BASE, getAid, submitReview, type ReviewChoice } from '@/lib/proofing';
import { loadPageImage } from '@/components/proof/CellCrop';

export interface Pick2Row {
    vol: string; a: string; u: number; ref_c: string; ch_c: string;
    cat?: string; pair?: string;
    /** 整页书影地址（同校对页的页图，可带 #bimwarp=）与格框 [x,y,w,h]（页图坐标，按 canvasWidth 宽计） */
    page_img: string; box: [number, number, number, number]; canvasWidth: number;
}
/** 票的 choice 与 GM4 `guji pick2 votes` 一致：ref＝参校字；char＝机器字（带 char＝机器字本身）；other＝都不是并写字；split／unclear 只记票 */
export type Pick2Choice = 'ref' | 'char' | 'other' | 'split' | 'unclear';

export function parsePick2Rows(raw: unknown): Pick2Row[] | null {
    if (!Array.isArray(raw)) return null;
    return raw.filter((r): r is Pick2Row => !!r && typeof r.vol === 'string' && typeof r.a === 'string' && Number.isInteger(r.u)
        && typeof r.ref_c === 'string' && typeof r.ch_c === 'string' && typeof r.page_img === 'string'
        && Array.isArray(r.box) && r.box.length === 4 && r.box.every((n: unknown) => typeof n === 'number') && typeof r.canvasWidth === 'number');
}

/** 类别 → 字对 → 册 → 格号；缺 cat／pair 的排最后 */
export function sortPick2(rows: Pick2Row[]): Pick2Row[] {
    const k = (s?: string) => s ?? '￿';
    return [...rows].sort((x, y) => k(x.cat).localeCompare(k(y.cat)) || k(x.pair).localeCompare(k(y.pair)) || x.vol.localeCompare(y.vol) || x.u - y.u);
}

/** 左右顺序：按 book:vol:u 哈希定，同一格每次一样；true＝参校字在左 */
export function refOnLeft(book: string, vol: string, u: number): boolean {
    let h = 5381;
    for (const ch of `${book}:${vol}:${u}`) h = ((h * 33) ^ (ch.codePointAt(0) ?? 0)) >>> 0;
    return (h & 1) === 0;
}

export const cp = (c: string): string => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

/** 裁出这一格：高方向上下各外扩半个格高，宽方向只取格宽（不带邻字） */
export function cropRectHalf(box: [number, number, number, number], canvasWidth: number, imgW: number, imgH: number): [number, number, number, number] {
    const f = imgW / canvasWidth;
    const [x, y, w, h] = box;
    const sy = Math.max(0, (y - h / 2) * f);
    const ey = Math.min(imgH, (y + h + h / 2) * f);
    const sx = Math.max(0, x * f);
    const ex = Math.min(imgW, (x + w) * f);
    return [sx, sy, Math.max(1, ex - sx), Math.max(1, ey - sy)];
}

function BigCell({ row }: { row: Pick2Row }) {
    const [el, setEl] = useState<HTMLCanvasElement | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!el) return;
        let dead = false;
        loadPageImage(row.page_img).then((img) => {
            if (dead) return;
            if (!img) return setFailed(true);
            const [sx, sy, sw, sh] = cropRectHalf(row.box, row.canvasWidth, img.naturalWidth, img.naturalHeight);
            const scale = Math.min(4, 240 / Math.max(sw, sh));
            el.width = Math.max(1, Math.round(sw * scale));
            el.height = Math.max(1, Math.round(sh * scale));
            el.getContext('2d')?.drawImage(img, sx, sy, sw, sh, 0, 0, el.width, el.height);
        });
        return () => { dead = true; };
    }, [el, row]);
    if (failed) return <div style={{ color: '#999', fontSize: 12 }}>原图加载失败</div>;
    return <canvas ref={setEl} aria-label="这一格的原图" style={{ maxHeight: 240, maxWidth: '100%', background: '#eee' }} />;
}

function Card({ book, row, order, onDone }: { book: string; row: Pick2Row; order: 'ref_left' | 'machine_left'; onDone: () => void }) {
    const [state, setState] = useState<'idle' | 'busy' | string>('idle');
    const [other, setOther] = useState(false);
    const [custom, setCustom] = useState('');
    const send = useCallback(async (choice: Pick2Choice, ch?: string) => {
        setState('busy');
        const err = await submitReview({
            kind: 'pick2', book, vol: row.vol, a: row.a, u: row.u, choice: choice as unknown as ReviewChoice,
            ref_c: row.ref_c, ch_c: row.ch_c, order, pick2: true, ...(choice === 'char' ? { char: row.ch_c } : ch ? { char: ch } : {}),
        } as unknown as Parameters<typeof submitReview>[0], getAid());
        if (err) setState(err); else onDone();
    }, [book, row, order, onDone]);
    const busy = state === 'busy';
    const btn = { padding: '12px 22px', borderRadius: 8, border: '1px solid #d6d3d1', background: '#fff', fontSize: 28, minWidth: 120 } as const;
    const small = { padding: '8px 14px', borderRadius: 6, border: '1px solid #d6d3d1', background: '#fff' } as const;
    const refBtn = (
        <button key="ref" type="button" disabled={busy} onClick={() => send('ref')} style={btn} data-testid="pick-ref">
            {row.ref_c}<div style={{ fontSize: 11, color: '#78716c' }}>参校字 {cp(row.ref_c)}</div>
        </button>
    );
    const machBtn = (
        <button key="mach" type="button" disabled={busy} onClick={() => send('char')} style={btn} data-testid="pick-machine">
            {row.ch_c}<div style={{ fontSize: 11, color: '#78716c' }}>机器字 {cp(row.ch_c)}</div>
        </button>
    );
    useEffect(() => {
        const h = (e: KeyboardEvent) => {
            if (busy || (e.target instanceof HTMLInputElement)) return;
            if (e.key === '1') send(order === 'ref_left' ? 'ref' : 'char');
            else if (e.key === '2') send(order === 'ref_left' ? 'char' : 'ref');
            else if (e.key === '3') setOther(true);
            else if (e.key === '4') send('split');
            else if (e.key === '5') send('unclear');
        };
        window.addEventListener('keydown', h);
        return () => window.removeEventListener('keydown', h);
    }, [busy, order, send]);
    const err = state !== 'idle' && state !== 'busy' ? state : '';
    return (
        <section data-testid="pick2-card" style={{ border: '1px solid #e7e5e4', borderRadius: 10, padding: 16 }}>
            <div style={{ fontSize: 12, color: '#78716c', marginBottom: 8 }}>
                册 {row.vol} · 格 {row.a}（u={row.u}）{row.pair ? ` · ${row.pair}` : ''}
                {' '}<a href={`/read/${book}/${row.vol}?u=${row.u}`} target="_blank" rel="noreferrer" style={{ color: '#b45309' }}>在阅读页看整页</a>
            </div>
            <div style={{ textAlign: 'center', margin: '8px 0 16px' }}><BigCell row={row} /></div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 20 }}>
                {order === 'ref_left' ? [refBtn, machBtn] : [machBtn, refBtn]}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 14, alignItems: 'center' }}>
                {other ? (
                    <>
                        <input autoFocus value={custom} maxLength={4} onChange={(e) => setCustom(e.target.value)} placeholder="写出这个字" aria-label="都不是，写出这个字"
                            style={{ width: 100, border: '1px solid #d6d3d1', borderRadius: 4, padding: '6px 8px' }} />
                        <button type="button" disabled={busy || [...custom.trim()].length !== 1} onClick={() => send('other', custom.trim())} style={small}>提交</button>
                        <button type="button" disabled={busy} onClick={() => setOther(false)} style={small}>取消</button>
                    </>
                ) : (
                    <button type="button" disabled={busy} onClick={() => setOther(true)} style={small}>都不是（3）</button>
                )}
                <button type="button" disabled={busy} onClick={() => send('split')} style={small}>切分有问题（4）</button>
                <button type="button" disabled={busy} onClick={() => send('unclear')} style={small}>看不清（5）</button>
            </div>
            {err && <p role="alert" style={{ color: '#b91c1c', fontSize: 13, textAlign: 'center' }}>{err}</p>}
        </section>
    );
}

export default function Pick2Client({ book, bucket }: { book: string; bucket: string }) {
    const [rows, setRows] = useState<Pick2Row[] | null | 'loading'>('loading');
    const [idx, setIdx] = useState(0);
    useEffect(() => {
        let dead = false;
        (async () => {
            try {
                const res = await fetch(`${PROOF_BASE}/${encodeURIComponent(book)}/pick2/${encodeURIComponent(bucket)}.json`);
                const r = res.ok ? parsePick2Rows(await res.json()) : null;
                if (!dead) setRows(r ? sortPick2(r) : null);
            } catch { if (!dead) setRows(null); }
        })();
        return () => { dead = true; };
    }, [book, bucket]);
    const next = useCallback(() => setIdx((i) => i + 1), []);
    const row = useMemo(() => (Array.isArray(rows) ? rows[idx] : undefined), [rows, idx]);
    return (
        <main style={{ maxWidth: 560, margin: '0 auto', padding: '16px 12px' }}>
            <h1 style={{ fontSize: 20, fontWeight: 600 }}>二选一审核</h1>
            {rows === 'loading' ? <p>读取中…</p> : rows === null ? <p role="alert">这批还没有二选一数据。</p> : (
                <>
                    <p style={{ fontSize: 14, color: '#57534e' }}>第 {Math.min(idx + 1, rows.length)}／共 {rows.length} 格。看图，选图上写的是哪个字；图上两个都不是就选「都不是」；格切坏了选「切分有问题」。</p>
                    {row ? <Card key={`${row.vol}:${row.u}`} book={book} row={row} order={refOnLeft(book, row.vol, row.u) ? 'ref_left' : 'machine_left'} onDone={next} />
                        : <p role="status">这批做完了，谢谢。</p>}
                </>
            )}
        </main>
    );
}
