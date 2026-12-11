'use client';

// 讨论区左栏与首页共用：最近有动静的书（带书名）。只取一页、同一页只请求一次。
import { useEffect, useState } from 'react';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { parseBooks, type BookRow } from '@/lib/discuss';

/** 有 last 的按 last 新→旧排在前面，没有的保持原顺序（Worker 默认按待处理数倒序） */
export function byRecent(rows: BookRow[]): BookRow[] {
    return rows.map((r, i) => ({ r, i })).sort((a, b) => {
        if (a.r.last && b.r.last) return a.r.last < b.r.last ? 1 : a.r.last > b.r.last ? -1 : a.i - b.i;
        if (a.r.last) return -1;
        if (b.r.last) return 1;
        return a.i - b.i;
    }).map((x) => x.r);
}

let cache: Promise<BookRow[] | null> | null = null;
function loadBooks(): Promise<BookRow[] | null> {
    if (!cache) {
        cache = fetch('/api/discuss?limit=30')
            .then((r) => (r.ok ? r.json() : null))
            .then((j) => (j ? byRecent(parseBooks(j)) : null))
            .catch(() => null);
        cache.then((v) => { if (v === null) cache = null; });
    }
    return cache;
}

/** 测试用：丢掉缓存 */
export function resetActiveBooksCache() { cache = null; }

export function useActiveBooks(): { rows: BookRow[] | null | undefined; titles: Record<string, string> } {
    const { source } = useSource();
    const [rows, setRows] = useState<BookRow[] | null | undefined>(undefined);
    const [titles, setTitles] = useState<Record<string, string>>({});
    useEffect(() => {
        let live = true;
        loadBooks().then((r) => { if (live) setRows(r); });
        return () => { live = false; };
    }, []);
    useEffect(() => {
        let live = true;
        for (const b of (rows ?? []).slice(0, 12)) {
            Promise.resolve(getTransport(source).getEntry?.(b.book)).then((e) => { if (live && e?.title) setTitles((t) => ({ ...t, [b.book]: e.title })); }).catch(() => { /* 无书名就显示书号 */ });
        }
        return () => { live = false; };
    }, [rows, source]);
    return { rows, titles };
}
