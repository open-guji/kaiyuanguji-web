'use client';

// 貢獻榜（12-31）：全站累計／本月榜，與書內榜共用一張表。榜單由瀏覽器直接向數據域取（lib/contrib.fetchBoard），不經邊緣函數；
// 「看我的名次」是唯一會調「我的貢獻」邊緣接口的地方（要登錄過，點了才調）。
import React, { useEffect, useState } from 'react';
import Link from '@/components/common/SiteLink';
import { fetchBoard, fetchMe, type Board, type BoardScope, type MyContrib } from '@/lib/contrib';
import { hasLoginHint } from '@/lib/member-hint';
import { chip, line } from './style';
import { useDiscussTitle } from './useDiscussTitle';

const dim = { color: 'var(--color-ink-3)' };
const when = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '');

/** 一張榜：列由榜單自帶的事件類型決定（以後加新事件，這裏不用改） */
export function BoardTable({ board, compact }: { board: Board; compact?: boolean }) {
    if (board.rows.length === 0) return <p className="my-3 text-[14px]" style={dim} data-testid="contrib-empty">還沒有人上榜。判字、改字、提元數據反饋都會得分。</p>;
    return (
        <table className="mt-2 w-full border-collapse text-[14px]" data-testid="contrib-table">
            <thead>
                <tr className="text-left text-[12px]" style={dim}>
                    <th className="w-10 py-1 pr-2 font-normal">名次</th>
                    <th className="py-1 pr-2 font-normal">會員</th>
                    {!compact && board.kinds.map((k) => <th key={k.id} className="hidden py-1 pr-2 text-right font-normal sm:table-cell">{k.label}</th>)}
                    <th className="py-1 text-right font-normal">積分</th>
                </tr>
            </thead>
            <tbody>
                {board.rows.map((r, i) => (
                    <tr key={`${r.rank}-${i}`} className="border-t" style={line}>
                        <td className="py-1.5 pr-2 tabular-nums" style={r.rank <= 3 ? { fontWeight: 700 } : dim}>{r.rank}</td>
                        <td className="py-1.5 pr-2" data-no-convert>{r.name}</td>
                        {!compact && board.kinds.map((k) => <td key={k.id} className="hidden py-1.5 pr-2 text-right tabular-nums sm:table-cell" style={dim}>{r.by_kind[k.id] ?? 0}</td>)}
                        <td className="py-1.5 text-right font-bold tabular-nums">{r.points}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function useBoard(scope: BoardScope) {
    const key = scope.scope === 'book' ? `book:${scope.book}` : scope.scope;
    const [board, setBoard] = useState<Board | null | undefined>(undefined);
    useEffect(() => {
        let live = true;
        setBoard(undefined);
        void fetchBoard(scope).then((b) => { if (live) setBoard(b); });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return board;
}

/** 「看我的名次」：沒登錄過的人看不到這個按鈕；點了才調一次邊緣接口（5 分鐘內有緩存） */
export function MyRank({ book }: { book?: string }) {
    const [shown, setShown] = useState(false);
    const [st, setSt] = useState<'idle' | 'loading' | 'ok' | 'anon' | 'busy' | 'error'>('idle');
    const [me, setMe] = useState<MyContrib | null>(null);
    useEffect(() => { setShown(hasLoginHint()); }, []);
    if (!shown) return null;
    const click = async () => {
        setSt('loading');
        const r = await fetchMe(book ?? '');
        if (r.ok) { setMe(r.me); setSt('ok'); } else setSt(r.reason);
    };
    const mine = me ? (book && me.book ? me.book : me.all) : null;
    return (
        <div className="mt-3 text-[14px]" data-testid="contrib-my">
            {st !== 'ok' && <button type="button" className="rounded border px-3 py-1.5 text-[14px]" style={line} disabled={st === 'loading'} onClick={click}>{st === 'loading' ? '查詢中…' : '看我的名次'}</button>}
            {st === 'anon' && <span className="ml-2" style={dim}>登錄後才能看。<Link href="/register" className="underline">去登錄</Link></span>}
            {st === 'busy' && <span className="ml-2" style={dim}>查得太頻繁，稍後再試。</span>}
            {st === 'error' && <span className="ml-2" style={dim}>暫時讀不到。</span>}
            {st === 'ok' && me && mine && (
                <p className="m-0" data-testid="contrib-my-line">
                    我：<b>{mine.points}</b> 分
                    {me.hidden ? '（你已選擇不在榜上顯示）' : mine.rank ? `，第 ${mine.rank} 名` : '，還沒有得分'}
                    <Link href="/account" className="ml-3 underline" style={dim}>我的貢獻</Link>
                </p>
            )}
        </div>
    );
}

/** 討論區「貢獻榜」頁（board=rank）：累計／本月切換 */
export default function ContribRankPage() {
    useDiscussTitle(['貢獻榜']);
    const [scope, setScope] = useState<'total' | 'month'>('total');
    const board = useBoard({ scope });
    return (
        <main className="min-w-0 flex-1" data-testid="discuss-rank">
            <h1 className="m-0 text-[24px]">貢獻榜</h1>
            <p className="mt-1 text-[13px]" style={dim}>判字 1 分、文字反饋 2 分、元數據反饋 5 分。榜單每 15 分鐘更新一次；在「賬號 → 我的貢獻」裏可以選擇不在榜上顯示。</p>
            <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="榜單範圍">
                <button type="button" role="tab" aria-selected={scope === 'total'} style={chip(scope === 'total')} onClick={() => setScope('total')}>累計</button>
                <button type="button" role="tab" aria-selected={scope === 'month'} style={chip(scope === 'month')} onClick={() => setScope('month')}>本月</button>
            </div>
            {board === undefined && <p>讀取中…</p>}
            {board === null && <p role="alert">暫時讀不到，請稍後再試。</p>}
            {board && <BoardTable board={board} />}
            {board?.generatedAt ? <p className="mt-2 text-[12px]" style={dim}>更新於 {when(board.generatedAt)}</p> : null}
            <MyRank />
        </main>
    );
}

/** 書內討論頁側欄：這本書的榜（前 10） */
export function BookBoard({ book }: { book: string }) {
    const board = useBoard({ scope: 'book', book });
    return (
        <aside className="mt-6 rounded-lg border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="contrib-book">
            <h2 className="m-0 text-[15px]">本書貢獻榜</h2>
            {board === undefined && <p className="my-2 text-[13px]" style={dim}>讀取中…</p>}
            {board === null && <p className="my-2 text-[13px]" style={dim}>暫時讀不到。</p>}
            {board && <BoardTable board={{ ...board, rows: board.rows.slice(0, 10) }} compact />}
            <MyRank book={book} />
            <p className="mb-0 mt-2 text-[12px]"><Link href="/discuss?board=rank" className="underline" style={dim}>全站貢獻榜</Link></p>
        </aside>
    );
}
