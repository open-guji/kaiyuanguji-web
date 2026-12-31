'use client';

// 討論區左欄：版塊、正在被討論的書、按書號直達。首頁與版塊頁共用，點一項換右邊內容，左欄不動。
import React, { useState } from 'react';
import Link from '@/components/common/SiteLink';
import { useRouter } from 'next/navigation';
import { useConvert } from 'book-index-ui';
import { BOARDS } from '@/lib/discuss-boards';
import { useActiveBooks } from './useActiveBooks';


const line = { borderColor: 'var(--color-tint-2)' };
const SHOW = 10;

const item = (on: boolean): React.CSSProperties => ({
    display: 'block', padding: '5px 8px', borderRadius: 6, fontSize: 14, lineHeight: 1.4,
    background: on ? 'var(--color-tint-1, rgba(0,0,0,.06))' : 'transparent', fontWeight: on ? 700 : 400,
});
const head: React.CSSProperties = { margin: '14px 0 4px', padding: '0 8px', fontSize: 12, color: 'var(--color-ink-3)' };

/** `board`：當前板塊（'' ＝ 在首頁）；`book`：當前書 */
export default function DiscussNav({ board, book }: { board: string; book?: string }) {
    const router = useRouter();
    const { rows, titles } = useActiveBooks();
    const { convert } = useConvert();
    const [id, setId] = useState('');
    const shown = (rows ?? []).slice(0, SHOW);
    return (
        <nav aria-label="討論區導航" data-testid="discuss-nav" className="w-full shrink-0 lg:sticky lg:top-[calc(var(--nav-h)+1rem)] lg:w-[230px] lg:self-start lg:border-r lg:pr-3" style={line}>
            <Link href="/discuss" aria-current={!board && !book ? 'page' : undefined} style={item(!board && !book)}>最近討論</Link>
            <Link href="/discuss?board=history" aria-current={board === 'history' ? 'page' : undefined} style={item(board === 'history')} title="你提交過的判字、改字、討論和反饋">討論歷史</Link>
            <Link href="/discuss?board=rank" aria-current={board === 'rank' ? 'page' : undefined} style={item(board === 'rank')} title="判字、改字、提反饋得分的排行榜">貢獻榜</Link>
            <div style={head}>版塊</div>
            <ul className="m-0 list-none p-0">
                {BOARDS.map((b) => (
                    <li key={b.id}><Link href={`/discuss?board=${b.id}`} aria-current={board === b.id ? 'page' : undefined} style={item(board === b.id)} title={b.hint}>{b.label}</Link></li>
                ))}
            </ul>
            <div style={head}>正在被討論的書</div>
            {rows === undefined && <p className="m-0 px-2 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>讀取中…</p>}
            {rows === null && <p className="m-0 px-2 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>暫時讀不到。</p>}
            <ul className="m-0 list-none p-0" data-testid="discuss-nav-books">
                {shown.map((b) => (
                    <li key={b.book}>
                        <Link href={`/discuss?book=${b.book}`} aria-current={book === b.book ? 'page' : undefined} style={item(book === b.book)}>
                            <span>{convert(titles[b.book] || b.book)}</span>
                            <span className="ml-2 text-[12px]" style={{ color: 'var(--color-ink-3)', fontWeight: 400 }}>{b.open}</span>
                        </Link>
                    </li>
                ))}
            </ul>
            <form className="mt-3 flex gap-1 px-1" onSubmit={(e) => { e.preventDefault(); if (/^[0-9a-z]{4,24}$/.test(id.trim())) router.push(`/discuss?book=${id.trim()}`); }}>
                <input value={id} onChange={(e) => setId(e.target.value)} placeholder="書號直達" aria-label="書號" className="min-w-0 flex-1 rounded border px-2 py-1 text-[13px]" style={line} />
                <button type="submit" className="rounded border px-2 py-1 text-[13px]" style={line}>進入</button>
            </form>
        </nav>
    );
}
