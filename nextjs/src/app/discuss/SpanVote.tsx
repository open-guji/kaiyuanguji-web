'use client';

import React, { useEffect, useState } from 'react';
import { submitSpanVote, type SpanChoice, type SpanTally } from '@/lib/spanVote';
import { chip, line } from './style';

const mineKey = (book: string, vol: string, key: string) => `kyg-sv:${book}:${vol}:${key}`;
type Mine = { choice: SpanChoice; text?: string };
const readMine = (k: string): Mine | null => {
    try { const j = JSON.parse(localStorage.getItem(k) ?? 'null') as Mine | null; return j && ['adopt', 'keep', 'other'].includes(j.choice) ? j : null; } catch { return null; }
};

/**
 * 一處讀者意見的表態：採納讀者建議／保持原文／另有寫法（可寫出來）。一人一票可改；票數當場變。
 * 票只是參考，不會自動改書（落不落由整理組定）。`suggestion` 只在讀者建議唯一時給，才有「採納」一項。
 */
export type { Mine };
export function SpanVote({ book, vol, voteKey, tally, suggestion, onVoted }: { book: string; vol: string; voteKey: string; tally: SpanTally; suggestion?: string; onVoted: (key: string, prev: Mine | null, next: Mine) => void }) {
    const [mine, setMine] = useState<Mine | null>(null);
    const [typing, setTyping] = useState(false);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    useEffect(() => { const m = readMine(mineKey(book, vol, voteKey)); setMine(m); setText(m?.choice === 'other' ? m.text ?? '' : ''); }, [book, vol, voteKey]);
    const cast = async (next: Mine) => {
        if (busy || (mine && mine.choice === next.choice && mine.text === next.text)) return;
        setBusy(true); setErr('');
        const e = await submitSpanVote({ book, vol, key: voteKey, choice: next.choice, text: next.text });
        setBusy(false);
        if (e) { setErr(e); return; }
        try { localStorage.setItem(mineKey(book, vol, voteKey), JSON.stringify(next)); } catch { /* 存不了就算了 */ }
        onVoted(voteKey, mine, next);
        setMine(next);
        setTyping(false);
    };
    return (
        <div className="mt-2 text-[13px]" data-testid="span-vote">
            <div className="flex flex-wrap items-center gap-2">
                {suggestion !== undefined && (
                    <button type="button" disabled={busy} aria-pressed={mine?.choice === 'adopt'} style={chip(mine?.choice === 'adopt')} onClick={() => cast({ choice: 'adopt' })}>採納建議 {tally.adopt}</button>
                )}
                <button type="button" disabled={busy} aria-pressed={mine?.choice === 'keep'} style={chip(mine?.choice === 'keep')} onClick={() => cast({ choice: 'keep' })}>保持原文 {tally.keep}</button>
                <button type="button" disabled={busy} aria-pressed={mine?.choice === 'other'} style={chip(mine?.choice === 'other')} onClick={() => setTyping((t) => !t)}>另有寫法 {tally.other}</button>
            </div>
            {typing && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                    <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder="你認為該怎麼寫" aria-label="另有寫法" className="min-w-[200px] flex-1 rounded border px-2 py-1" style={line} />
                    <button type="button" disabled={busy || !text.trim()} onClick={() => cast({ choice: 'other', text: text.trim() })} className="rounded border px-2 py-1" style={line}>投票</button>
                </div>
            )}
            {tally.texts.length > 0 && (
                <p className="my-1 text-[12px]" style={{ color: 'var(--color-ink-3)' }} data-no-convert>
                    {tally.texts.map((t) => `「${t.text}」×${t.n}`).join('　')}
                </p>
            )}
            {err && <p className="mt-1 text-[12px]" style={{ color: 'var(--color-cinnabar, #b33)' }} role="alert">{err}</p>}
        </div>
    );
}
