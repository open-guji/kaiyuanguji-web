'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CompareItem, CompareResult, SegResult } from '@/features/read/lib/compare/compare';
import { buildDecorations, countByCat, itemByAnchor, stepItem, visibleItems, type CellDecoration } from '@/features/read/lib/compare/decorate';
import { DEFAULT_COMPARE_PREFS, loadComparePrefs, saveComparePrefs, type ComparePrefs } from '@/features/read/lib/compare/prefs';
import { runCompare } from '@/features/read/lib/compare/run';
import { formatCmp, parseCmp, type CompareTarget } from '@/features/read/lib/compare/url';
import type { BaseCell } from '@/features/read/lib/compare/volumes';
import type { CompareStatus } from './CompareSettings';

// 没有结果时用固定的空值：引用每次都变会让依赖它们的修饰表不断重算，插件又据此叫阅读器刷新，形成死循环
const NO_SEGMENTS: readonly SegResult[] = [];
const NO_ITEMS: readonly CompareItem[] = [];
const NO_DECORATIONS: ReadonlyMap<string, CellDecoration> = new Map();

type RunTransport = Parameters<typeof runCompare>[0]['transport'];

/**
 * 同书另一个版本（如光盘本）作对照时，章文件名不一定和底本一样（殿本 default 两位 01…，光盘本 wyg-cd 三位 001…）。
 * 包里 runCompare 的同书分支直接拿底本章名去取对照本，对不上就 404；这里按「章序号 n（没有就同标题）」换成对照本自己 index.json 里的 file。
 * 对照本里本来就有这个文件名的原样放行。
 */
interface ChapterIdx { file: string; n?: number; title?: string }
interface LooseTransport {
    getChapter?: (id: string, key: string, chapter: string, opts?: unknown) => Promise<unknown>;
    getTextIndex?: (id: string, key: string) => Promise<{ chapters?: unknown } | null | undefined>;
}

export function withSiblingChapterMap(transport: RunTransport, baseId: string, baseKey: string): RunTransport {
    const t = transport as unknown as LooseTransport;
    if (!t.getChapter || !t.getTextIndex) return transport;
    const getChapter = t.getChapter.bind(t);
    const getTextIndex = t.getTextIndex.bind(t);
    return Object.create(transport as object, {
        getChapter: {
            value: async (id: string, key: string, chapter: string, opts?: unknown) => {
                if (id !== baseId || key === baseKey) return getChapter(id, key, chapter, opts);
                try {
                    const [bi, ti] = await Promise.all([getTextIndex(id, baseKey), getTextIndex(id, key)]);
                    const bc = bi?.chapters as ChapterIdx[] | undefined;
                    const tc = ti?.chapters as ChapterIdx[] | undefined;
                    if (Array.isArray(bc) && Array.isArray(tc) && !tc.some((c) => c.file === chapter)) {
                        const at = bc.find((c) => c.file === chapter);
                        const hit = at && (tc.find((c) => c.n !== undefined && c.n === at.n) ?? tc.find((c) => c.title && c.title === at.title));
                        if (hit) return getChapter(id, key, hit.file, opts);
                    }
                } catch { /* 取目录失败就照旧取，由上层报错 */ }
                return getChapter(id, key, chapter, opts);
            },
        },
    }) as RunTransport;
}

/** 把 ?cmp= 写回地址栏（replaceState，不留历史），保留其余查询参数与 #；target 为 null 则删掉该参数 */
export function writeCmp(target: CompareTarget | null): void {
    const url = new URL(window.location.href);
    if (target) url.searchParams.set('cmp', formatCmp(target));
    else url.searchParams.delete('cmp');
    const next = url.pathname + url.search + url.hash;
    if (next !== window.location.pathname + window.location.search + window.location.hash) window.history.replaceState(window.history.state, '', next);
}

/**
 * 对照本状态（来自网址 ?cmp=，只认本作品别的来源，不合法静默忽略）。放在阅读页外层：来源行的「对校」按钮和阅读器里的插件共用。
 * 服务端与水合首帧一律关，保持与普通阅读页一致；挂载后读网址。
 */
export function useCompareTarget(id: string, sourceIds: readonly string[], siblingKeys: readonly string[] = []) {
    const [target, setTargetState] = useState<CompareTarget | null>(null);
    useEffect(() => {
        const t = parseCmp(new URLSearchParams(window.location.search).get('cmp'));
        // 别的来源（条目）或本书的另一个版本（id 同本条目、带版本 key）
        if (t && ((t.id !== id && sourceIds.includes(t.id)) || (t.id === id && t.key && siblingKeys.includes(t.key)))) setTargetState(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [siblingKeys.join(',')]);
    const setTarget = useCallback((next: CompareTarget | null) => {
        setTargetState(next);
        writeCmp(next);
    }, []);
    return { target, setTarget };
}

/**
 * 对校的比对状态：设置（存本机）、比对结果、当前焦点。取数、比对在浏览器里现场做，结果只在内存。
 * cells 是本册字格序列（阅读顺序），换册换章时换一个新数组。
 */
export function useCompare({ id, versionKey, chapter, transport, target, setTarget, cells }: {
    id: string;
    /** 底本版本 key（真实 key，非 default 占位）与本册文件 stem；还没定为 null */
    versionKey: string | null;
    chapter: string | null;
    transport: RunTransport;
    target: CompareTarget | null;
    setTarget: (t: CompareTarget | null) => void;
    cells: readonly BaseCell[] | null;
}) {
    const [prefs, setPrefsState] = useState<ComparePrefs>(DEFAULT_COMPARE_PREFS);
    const [result, setResult] = useState<(CompareResult & { cellsRef: readonly BaseCell[] }) | null>(null);
    const [status, setStatus] = useState<CompareStatus>('idle');
    const [focusId, setFocusId] = useState<string | null>(null);
    const [detailOpen, setDetailOpen] = useState(false);

    useEffect(() => {
        setPrefsState(loadComparePrefs());
    }, []);

    // 换对照本或退出：清掉焦点与结果
    useEffect(() => {
        setFocusId(null);
        setDetailOpen(false);
        if (!target) {
            setResult(null);
            setStatus('idle');
        }
    }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps

    const setPrefs = useCallback((p: ComparePrefs) => {
        setPrefsState(p);
        saveComparePrefs(p);
    }, []);

    // 比对：对照本、册、字序列任一变了重算；过期的结果丢弃
    const seq = useRef(0);
    useEffect(() => {
        if (!target || !versionKey || !chapter || !cells || cells.length === 0) return;
        const mine = ++seq.current;
        setStatus('loading');
        setResult(null);
        runCompare({ transport: withSiblingChapterMap(transport, id, versionKey), base: { id, key: versionKey, chapter }, target, cells })
            .then((r) => {
                if (seq.current !== mine) return;
                setResult({ items: r.items, segments: r.segments, cellsRef: cells });
                setStatus('ready');
                // 地址里的版本 key 补成真实 key（?cmp=<id> → ?cmp=<id>-<key>）
                if (!target.key) writeCmp({ id: target.id, key: r.targetKey });
            })
            .catch(() => {
                if (seq.current !== mine) return;
                setStatus('error');
            });
        return () => {
            seq.current++;
        };
    }, [target, id, versionKey, chapter, cells, transport]);

    const items: readonly CompareItem[] = result?.items ?? NO_ITEMS;
    const shown = useMemo(() => visibleItems(items, prefs), [items, prefs]);
    const decorations: ReadonlyMap<string, CellDecoration> = useMemo(
        () => (result && cells === result.cellsRef ? buildDecorations(items, result.cellsRef, prefs, detailOpen ? focusId : null) : NO_DECORATIONS),
        [items, result, cells, prefs, focusId, detailOpen],
    );
    const byAnchor = useMemo(() => (result ? itemByAnchor(items, result.cellsRef) : new Map<string, CompareItem>()), [items, result]);
    const counts = useMemo(() => {
        const n = countByCat(shown);
        return (Object.keys(n) as (keyof typeof n)[]).filter((c) => prefs.cats[c]).map((cat) => ({ cat, n: n[cat] }));
    }, [shown, prefs]);
    const current = useMemo(() => (detailOpen ? items.find((i) => i.id === focusId) ?? null : null), [items, focusId, detailOpen]);

    const focus = useCallback((item: CompareItem | null) => {
        setFocusId(item?.id ?? null);
        setDetailOpen(item !== null);
    }, []);
    /** 点了某个字：若它落在显示中的差异里，打开详情；返回是否命中（宿主据此决定要不要滚动） */
    const pick = useCallback((anchor: string) => {
        const it = byAnchor.get(anchor);
        if (!it || !prefs.cats[it.cat]) return null;
        focus(it);
        return it;
    }, [byAnchor, prefs, focus]);
    const step = useCallback((dir: 1 | -1) => {
        const it = stepItem(shown, focusId, dir);
        focus(it);
        return it;
    }, [shown, focusId, focus]);

    return {
        status, items, shown, counts, segments: result?.segments ?? NO_SEGMENTS,
        prefs, setPrefs, decorations, current, pick, step, closeDetail: () => setDetailOpen(false),
        active: target !== null,
        target, setTarget,
    };
}
