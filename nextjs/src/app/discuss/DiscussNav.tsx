'use client';

// 讨论区左栏：版块、正在被讨论的书、按书号直达。首页与版块页共用，点一项换右边内容，左栏不动。
import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useConvert } from 'book-index-ui';
import { useActiveBooks } from './useActiveBooks';

export const BOARDS: { id: string; label: string; hint: string }[] = [
    { id: 'all', label: '全部板块', hint: '所有公开的意见' },
    { id: 'suggestion', label: '功能建议', hint: '希望网站增加或改进的功能' },
    { id: 'bug', label: '内容有误／功能问题', hint: '书名、作者等内容有误，或功能出了问题（带书的会同时出现在那本书的元数据讨论里）' },
    { id: 'resource', label: '资源线索', hint: '可用的底本、影像、数据线索' },
    { id: 'other', label: '其他', hint: '不属于以上几类' },
];

const line = { borderColor: 'var(--color-tint-2)' };
const SHOW = 10;

const item = (on: boolean): React.CSSProperties => ({
    display: 'block', padding: '5px 8px', borderRadius: 6, fontSize: 14, lineHeight: 1.4,
    background: on ? 'var(--color-tint-1, rgba(0,0,0,.06))' : 'transparent', fontWeight: on ? 700 : 400,
});
const head: React.CSSProperties = { margin: '14px 0 4px', padding: '0 8px', fontSize: 12, color: 'var(--color-ink-3)' };

/** `board`：当前板块（'' ＝ 在首页）；`book`：当前书 */
export default function DiscussNav({ board, book }: { board: string; book?: string }) {
    const router = useRouter();
    const { rows, titles } = useActiveBooks();
    const { convert } = useConvert();
    const [id, setId] = useState('');
    const shown = (rows ?? []).slice(0, SHOW);
    return (
        <nav aria-label="讨论区导航" data-testid="discuss-nav" className="w-full shrink-0 lg:sticky lg:top-[calc(var(--nav-h)+1rem)] lg:w-[230px] lg:self-start lg:border-r lg:pr-3" style={line}>
            <Link href="/discuss" aria-current={!board && !book ? 'page' : undefined} style={item(!board && !book)}>最近讨论</Link>
            <Link href="/discuss?board=history" aria-current={board === 'history' ? 'page' : undefined} style={item(board === 'history')} title="你提交过的判字、改字、讨论和反馈">讨论历史</Link>
            <div style={head}>版块</div>
            <ul className="m-0 list-none p-0">
                {BOARDS.map((b) => (
                    <li key={b.id}><Link href={`/discuss?board=${b.id}`} aria-current={board === b.id ? 'page' : undefined} style={item(board === b.id)} title={b.hint}>{b.label}</Link></li>
                ))}
            </ul>
            <div style={head}>正在被讨论的书</div>
            {rows === undefined && <p className="m-0 px-2 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>读取中…</p>}
            {rows === null && <p className="m-0 px-2 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>暂时读不到。</p>}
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
                <input value={id} onChange={(e) => setId(e.target.value)} placeholder="书号直达" aria-label="书号" className="min-w-0 flex-1 rounded border px-2 py-1 text-[13px]" style={line} />
                <button type="submit" className="rounded border px-2 py-1 text-[13px]" style={line}>进入</button>
            </form>
        </nav>
    );
}
