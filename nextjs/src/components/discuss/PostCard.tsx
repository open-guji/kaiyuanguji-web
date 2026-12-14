'use client';

// 讨论帖卡片（社交帖子样式）：头部（版块／书、日期、状态）、正文、底栏（回复数、展开）。
// 收起时正文只显示几行；展开后显示全文与回复串（按时间排）。最近讨论里默认收起，版块里默认展开。
import React, { useState } from 'react';
import ReplyThread from './ReplyThread';
import type { RefKind } from '@/lib/discussReply';

const line = { borderColor: 'var(--color-tint-2)' };

export default function PostCard({ id, refKind = 'feedback', head, body, replyHint = 0, defaultOpen = false, clamp = 3, children, mine = false, book = '' }: {
    id: string; refKind?: RefKind; head: React.ReactNode; body: string; replyHint?: number; defaultOpen?: boolean; clamp?: number; children?: React.ReactNode; mine?: boolean; book?: string;
}) {
    const [open, setOpen] = useState(defaultOpen);
    const [count, setCount] = useState<number | null>(null);
    const n = count ?? replyHint;
    const long = [...body].length > 80 || body.includes('\n');
    return (
        <article className="rounded border p-3 text-[14px]" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="post-card" data-open={open ? 'true' : 'false'} data-mine={mine ? 'true' : undefined}>
            <header className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{head}</header>
            <p className="og-fb-body my-2" data-testid="post-body" data-no-convert
                style={open ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } : { display: '-webkit-box', WebkitLineClamp: clamp, WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {body}
            </p>
            <footer className="flex flex-wrap items-center gap-3 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>
                <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="underline" data-testid="post-toggle">
                    {open ? '收起' : `展开${n ? ` · ${n} 条回复` : long ? '' : ' · 回复'}`}
                </button>
                {open && n > 0 && <span>{n} 条回复</span>}
            </footer>
            {open && <>{children}<ReplyThread refKind={refKind} refId={id} book={book} onCount={setCount} /></>}
        </article>
    );
}
