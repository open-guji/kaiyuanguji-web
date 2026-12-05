'use client';
// 补描述卡 /proofing/unk-desc（GM4 PUA 流程 S2，12-05）：book-text 里已落成 □（认不出的字缺部件描述、或没有任何标记）的格，
// 逐格补部件描述／改判图片字／标阙文。票走 POST /api/cellreview，kind=unk_desc（不带待审条目，要 a＋u）。
import { useState } from 'react';
import { getAid, submitReview, type ReviewChoice } from '@/lib/proofing';
import cands from './cands.json';

interface Row { book: string; vol: string; a: string; u: number; kind: string }
const ROWS = cands as Row[];
type Pick = 'unrec' | 'figure' | 'damaged';
const OPTS: { v: Pick; label: string; ph?: string }[] = [
    { v: 'unrec', label: '是个字，认不出', ph: '部件描述，如「左王右旦」' },
    { v: 'figure', label: '符号、篆字等（不是字）', ph: '图形说明（选填）' },
    { v: 'damaged', label: '阙文（磨损看不出）' },
];

function Card({ row }: { row: Row }) {
    const [pick, setPick] = useState<Pick | ''>('');
    const [text, setText] = useState('');
    const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
    const link = `/read/${row.book}/${row.vol}?u=${row.u}`;
    const submit = async () => {
        if (!pick) return;
        setState('busy');
        const t = text.trim();
        const err = await submitReview({
            book: row.book, vol: row.vol, a: row.a, u: row.u, kind: 'unk_desc', choice: pick as ReviewChoice,
            ...(pick === 'unrec' && t ? { unk: t } : {}), ...(pick === 'figure' && t ? { alt: t } : {}),
        }, getAid());
        setState(err ?? 'done');
    };
    const err = state !== 'idle' && state !== 'busy' && state !== 'done' ? state : '';
    return (
        <li data-testid="unk-card" style={{ border: '1px solid #e7e5e4', borderRadius: 6, padding: 12, margin: '10px 0', opacity: state === 'done' ? 0.55 : 1 }}>
            <div style={{ fontSize: 13, color: '#57534e' }}>
                {row.book} · {row.vol} · 格 {row.a}（u={row.u}）· {row.kind === '缺描述' ? '已判认不出，缺描述' : '没有任何标记的 □'}
                {' '}<a href={link} target="_blank" rel="noreferrer" style={{ color: '#b45309' }}>在阅读页看原图</a>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
                {OPTS.map(o => (
                    <label key={o.v} style={{ fontSize: 14 }}>
                        <input type="radio" name={`p-${row.u}-${row.book}`} checked={pick === o.v} disabled={state === 'done'} onChange={() => setPick(o.v)} /> {o.label}
                    </label>
                ))}
            </div>
            {(pick === 'unrec' || pick === 'figure') && (
                <input value={text} maxLength={60} onChange={e => setText(e.target.value)} placeholder={OPTS.find(o => o.v === pick)?.ph}
                    style={{ marginTop: 8, width: '100%', maxWidth: 360, border: '1px solid #d6d3d1', borderRadius: 4, padding: '4px 8px' }} />
            )}
            <div style={{ marginTop: 8 }}>
                <button type="button" disabled={!pick || state === 'busy' || state === 'done'} onClick={submit}
                    style={{ padding: '4px 14px', borderRadius: 4, background: pick ? '#b45309' : '#d6d3d1', color: '#fff' }}>
                    {state === 'done' ? '已提交' : state === 'busy' ? '提交中…' : '提交'}
                </button>
                {err && <span role="alert" style={{ marginLeft: 10, color: '#b91c1c', fontSize: 13 }}>{err}</span>}
            </div>
        </li>
    );
}

export default function UnkDescClient() {
    return (
        <main style={{ maxWidth: 760, margin: '0 auto', padding: '16px 12px' }}>
            <h1 style={{ fontSize: 20, fontWeight: 600 }}>补描述：认不出的字</h1>
            <p style={{ fontSize: 14, color: '#57534e' }}>
                下面 {ROWS.length} 格在书里记成了 □。点「在阅读页看原图」对照原页：是字但认不出，就写部件（如「左王右旦」）；是符号、篆形之类不是字，选第二项；磨损看不出，选阙文；拿不准就跳过，不用提交。
            </p>
            <ul style={{ listStyle: 'none', padding: 0 }}>{ROWS.map(r => <Card key={`${r.book}:${r.vol}:${r.u}`} row={r} />)}</ul>
        </main>
    );
}
