'use client';

import React, { useEffect, useState } from 'react';
import { NAME_MAX, REPLY_MAX, submitThread, type Stance } from '@/lib/fixes';
import { useMember } from '@/lib/use-member';
import { line, chip } from './style';
import { addReply, deleteReply, editReply, keyOf, listReplies, refOf, type ReplyRow } from '@/lib/discussReply';

const NAME_KEY = 'kyg-th-name';
const readName = () => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } };
const stanceKey = (id: string) => `kyg-stance:item:${id}`;
const readStance = (id: string): Stance | null => { try { const v = localStorage.getItem(stanceKey(id)); return v === 'agree' || v === 'disagree' ? v : null; } catch { return null; } };

/** 條目下的討論：同意／有不同看法（一人一票可改，數字當場變；`hideStance` 時不顯示，改由 SpanVote 表態）與回覆；回覆匿名讀者填稱呼，登錄會員用暱稱。 */
export function Discussion({ id, vol, target, th, book, rn = 0, hideStance = false }: { id: string; vol: string; target: string; th?: { agree: number; disagree: number; replies: { name: string; text: string }[] }; book: string; rn?: number; hideStance?: boolean }) {
    const { state } = useMember({ verify: true });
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
    const rawOld = th?.replies ?? [];                                   // 舊存儲（web_inbox thread）裏的回覆，只讀
    // 新表（discuss-reply）與舊存儲雙寫/鏡像時同一條回覆會兩處都有；已讀到新表時以新表為準（有站方標記與改/刪按鈕），過濾掉重複的舊行
    const old = rows
        ? rawOld.filter((o) => !rows.some((r) => r.name === o.name && r.text === o.text))
        : rawOld;
    const count = old.length + (rows ? rows.length : rn);
    return (
        <div className="mt-2 border-t pt-2 text-[13px]" style={line} data-testid="discuss-thread">
            <div className="flex flex-wrap items-center gap-2">
                {!hideStance && <>
                    <button type="button" disabled={busy} onClick={() => vote('agree')} aria-pressed={stance === 'agree'} style={chip(stance === 'agree')}>同意 {counts.a}</button>
                    <button type="button" disabled={busy} onClick={() => vote('disagree')} aria-pressed={stance === 'disagree'} style={chip(stance === 'disagree')}>有不同看法 {counts.d}</button>
                </>}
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
