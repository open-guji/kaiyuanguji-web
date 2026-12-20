'use client';

/**
 * 字典三欄版的左欄與中欄（借鉴朋友字典 dict.html 的版式，数据是我们自己的）：
 *   左：來源樹（地區 → 類別 → 來源，可查）＋ 下方「Unicode 字符集／IRG」頁籤
 *   中：字格（字＋碼位），往下滾或按「載入更多」續讀；檢索結果也在這裏
 * 右欄的字頁在 CharDetail.tsx。視圖與地址見 lib/zi/board.ts。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBookChars, getLeafRows, getShard, type ZiIndex } from '@/lib/zi/data';
import {
    bookTree, blockShardKeys, cellOf, inBlock, irgSets, viewTitle,
    type Cell, type View,
} from '@/lib/zi/board';
import { isPartChar, parseLeafRows, searchLeaf, type LeafTable } from '@/lib/zi/leaf';
import { BLOCKS, hex } from '@/lib/zi/meta';

const FIRST = 120;
const STEP = 150;

let leafTable: Promise<LeafTable> | null = null;
const leafOf = (index: ZiIndex) => (leafTable ??= getLeafRows(index).then(parseLeafRows).catch((e) => { leafTable = null; throw e; }));

export interface BoardState {
    cells: Cell[];
    /** 全部字數；區視圖按分片續讀，讀完前是 null */
    total: number | null;
    canMore: boolean;
    more: () => void;
    loading: boolean;
    error: string;
    /** 檢索時：查詢拆成的原子 */
    seq: string[];
}

/** 中欄的字：按視圖讀來源、區、IRG 或檢索結果，先給前 FIRST 個，其餘按需續出 */
export function useBoard(index: ZiIndex | null, view: View): BoardState {
    const [all, setAll] = useState<Cell[]>([]);
    const [limit, setLimit] = useState(FIRST);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [seq, setSeq] = useState<string[]>([]);
    const shardsLeft = useRef<string[]>([]);
    const [pending, setPending] = useState(false); // 區視圖還有分片沒讀
    const token = useRef(0);
    const vkey = `${view.kind}:${view.key}`;

    const readShards = useCallback(async (tk: number, want: number, blockKey: string, base: Cell[]) => {
        if (!index) return;
        let cells = base;
        setLoading(true);
        try {
            while (shardsLeft.current.length && cells.length < want) {
                const key = shardsLeft.current.shift()!;
                const hi = parseInt(key.slice(2), 16);
                const sh = await getShard(index, hi << 8);
                if (tk !== token.current) return;
                const add = Object.keys(sh ?? {}).filter((ch) => inBlock(ch.codePointAt(0)!, blockKey)).sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!).map(cellOf);
                cells = [...cells, ...add];
                setAll(cells);
            }
            setPending(shardsLeft.current.length > 0);
        } catch (e) {
            if (tk === token.current) setError(String((e as Error)?.message ?? e));
        } finally {
            if (tk === token.current) setLoading(false);
        }
    }, [index]);

    useEffect(() => {
        const tk = ++token.current;
        setAll([]); setLimit(FIRST); setError(''); setSeq([]); setPending(false);
        shardsLeft.current = [];
        if (!index || view.kind === 'home') return;
        if (view.kind === 'book' || view.kind === 'irg') {
            setLoading(true);
            getBookChars(index, view.key)
                .then((chars) => { if (tk === token.current) setAll(chars.map(cellOf)); })
                .catch((e) => { if (tk === token.current) setError(String(e?.message ?? e)); })
                .finally(() => { if (tk === token.current) setLoading(false); });
        } else if (view.kind === 'block') {
            shardsLeft.current = blockShardKeys(index, view.key);
            setPending(shardsLeft.current.length > 0);
            void readShards(tk, FIRST, view.key, []);
        } else if (view.kind === 'q') {
            setLoading(true);
            leafOf(index)
                .then((t) => {
                    if (tk !== token.current) return;
                    const chars = [...view.key].filter(isPartChar);
                    const r = searchLeaf(t, chars);
                    setSeq(r.seq);
                    setAll(r.hits.map((h) => (/^Z\d+$/.test(h.key) ? { key: h.key, cp: null, zid: Number(h.key.slice(1)) } : cellOf(h.key))));
                })
                .catch((e) => { if (tk === token.current) setError(String(e?.message ?? e)); })
                .finally(() => { if (tk === token.current) setLoading(false); });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [index, vkey, readShards]);

    const more = useCallback(() => {
        if (loading) return;
        const next = limit + STEP;
        setLimit(next);
        if (view.kind === 'block' && pending && all.length < next) void readShards(token.current, next, view.key, all);
    }, [loading, limit, view, pending, all, readShards]);

    const cells = useMemo(() => all.slice(0, limit), [all, limit]);
    const total = view.kind === 'block' && pending ? null : all.length;
    return { cells, total, canMore: limit < all.length || (view.kind === 'block' && pending), more, loading, error, seq };
}

function Caret() {
    return <span aria-hidden className="mr-1 inline-block w-3 text-[10px] text-secondary transition-transform group-open:rotate-90">▶</span>;
}

/** 左欄：來源樹與字符集頁籤 */
export function SourceNav({ index, view, onView }: { index: ZiIndex | null; view: View; onView: (v: View) => void }) {
    const [q, setQ] = useState('');
    const [tab, setTab] = useState<'unicode' | 'irg'>('unicode');
    const tree = useMemo(() => (index ? bookTree(index, q) : []), [index, q]);
    const on = (k: View['kind'], key: string) => view.kind === k && view.key === key;
    const item = (active: boolean) =>
        `flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-black/5 ${active ? 'bg-vermilion/10 text-vermilion' : ''}`;
    const blocks = BLOCKS.filter((b) => index?.blocks?.[b.key]);

    return (
        <div className="flex h-full min-h-0 flex-col text-sm">
            <section className="flex min-h-0 flex-1 flex-col border-b border-border px-3 py-3">
                <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="查詢源（G0、臺灣、CNS）"
                    aria-label="查詢源"
                    className="mb-2 w-full rounded border border-border bg-white px-2.5 py-1.5 text-sm outline-none focus:border-vermilion"
                />
                <div className="min-h-0 flex-1 overflow-y-auto" data-testid="book-tree">
                    {!tree.length ? <p className="px-2 py-2 text-secondary">{index ? '沒有匹配的來源' : '讀取中…'}</p> : tree.map((r) => (
                        <details key={r.key} className="group" open={!!q || r.cats.some((c) => c.books.some((b) => on('book', b.key)))}>
                            <summary className="flex cursor-pointer list-none items-center px-1 py-1 font-medium [&::-webkit-details-marker]:hidden">
                                <Caret />{r.label}<span className="ml-auto text-xs font-normal tabular-nums text-secondary">{r.count}</span>
                            </summary>
                            <div className="ml-3">
                                {r.cats.map((c) => (
                                    <details key={c.key} className="group" open={!!q || c.books.some((b) => on('book', b.key))}>
                                        <summary className="flex cursor-pointer list-none items-center px-1 py-1 text-secondary [&::-webkit-details-marker]:hidden">
                                            <Caret />{c.label}<span className="ml-auto text-xs tabular-nums">{c.books.length}</span>
                                        </summary>
                                        <div className="ml-3">
                                            {c.books.map((b) => (
                                                <button key={b.key} type="button" title={b.name} onClick={() => onView({ kind: 'book', key: b.key })} className={item(on('book', b.key))}>
                                                    <span>{b.key}</span><span className="text-xs tabular-nums text-secondary">{b.count.toLocaleString()}</span>
                                                </button>
                                            ))}
                                        </div>
                                    </details>
                                ))}
                            </div>
                        </details>
                    ))}
                </div>
            </section>
            <section className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
                <div role="tablist" aria-label="字符集導航" className="mb-2 flex gap-1 text-sm">
                    {(['unicode', 'irg'] as const).map((t) => (
                        <button
                            key={t}
                            type="button"
                            role="tab"
                            aria-selected={tab === t}
                            onClick={() => setTab(t)}
                            className={`rounded px-2.5 py-1 ${tab === t ? 'bg-ink text-white' : 'text-secondary hover:bg-black/5'}`}
                        >{t === 'unicode' ? 'Unicode 字符集' : 'IRG'}</button>
                    ))}
                </div>
                {tab === 'unicode' ? blocks.map((b) => (
                    <button key={b.key} type="button" onClick={() => onView({ kind: 'block', key: b.key })} className={item(on('block', b.key))} title={b.ranges.map(([lo, hi]) => `U+${lo.toString(16).toUpperCase()}–${hi.toString(16).toUpperCase()}`).join('、')}>
                        <span>{b.name}</span><span className="text-xs tabular-nums text-secondary">{index!.blocks[b.key].toLocaleString()}</span>
                    </button>
                )) : (index ? irgSets(index) : []).map((b) => (
                    <button key={b.key} type="button" onClick={() => onView({ kind: 'irg', key: b.key })} className={item(on('irg', b.key))}>
                        <span>{b.key}</span><span className="text-xs tabular-nums text-secondary">{b.count.toLocaleString()}</span>
                    </button>
                ))}
            </section>
        </div>
    );
}

/** 中欄：標題、字格、載入更多 */
export function Board({ index, view, board, selected, onPick, notice }: {
    index: ZiIndex | null; view: View; board: BoardState; selected: string; onPick: (c: Cell) => void; notice?: React.ReactNode;
}) {
    const { title, sub } = viewTitle(view, index);
    const scroller = useRef<HTMLDivElement>(null);
    const onScroll = () => {
        const el = scroller.current;
        if (el && board.canMore && el.scrollTop + el.clientHeight > el.scrollHeight - 320) board.more();
    };
    useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [view.kind, view.key]);

    const dec = view.kind === 'q' && board.seq.length && board.seq.join('') !== [...view.key].join('') ? `拆作 ${board.seq.join(' / ')}` : '';
    const count = board.total === null ? `已讀 ${board.cells.length.toLocaleString()} 字…` : `共 ${board.total.toLocaleString()} 字`;
    return (
        <div className="flex h-full min-h-0 flex-col">
            <header className="relative border-b border-border px-4 py-3">
                <h2 className="text-lg font-medium">{title}</h2>
                <p className="text-[13px] text-secondary">{[dec, sub, view.kind === 'home' ? '' : count].filter(Boolean).join(' · ')}</p>
                {board.loading && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-vermilion" />}
            </header>
            {notice}
            <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-3" data-testid="board-scroll">
                {board.error ? <p className="text-secondary">載入失敗：{board.error}</p>
                    : !board.cells.length && !board.loading ? (
                        <p className="px-1 text-secondary">{view.kind === 'q' ? <>查無含「{view.key}」這些部件的字。<br />可換一個部件組合，或直接輸入一個字。</> : '這裏沒有字。'}</p>
                    ) : (
                        <div role="listbox" aria-label="字符列表" className="grid grid-cols-[repeat(auto-fill,minmax(60px,1fr))] gap-1.5">
                            {board.cells.map((c) => {
                                const on = c.cp !== null && String.fromCodePoint(c.cp) === selected;
                                return (
                                    <button
                                        key={c.key}
                                        type="button"
                                        role="option"
                                        aria-selected={on}
                                        data-cp={c.cp ?? undefined}
                                        title={c.cp !== null ? `U+${hex(String.fromCodePoint(c.cp))}` : `未收字 ${c.key}`}
                                        onClick={() => onPick(c)}
                                        className={`flex flex-col items-center rounded-md border px-1 pb-1 pt-1.5 hover:border-ink ${on ? 'border-vermilion bg-vermilion/10' : 'border-border bg-white'}`}
                                    >
                                        <span className={c.cp !== null ? 'text-[28px] leading-none' : 'py-1.5 font-mono text-base leading-none text-secondary'}>{c.cp !== null ? c.key : c.key}</span>
                                        <span className="mt-1 font-mono text-[10px] leading-none text-secondary">{c.cp !== null ? `U+${hex(c.key)}` : '未收字'}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                {board.canMore && (
                    <div className="py-4 text-center">
                        <button type="button" onClick={board.more} disabled={board.loading} className="rounded-md border border-border bg-white px-5 py-1.5 text-sm hover:border-ink disabled:opacity-50">載入更多</button>
                    </div>
                )}
            </div>
        </div>
    );
}
