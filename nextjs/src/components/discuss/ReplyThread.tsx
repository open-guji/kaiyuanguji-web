'use client';

// 一個帖子下的回覆串：按時間從舊到新排，站方回覆帶「站方」標記；自己發的回覆可改可刪；底部寫回復。
// 數據在 Worker 的 discuss_reply 表（經 /api/discuss-reply），掛在 (refKind, refId) 上。
import React, { useEffect, useState } from 'react';
import { addReply, deleteReply, editReply, keyOf, listReplies, type RefKind, type ReplyRow } from '@/lib/discussReply';
import { useMember } from '@/lib/use-member';
import { NAME_MAX, REPLY_MAX } from '@/lib/fixes';

const line = { borderColor: 'var(--color-tint-2)' };
const NAME_KEY = 'kyg-th-name';
const readName = () => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } };

/** 回覆時間：今年內寫「月-日 時:分」，跨年帶年份 */
export function formatReplyTime(ms: number, now = new Date()): string {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    const md = `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return d.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}-${md} ${hm}`;
}

export default function ReplyThread({ refKind, refId, book = '', volume = '', onCount }: { refKind: RefKind; refId: string; book?: string; volume?: string; onCount?: (n: number) => void }) {
    const { state } = useMember({ verify: true });
    const memberName = state.status === 'member' ? (state.member.nickname || state.member.code || '') : '';
    const [rows, setRows] = useState<ReplyRow[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [name, setName] = useState('');
    const [text, setText] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
    useEffect(() => { setName(readName()); }, []);
    useEffect(() => {
        let live = true;
        listReplies(refKind, refId).then((r) => { if (!live) return; if (r === null) setFailed(true); setRows(r ?? []); });
        return () => { live = false; };
    }, [refKind, refId]);
    useEffect(() => { if (rows) onCount?.(rows.length); }, [rows, onCount]);
    const who = memberName || name.trim();
    const send = async () => {
        if (busy || !who || !text.trim()) return;
        setBusy(true); setErr('');
        const r = await addReply({ kind: refKind, id: refId, book, volume, name: who, text: text.trim() });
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
    const remove = async (id: string) => {
        if (busy) return;
        setBusy(true); setErr('');
        const e = await deleteReply(id);
        setBusy(false);
        if (e) { setErr(e); return; }
        setRows((m) => (m ?? []).filter((r) => r.id !== id));
    };
    return (
        <div className="mt-3 border-t pt-3 text-[14px]" style={line} data-testid="reply-thread">
            {rows === null && <p className="m-0" style={{ color: 'var(--color-ink-3)' }}>讀取中…</p>}
            {failed && <p className="m-0" role="alert" style={{ color: 'var(--color-cinnabar, #b33)' }}>回覆暫時讀不到，請稍後再試。</p>}
            {rows && rows.length === 0 && !failed && <p className="m-0 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>還沒有回覆，來寫第一條。</p>}
            <ol className="m-0 list-none p-0">
                {(rows ?? []).map((r) => (
                    <li key={r.id} className="py-2" data-testid="reply-item" style={r.staff ? { borderLeft: '3px solid var(--color-zhu, #8b2e2e)', paddingLeft: 10 } : undefined}>
                        <div className="flex flex-wrap items-baseline gap-2 text-[12px]" style={{ color: 'var(--color-ink-3)' }}>
                            <b className="text-[13px]" data-no-convert style={{ color: 'var(--color-ink)' }}>{r.name || '匿名'}</b>
                            {r.staff && <span className="rounded border px-1 text-[11px]" style={line}>站方</span>}
                            <time dateTime={new Date(r.ts).toISOString()}>{formatReplyTime(r.ts)}</time>
                            {r.edited_ts ? <span>已修改</span> : null}
                            {keyOf(r.id) && editing?.id !== r.id && (
                                <span className="ml-auto">
                                    <button type="button" className="underline" onClick={() => setEditing({ id: r.id, text: r.text })}>改</button>
                                    <button type="button" className="ml-2 underline" disabled={busy} onClick={() => remove(r.id)}>刪</button>
                                </span>
                            )}
                        </div>
                        {editing?.id === r.id ? (
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                                <input value={editing.text} maxLength={REPLY_MAX} onChange={(e) => setEditing({ id: r.id, text: e.target.value })} aria-label="修改回覆" className="min-w-[200px] flex-1 rounded border px-2 py-1" style={line} />
                                <button type="button" disabled={busy} onClick={saveEdit} className="rounded border px-2 py-1" style={line}>保存</button>
                                <button type="button" onClick={() => setEditing(null)} className="rounded border px-2 py-1" style={line}>取消</button>
                            </div>
                        ) : (
                            <p className="my-1" data-no-convert style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.text}</p>
                        )}
                    </li>
                ))}
            </ol>
            <div className="mt-2 flex flex-wrap items-center gap-2">
                {!memberName && <input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="稱呼" aria-label="稱呼" className="w-[90px] rounded border px-2 py-1" style={line} />}
                <input value={text} maxLength={REPLY_MAX} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(); }}
                    placeholder="寫回復（Ctrl+Enter 發送）" aria-label="回覆內容" className="min-w-[200px] flex-1 rounded border px-2 py-1" style={line} />
                <button type="button" disabled={busy || !who || !text.trim()} onClick={send} className="rounded border px-3 py-1" style={line}>發送</button>
            </div>
            {err && <p className="mt-1 text-[12px]" style={{ color: 'var(--color-cinnabar, #b33)' }} role="alert">{err}</p>}
        </div>
    );
}
