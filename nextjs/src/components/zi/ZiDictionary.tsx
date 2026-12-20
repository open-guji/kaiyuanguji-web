'use client';

/**
 * 漢字字典。三欄版（2026-12-20 起，版式借鉴团队成员的字典网站，数据是我们自己的库）：
 *   上·查字條（輸入字／部件／碼位／輸入碼，「部件」選擇器按筆畫）
 *   左·來源樹與字符集｜中·字格（來源、Unicode 區、IRG、檢索結果）｜右·字頁（CharDetail）
 * 地址：/zi?v=book:G0&c=歷　v 是中欄列什麼（book／block／irg／q:部件，home 是簡介），c 是右欄的字；
 * /zi?z=123 是未收字 Z123 的字頁，/zi?z=list[&q=部件][&st=狀態] 是未收字瀏覽（見 ZidViews.tsx）。
 * 部件檢索是拆分樹比對（lib/zi/leaf.ts）。設計見 open-guji/hanzi `doc/字典網站-合併朋友的字典前端-2026-12-20.md`。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
    getShard, getZiIndex, getZidList, lookupAlias, lookupCode,
    type ZiAlias, type ZiIndex, type ZiRecord, type ZiShard,
} from '@/lib/zi/data';
import { DEFAULT_VIEW, parseView, viewSearch, type Cell, type View } from '@/lib/zi/board';
import { isPartChar } from '@/lib/zi/leaf';
import { hex, parseQuery } from '@/lib/zi/meta';
import { DEFAULT_OPTIONS, type Options } from '@/lib/zi/relations';
import { isPrivateUse } from '@/lib/zi/pua';
import { findIds, findXref, parseZidQuery, zname } from '@/lib/zi/zid';
import { useSiteLocale } from '@/lib/site-locale';
import { localizeText } from '@/lib/ui-locale';
import CharDetail from './CharDetail';
import SearchBar from './SearchBar';
import ZiHome from './ZiHome';
import { Board, SourceNav, useBoard } from './ZiBrowser';
import { ZidList, ZidPage, useZidList, type ZRoute } from './ZidViews';

interface UrlState { c: string; v: View | null }

/** 地址裏的字與視圖；沒有 c、v 都沒有就是默認（G0 來源，隨機一個字） */
function readUrl(): UrlState {
    if (typeof window === 'undefined') return { c: '', v: null };
    const sp = new URLSearchParams(window.location.search);
    const c = sp.get('c');
    const q = c ? parseQuery(c) : null;
    return { c: q?.kind === 'char' ? q.ch : '', v: parseView(sp.get('v')) };
}

/** 地址裏的未收字路由：?z=123、?z=list&q=&st=*/
function readZFromUrl(): ZRoute | null {
    if (typeof window === 'undefined') return null;
    const sp = new URLSearchParams(window.location.search);
    const z = sp.get('z');
    if (z === null) return null;
    const m = z.match(/^z?(\d+)$/i);
    if (m) return { kind: 'zid', zid: parseInt(m[1], 10) };
    return { kind: 'list', q: sp.get('q') ?? '', st: sp.get('st') ?? '' };
}

function zSearch(r: ZRoute): string {
    if (r.kind === 'zid') return `?z=${r.zid}`;
    const sp = new URLSearchParams({ z: 'list' });
    if (r.q) sp.set('q', r.q);
    if (r.st) sp.set('st', r.st);
    return `?${sp.toString()}`;
}

type CodeHitsData = { q: string; wb: [string, string[]][]; cj: [string, string[]][] };

type Loaded = { ch: string; rec: ZiRecord | null; shard: ZiShard | null; alias?: ZiAlias[] };

export default function ZiDictionary() {
    const [index, setIndex] = useState<ZiIndex | null>(null);
    const [error, setError] = useState<string>('');
    // null：還沒讀地址；''：沒選字
    const [ch, setCh] = useState<string | null>(null);
    const [view, setView] = useState<View>(DEFAULT_VIEW);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [opt, setOpt] = useState<Options>(DEFAULT_OPTIONS);
    const [showRelated, setShowRelated] = useState(true);
    const [showNear, setShowNear] = useState(true);
    const [codeHits, setCodeHits] = useState<CodeHitsData | null>(null);
    const [zr, setZr] = useState<ZRoute | null>(null);
    const [qText, setQText] = useState('');
    const zids = useZidList(index, !!zr);
    const board = useBoard(index, zr ? { kind: 'home', key: '' } : view);

    // 首次：取入口索引、讀地址
    useEffect(() => {
        const apply = () => {
            const u = readUrl();
            setZr(readZFromUrl());
            setCodeHits(null);
            setCh(u.c);
            setView(u.v ?? DEFAULT_VIEW);
            setQText(u.v?.kind === 'q' ? u.v.key : '');
        };
        apply();
        getZiIndex().then(setIndex).catch((e) => setError(String(e?.message ?? e)));
        window.addEventListener('popstate', apply);
        return () => window.removeEventListener('popstate', apply);
    }, []);

    // 字變了：取它所在的分片
    useEffect(() => {
        if (!index || !ch || zr) return;
        let live = true;
        const cp = ch.codePointAt(0)!;
        if (isPrivateUse(cp)) {
            // 外來私用碼不當字頭，只查別名表
            lookupAlias(index, ch)
                .then((alias) => { if (live) setLoaded({ ch, rec: null, shard: null, alias }); })
                .catch((e) => { if (live) setError(String(e?.message ?? e)); });
            return () => { live = false; };
        }
        getShard(index, cp)
            .then((shard) => { if (live) setLoaded({ ch, rec: shard?.[ch] ?? null, shard }); })
            .catch((e) => { if (live) setError(String(e?.message ?? e)); });
        return () => { live = false; };
    }, [index, ch, zr]);

    const [locale] = useSiteLocale();
    useEffect(() => {
        // 标签页标题：固定文本（繁体源）按偏好转，字头、编号是数据原样拼在前面
        let prefix: string;
        let fixed = '漢字字典';
        if (zr?.kind === 'zid') { prefix = `${zname(zr.zid)} `; fixed = '未收字 - 漢字字典'; }
        else if (zr) { prefix = ''; fixed = '未收字 - 漢字字典'; }
        else if (ch) prefix = `${ch} U+${hex(ch)} - `;
        else if (ch === '') prefix = '';
        else return;
        let live = true;
        void localizeText(fixed, locale).then((t) => { if (live) document.title = prefix + t; });
        return () => { live = false; };
    }, [ch, zr, locale]);

    /** 改地址：replace 爲真時不新增歷史 */
    const nav = useCallback((nextView: View | null, nextCh: string, replace = false) => {
        const url = `${window.location.pathname}${viewSearch(nextView, nextCh)}`;
        if (url !== `${window.location.pathname}${window.location.search}`) {
            if (replace) window.history.replaceState(null, '', url); else window.history.pushState(null, '', url);
        }
    }, []);

    /** 選一個字，視圖不變（簡介頁出來時回到默認視圖） */
    const go = useCallback((next: string, replace = false) => {
        setCodeHits(null);
        setZr(null);
        setCh(next);
        const v = view.kind === 'home' ? DEFAULT_VIEW : view;
        if (v !== view) setView(v);
        nav(v, next, replace);
    }, [view, nav]);

    /** 換中欄的視圖；右欄的字不動 */
    const openView = useCallback((v: View, keepCh = true) => {
        setCodeHits(null);
        setZr(null);
        setView(v);
        setQText(v.kind === 'q' ? v.key : '');
        const c = keepCh ? (ch ?? '') : '';
        if (!keepCh) setCh('');
        nav(v, c);
    }, [ch, nav]);

    /** 去未收字頁或瀏覽頁；replace 爲真時不新增歷史（瀏覽頁改篩選） */
    const goZ = useCallback((r: ZRoute, replace = false) => {
        setCodeHits(null);
        setZr(r);
        setCh('');
        const url = `${window.location.pathname}${zSearch(r)}`;
        if (url !== `${window.location.pathname}${window.location.search}`) {
            if (replace) window.history.replaceState(null, '', url); else window.history.pushState(null, '', url);
        }
        if (!replace) window.scrollTo({ top: 0, behavior: 'auto' });
    }, []);
    const onZid = useCallback((n: number) => goZ({ kind: 'zid', zid: n }), [goZ]);
    const onZList = useCallback((q: string, st = '') => goZ({ kind: 'list', q, st }), [goZ]);

    // 幾個部件的檢索：結果一出來就選第一個字
    const selectFirst = useRef(false);
    useEffect(() => {
        if (!selectFirst.current || view.kind !== 'q' || board.loading) return;
        const c = board.cells.find((x) => x.cp !== null);
        if (!c) { if (board.total !== null) selectFirst.current = false; return; }
        selectFirst.current = false;
        go(c.key, true);
    }, [board.cells, board.loading, board.total, view, go]);

    // 進頁沒有字：從中欄隨機放一個（進頁即有數據）
    const picked = useRef(false);
    useEffect(() => {
        if (ch !== '' || zr || view.kind === 'home' || picked.current || selectFirst.current) return;
        const cells = board.cells.filter((c) => c.cp !== null);
        if (!cells.length) return;
        picked.current = true;
        go(cells[Math.floor(Math.random() * cells.length)].key, true);
    }, [ch, zr, view, board.cells, go]);

    const search = useCallback(async (raw: string) => {
        // 未收字：Z 號、外界編號、第 16 平面碼位、IDS
        const zq = parseZidQuery(raw);
        if (zq?.kind === 'zid') { onZid(zq.zid); return; }
        if (zq && index) {
            const rows = await getZidList(index).catch(() => []);
            const hit = zq.kind === 'xref' ? findXref(rows, zq.scheme, zq.code) : findIds(rows, zq.ids).length === 1 ? findIds(rows, zq.ids)[0] : undefined;
            if (hit) onZid(hit[0]);
            else onZList(zq.kind === 'xref' ? zq.code : zq.ids);
            return;
        }
        const q = parseQuery(raw);
        if (q.kind === 'code' && index) {
            const [wb, cj] = await Promise.all([lookupCode(index, 'wb', q.code), lookupCode(index, 'cj', q.code)]);
            setZr(null);
            setCodeHits({ q: q.code, wb: wb.slice(0, 30), cj: cj.slice(0, 30) });
            return;
        }
        if (q.kind !== 'char') return;
        // U+碼位：只是選這個字；其餘是一個或幾個漢字，按拆分樹找含這些部件的字
        if (/^(u\+)?[0-9a-f]{4,6}$/i.test(raw.trim())) { go(q.ch); return; }
        const chars = [...raw].filter(isPartChar);
        if (!chars.length) { go(q.ch); return; }
        const v: View = { kind: 'q', key: chars.join('') };
        setCodeHits(null);
        setZr(null);
        setView(v);
        // 一個字：右欄就是這個字；幾個部件：等結果出來選第一個
        const first = chars.length === 1 ? chars[0] : '';
        selectFirst.current = !first;
        setCh(first);
        nav(v, first);
    }, [go, index, nav, onZid, onZList]);

    const pickCell = useCallback((c: Cell) => {
        if (c.zid !== undefined) onZid(c.zid);
        else go(c.key);
    }, [go, onZid]);

    if (ch === null) return <div className="min-h-[70vh]" />;

    const hitsView = codeHits && <CodeHits hits={codeHits} onGo={go} onClose={() => setCodeHits(null)} />;

    const topBar = (
        <div className="flex items-center gap-3 border-b border-border px-4 py-3 tablet:gap-5 tablet:px-8">
            <a
                href="/zi"
                onClick={(e) => { e.preventDefault(); setZr(null); setCodeHits(null); setQText(''); setView(DEFAULT_VIEW); setCh(''); picked.current = false; nav(DEFAULT_VIEW, ''); }}
                className="shrink-0 text-base tracking-widest hover:text-vermilion mobile:text-xl"
            >漢字字典</a>
            <div className="min-w-0 flex-1 tablet:max-w-[720px]"><SearchBar value={qText} onValue={setQText} onSearch={search} /></div>
            <a
                href="/zi?v=home"
                onClick={(e) => { e.preventDefault(); setZr(null); setCodeHits(null); setView({ kind: 'home', key: '' }); setCh(''); nav({ kind: 'home', key: '' }, ''); }}
                className="hidden shrink-0 text-sm text-secondary hover:text-vermilion tablet:inline"
            >簡介</a>
            <a
                href="/zi?z=list"
                onClick={(e) => { e.preventDefault(); onZList(''); }}
                className="hidden shrink-0 text-sm text-secondary hover:text-vermilion tablet:inline"
            >未收字</a>
        </div>
    );

    if (zr) {
        return (
            <div className="mx-auto w-full max-w-[1440px]">
                {topBar}
                <div className="min-h-[70vh] px-4 py-6 tablet:px-8">
                    {hitsView}
                    {error ? <p className="text-secondary">字典數據沒讀到（{error}）。稍後再試。</p>
                        : !index ? <p className="text-secondary">讀取數據…</p>
                        : zr.kind === 'zid'
                            ? <ZidPage zid={zr.zid} rows={zids} index={index} onGo={go} onZid={onZid} onList={(q) => onZList(q)} />
                            : <ZidList q={zr.q} st={zr.st} rows={zids} index={index} onZid={onZid} onFilter={(q, st) => goZ({ kind: 'list', q, st }, true)} />}
                </div>
            </div>
        );
    }

    if (view.kind === 'home') {
        return (
            <ZiHome
                index={index}
                error={error}
                onSearch={search}
                onGo={go}
                onZid={onZid}
                onZList={onZList}
                searchBox={<SearchBox onSearch={search} size="large" />}
                codeHits={hitsView}
            />
        );
    }

    return (
        <div className="mx-auto w-full max-w-[1440px]">
            {topBar}
            <div className="grid grid-cols-1 desktop:h-[calc(100vh-9rem)] desktop:min-h-[560px] desktop:grid-cols-[250px_minmax(300px,0.9fr)_minmax(0,1.5fr)]">
                <details className="border-b border-border desktop:hidden">
                    <summary className="cursor-pointer px-4 py-2.5 text-sm text-secondary">來源與字符集（{view.kind === 'book' ? view.key : view.kind === 'block' ? '區' : view.kind === 'irg' ? 'IRG' : '檢索'}）</summary>
                    <div className="h-[420px]"><SourceNav index={index} view={view} onView={(v) => openView(v)} /></div>
                </details>
                <aside aria-label="檢索與來源" className="hidden min-h-0 border-r border-border desktop:block">
                    <SourceNav index={index} view={view} onView={(v) => openView(v)} />
                </aside>
                <main aria-label="字符列表" className="h-[52vh] min-h-0 border-b border-border desktop:h-auto desktop:border-b-0 desktop:border-r">
                    <Board index={index} view={view} board={board} selected={ch} onPick={pickCell} notice={hitsView ? <div className="px-3 pt-3">{hitsView}</div> : undefined} />
                </main>
                <section id="zi-main" aria-label="字符詳情" className="min-h-[60vh] min-w-0 desktop:min-h-0 desktop:overflow-y-auto">
                    {error ? (
                        <p className="p-6 text-secondary">字典數據沒讀到（{error}）。稍後再試。</p>
                    ) : !index || (ch && loaded?.ch !== ch) ? (
                        <p className="p-6 text-secondary">讀取數據…</p>
                    ) : !ch ? (
                        <p className="p-6 text-secondary">在中間選一個字，或在上面輸入。</p>
                    ) : (
                        <CharDetail
                            ch={ch}
                            rec={loaded!.rec}
                            alias={loaded!.alias}
                            index={index}
                            opt={opt}
                            setOpt={setOpt}
                            showRelated={showRelated}
                            setShowRelated={setShowRelated}
                            showNear={showNear}
                            setShowNear={setShowNear}
                            onGo={go}
                            onZid={onZid}
                        />
                    )}
                </section>
            </div>
        </div>
    );
}

function SearchBox({ onSearch, size = 'normal' }: { onSearch: (q: string) => void; size?: 'normal' | 'large' }) {
    const [v, setV] = useState('');
    const large = size === 'large';
    return (
        <form role="search" className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onSearch(v); }}>
            <input
                value={v}
                onChange={(e) => setV(e.target.value)}
                placeholder="查字：一個字、U+6B77、五筆倉頡碼、IDS、Z 號"
                aria-label="查字"
                className={`w-full rounded-md border border-border bg-white text-ink outline-none focus:border-vermilion ${large ? 'px-4 py-3 text-lg shadow-sm' : 'px-3 py-2 text-base'}`}
            />
            <button type="submit" className={`shrink-0 rounded-md bg-vermilion text-white hover:bg-vermilion/90 ${large ? 'px-7 text-lg' : 'px-4'}`}>查</button>
        </form>
    );
}

function CodeHits({ hits, onGo, onClose }: { hits: CodeHitsData; onGo: (c: string) => void; onClose: () => void }) {
    const block = (title: string, rows: [string, string[]][]) => (
        <div className="min-w-0 flex-1">
            <h3 className="mb-1 text-sm font-medium text-secondary">{title}</h3>
            {rows.length === 0 ? <p className="text-sm text-secondary">無</p> : (
                <ul className="space-y-1 text-sm">
                    {rows.map(([code, chars]) => (
                        <li key={code} className="flex gap-2">
                            <span className="w-14 shrink-0 font-mono text-secondary">{code}</span>
                            <span className="flex flex-wrap gap-1">
                                {chars.map((c) => <button key={c} type="button" onClick={() => onGo(c)} className="text-xl hover:text-vermilion">{c}</button>)}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
    return (
        <section className="mb-6 rounded-lg border border-border bg-white p-4">
            <div className="mb-2 flex items-baseline justify-between">
                <h2 className="font-medium">輸入碼「{hits.q}」</h2>
                <button type="button" onClick={onClose} className="text-sm text-secondary hover:text-ink">收起</button>
            </div>
            <div className="flex flex-col gap-4 tablet:flex-row">{block('五筆', hits.wb)}{block('倉頡', hits.cj)}</div>
        </section>
    );
}

