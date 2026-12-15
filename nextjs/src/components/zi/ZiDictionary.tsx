'use client';

/**
 * 漢字字典。/zi 不帶 c 是首頁（ZiHome：查字框、示例字、規模、來源）；/zi?z=123 是未收字 Z123 的字頁，
 * /zi?z=list[&q=部件][&st=狀態] 是未收字瀏覽（見 ZidViews.tsx）；/zi?c=字 是字頁：
 * 上·查字條｜下兩欄：字頁｜右·關係網（本字往外兩層，見 lib/zi/graph.ts）。左欄檢字（分區）12-12 起去掉。
 * 頁面結構跟 hanzi 庫的表走：中欄主體是關係（異體、繁簡、通假、人定、部件對應、形近），每條標出處。
 * 設計見 open-guji/hanzi `doc/字典網站-設計初稿-2026-12-11.md`；數據讀法見 lib/zi/data.ts。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    getShard, getZiIndex, getZidList, lookupAlias, lookupCode,
    type ZiAlias, type ZiIndex, type ZiRecord, type ZiShard,
} from '@/lib/zi/data';
import { DEFAULT_GRAPH_OPTIONS, buildGraph, expandable, layoutGraph, type GraphEdge, type GraphOptions } from '@/lib/zi/graph';
import { REGIONS, blockName, blockOf, hex, idsRegionLabel, parseQuery, parseRs } from '@/lib/zi/meta';
import {
    DEFAULT_OPTIONS, GROUPS, isOwnSource, isWeakSource,
    partners, roleText, sourceLabel, type Group, type Options, type Partner,
} from '@/lib/zi/relations';
import { GLYPH_REGIONS, REGION_FONT_FAMILY, regionFontCovers } from '@/lib/zi/region';
import { foreignSourceName, isPrivateUse } from '@/lib/zi/pua';
import { findIds, findXref, parseZidQuery, zname } from '@/lib/zi/zid';
import { useSiteLocale } from '@/lib/site-locale';
import { localizeText } from '@/lib/ui-locale';
import ZiHome from './ZiHome';
import { AliasView, ZidLinks, ZidList, ZidPage, ZnSection, useZidList, type ZRoute } from './ZidViews';

/** 地址裏的字；沒有 c（或認不出）是首頁，返回 '' */
function readCharFromUrl(): string {
    if (typeof window === 'undefined') return '';
    const c = new URLSearchParams(window.location.search).get('c');
    if (!c) return '';
    const q = parseQuery(c);
    return q.kind === 'char' ? q.ch : '';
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
    // null：還沒讀地址；''：首頁
    const [ch, setCh] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [opt, setOpt] = useState<Options>(DEFAULT_OPTIONS);
    const [showRelated, setShowRelated] = useState(true);
    const [showNear, setShowNear] = useState(true);
    const [codeHits, setCodeHits] = useState<CodeHitsData | null>(null);
    const [zr, setZr] = useState<ZRoute | null>(null);
    const zids = useZidList(index, !!zr);

    // 首次：取入口索引、讀地址裏的字
    useEffect(() => {
        setZr(readZFromUrl());
        setCh(readCharFromUrl());
        getZiIndex().then(setIndex).catch((e) => setError(String(e?.message ?? e)));
        const onPop = () => { setCodeHits(null); setZr(readZFromUrl()); setCh(readCharFromUrl()); };
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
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

    const go = useCallback((next: string) => {
        setCodeHits(null);
        setZr(null);
        setCh(next);
        const url = next ? `${window.location.pathname}?c=${encodeURIComponent(next)}` : window.location.pathname;
        if (url !== `${window.location.pathname}${window.location.search}`) window.history.pushState(null, '', url);
        window.scrollTo({ top: 0, behavior: 'auto' });
    }, []);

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
        if (q.kind === 'char') go(q.ch);
        if (q.kind === 'code' && index) {
            const [wb, cj] = await Promise.all([lookupCode(index, 'wb', q.code), lookupCode(index, 'cj', q.code)]);
            setCodeHits({ q: q.code, wb: wb.slice(0, 30), cj: cj.slice(0, 30) });
        }
    }, [go, index, onZid, onZList]);



    if (ch === null) return <div className="min-h-[70vh]" />;

    const hitsView = codeHits && <CodeHits hits={codeHits} onGo={go} onClose={() => setCodeHits(null)} />;

    const topBar = (
        <div className="flex items-center gap-3 border-b border-border px-4 py-3 tablet:gap-5 tablet:px-8">
            <a
                href="/zi"
                onClick={(e) => { e.preventDefault(); go(''); }}
                className="shrink-0 text-base tracking-widest hover:text-vermilion mobile:text-xl"
            >漢字字典</a>
            <div className="min-w-0 flex-1 tablet:max-w-[640px]"><SearchBox onSearch={search} /></div>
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

    if (ch === '') {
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
            <div className="grid grid-cols-1 gap-0 tablet:grid-cols-[minmax(0,1fr)_300px] desktop:grid-cols-[minmax(0,1fr)_340px]">
            <div id="zi-main" className="min-h-[70vh] px-4 py-6 tablet:px-8">
                {hitsView}
                {error ? (
                    <p className="text-secondary">字典數據沒讀到（{error}）。稍後再試。</p>
                ) : !index || !loaded || loaded.ch !== ch ? (
                    <p className="text-secondary">讀取數據…</p>
                ) : (
                    <CharView ch={ch} rec={loaded.rec} alias={loaded.alias} index={index} opt={opt} showRelated={showRelated} onGo={go} onZid={onZid}>
                        <div className="mt-4 flex flex-wrap gap-4 text-sm text-secondary">
                            <label className="flex cursor-pointer items-center gap-1.5">
                                <input type="checkbox" checked={opt.showLink} onChange={(e) => setOpt({ ...opt, showLink: e.target.checked })} />
                                含字統網連線（噪聲多，如字喃同音）
                            </label>
                            <label className="flex cursor-pointer items-center gap-1.5">
                                <input type="checkbox" checked={showRelated} onChange={(e) => setShowRelated(e.target.checked)} />
                                顯示部件對應
                            </label>
                        </div>
                    </CharView>
                )}
            </div>

            <aside aria-label="關係網" className="border-t border-border bg-paper/60 tablet:border-l tablet:border-t-0">
                <div className="tablet:sticky tablet:top-16 tablet:max-h-[calc(100vh-4rem)] tablet:overflow-y-auto">
                    {index && loaded?.ch === ch && (
                        <RelationGraph
                            ch={ch}
                            rec={loaded.rec}
                            index={index}
                            opt={{ ...DEFAULT_GRAPH_OPTIONS, ...opt, showRelated, showNear }}
                            setShowNear={setShowNear}
                            onGo={go}
                        />
                    )}
                </div>
            </aside>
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

function SourceTag({ src }: { src: string }) {
    const cls = isOwnSource(src)
        ? 'bg-vermilion/10 text-vermilion'
        : isWeakSource(src) ? 'bg-black/5 text-secondary' : 'bg-[#e8eef6] text-[#22426b]';
    return <span title={src} className={`whitespace-nowrap rounded px-1.5 text-xs leading-5 ${cls}`}>{sourceLabel(src)}</span>;
}

function Tile({ p, group, onGo }: { p: Partner; group: Group; onGo: (c: string) => void }) {
    const role = roleText(p, group.key);
    const shown = p.sources.slice(0, 4);
    return (
        <button
            type="button"
            onClick={() => onGo(p.ch)}
            title={`U+${hex(p.ch)}：${p.sources.map(sourceLabel).join('、')}`}
            className={`flex min-w-[68px] max-w-[132px] flex-col items-center gap-1 rounded-lg border bg-white px-2 pb-1.5 pt-2 text-center hover:border-ink ${p.confirmed && group.key === 'var' ? 'border-vermilion ring-1 ring-inset ring-vermilion' : 'border-border'}`}
        >
            <span className="text-[34px] leading-tight">{p.ch}</span>
            {role && <span className="text-xs text-vermilion">{role}</span>}
            <span className="flex flex-wrap justify-center gap-1">
                {shown.map((s) => <SourceTag key={s} src={s} />)}
                {p.sources.length > shown.length && <span className="rounded bg-black/5 px-1.5 text-xs leading-5 text-secondary">+{p.sources.length - shown.length}</span>}
            </span>
        </button>
    );
}

function Section({ title, desc, children }: { title: React.ReactNode; desc?: string; children: React.ReactNode }) {
    return (
        <section className="pt-6">
            <h2 className="mb-2.5 flex flex-wrap items-baseline gap-x-3 text-[15px] font-semibold">
                {title}
                {desc && <small className="text-[13px] font-normal text-secondary">{desc}</small>}
            </h2>
            {children}
        </section>
    );
}

function CharView({ ch, rec, alias, index, opt, showRelated, onGo, onZid, children }: {
    ch: string; rec: ZiRecord | null; alias?: ZiAlias[]; index: ZiIndex; opt: Options; showRelated: boolean;
    onGo: (c: string) => void; onZid: (n: number) => void; children: React.ReactNode;
}) {
    const cp = ch.codePointAt(0)!;
    const groups = useMemo(() => GROUPS.map((g) => ({ g, ps: rec ? partners(rec, g, opt) : [] })), [rec, opt]);
    const nRelated = new Set(groups.flatMap((x) => x.ps.map((p) => p.ch))).size;
    const rs = (rec?.rs ?? '').split(' ').map(parseRs).filter((x): x is NonNullable<typeof x> => !!x);
    const block = blockName(rec?.b ?? blockOf(cp)?.key);
    const foreign = isPrivateUse(cp);
    // 外來私用碼字體裏沒有字形，顯示虛線佔位框
    const placeholder = foreign;

    return (
        <article>
            <header className="grid grid-cols-1 items-center gap-6 border-b-2 border-ink pb-5 mobile:grid-cols-[auto_minmax(0,1fr)]">
                <div
                    aria-label="字頭"
                    className="grid aspect-square w-[150px] place-items-center border border-border bg-white text-[108px] leading-none"
                    style={{ backgroundImage: 'linear-gradient(#e7e2d6,#e7e2d6),linear-gradient(#e7e2d6,#e7e2d6)', backgroundSize: '1px 100%,100% 1px', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }}
                >{placeholder ? <PuaPlaceholder cp={cp} size="large" /> : ch}</div>
                <div>
                    <div className="text-sm tabular-nums text-secondary">U+{hex(ch)} · 十進制 {cp}</div>
                    <h1 className="mb-2.5 mt-1 text-4xl">{placeholder ? (alias?.find((a) => a[1])?.[1] || `U+${hex(ch)}`) : ch}</h1>
                    <div className="flex flex-wrap gap-1.5 text-[13px]">
                        {block && <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">漢字 · {block}</span>}
                        {foreign && <span className="rounded-full bg-black/5 px-2.5 py-0.5 text-secondary">私用區碼位</span>}
                        {rec?.s ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.s} 畫</span> : null}
                        {rs.map((r) => (
                            <span key={`${r.num}.${r.extra}`} className="rounded-full border border-border bg-white px-2.5 py-0.5">
                                部首 <span>{r.radical}</span>{r.simplified ? '（簡化）' : ''} · 部外 {r.extra} 畫
                            </span>
                        ))}
                        {rec?.kx && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">康熙 {rec.kx}</span>}
                        {rec && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{nRelated} 個相關字</span>}
                        {rec?.f?.length ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.f.length} 個未編碼形</span> : null}
                        {rec?.zn?.length ? <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">{rec.zn.length} 個未收字</span> : null}
                    </div>
                </div>
            </header>

            {foreign ? (
                <AliasView ch={ch} alias={alias ?? []} index={index} onGo={onGo} onZid={onZid} SourceTag={SourceTag} />
            ) : !rec ? (
                <p className="pt-6 text-secondary">庫裏沒有這個字的記錄{blockOf(cp) ? '' : '（不在漢字各區）'}。</p>
            ) : (
                <>
                    <RegionGlyphs ch={ch} rec={rec} simp={groups.find((x) => x.g.key === 'simp')?.ps ?? []} onGo={onGo} />
                    {groups.map(({ g, ps }) => {
                        if (g.key === 'rel' && !showRelated) return null;
                        if (!ps.length && (g.key === 'dist' || g.key === 'borrow' || g.key === 'rel')) return null;
                        return (
                            <Section key={g.key} title={`${g.title}（${ps.length}）`} desc={g.desc}>
                                {ps.length ? (
                                    <div className="flex flex-wrap gap-2">{ps.map((p) => <Tile key={p.ch} p={p} group={g} onGo={onGo} />)}</div>
                                ) : <p className="text-sm text-secondary">無</p>}
                            </Section>
                        );
                    })}
                    {children}

                    {rec.zn?.length ? <ZnSection zn={rec.zn} index={index} onZid={onZid} /> : null}
                    {rec.f?.length ? <FormsSection forms={rec.f} index={index} onGo={onGo} onZid={onZid} /> : null}

                    <div className="grid grid-cols-1 gap-x-8 tablet:grid-cols-2">
                        <Section title="構形 IDS" desc="地區標記：通用＝各地字形相同">
                            {rec.ids?.length ? rec.ids.map(([seq, reg]) => (
                                <div key={`${seq}${reg}`} className="flex items-baseline gap-2 py-0.5">
                                    <span className="text-[22px] tracking-wide">{seq}</span>
                                    {reg && <span className="rounded bg-black/5 px-1.5 text-xs text-secondary">{idsRegionLabel(reg)}</span>}
                                </div>
                            )) : <p className="text-sm text-secondary">無</p>}
                        </Section>
                        <Section title="輸入碼" desc="項目組字表">
                            <table className="w-full text-sm">
                                <tbody>
                                    <tr className="border-b border-border"><th className="w-16 py-1.5 text-left font-normal text-secondary">五筆</th><td className="font-mono">{rec.wb?.join(' · ') || '—'}</td></tr>
                                    <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">倉頡</th><td className="font-mono">{rec.cj?.join(' · ') || '—'}</td></tr>
                                </tbody>
                            </table>
                        </Section>
                    </div>

                    <Section title="各地來源" desc="IRG 源編號（Unihan）；字形按地區字體近似，不是源字形圖">
                        <IrgTable ch={ch} src={rec.src} />
                    </Section>
                </>
            )}

            <footer className="mt-8 border-t border-border pt-3.5 text-[13px] leading-relaxed text-secondary">
                數據版本 {index.version}{index.release ? `（發佈號 ${index.release}）` : ''}，共 {index.chars.toLocaleString()} 字。
                藍色來源是異體字典（幾家認按家族算，同一路出身只算一家）；灰色是證據或旁證（部件檢索、字統網、項目組字表），不計家數；硃色是本項目的人定與刻本實證。
                關係來自 {index.sources.length} 個來源，各自許可見來源表。
            </footer>
        </article>
    );
}

function FormsSection({ forms, index, onGo, onZid }: {
    forms: [string, string, string][]; index: ZiIndex; onGo: (c: string) => void; onZid: (n: number) => void;
}) {
    const [all, setAll] = useState(false);
    const zids = useZidList(index);
    const shown = all ? forms : forms.slice(0, 24);
    return (
        <Section title={`未編碼異體形（${forms.length}）`} desc="Unicode 未收，按 IDS 認">
            <div className="flex flex-wrap gap-2">
                {shown.map(([key, src, ref]) => (
                    <span key={`${key}${src}${ref}`} title={ref} className="flex flex-col items-center gap-1 rounded-lg border border-border bg-white px-2 py-1.5">
                        <span className="text-lg">{key.replace(/\.$/, '')}</span>
                        <SourceTag src={src} />
                        <ZidLinks ids={key} rows={zids} onZid={onZid} />
                        {ref.split(';').filter((r) => /^U\+[0-9A-F]{4,6}$/.test(r)).map((r) => (
                            <button
                                key={r}
                                type="button"
                                onClick={() => onGo(String.fromCodePoint(parseInt(r.slice(2), 16)))}
                                title={`${foreignSourceName(src)}給這個形的私用碼`}
                                className="font-mono text-[11px] text-secondary hover:text-vermilion"
                            >{r}</button>
                        ))}
                        {ref.split(';').filter((r) => /^Z[0-9]+$/.test(r)).map((r) => (
                            <button
                                key={r}
                                type="button"
                                onClick={() => onZid(parseInt(r.slice(1), 10))}
                                title="這個形的未收字編號"
                                className="font-mono text-[11px] text-secondary hover:text-vermilion"
                            >{r}</button>
                        ))}
                    </span>
                ))}
            </div>
            {forms.length > shown.length && (
                <button type="button" onClick={() => setAll(true)} className="mt-2 text-sm text-vermilion">另 {forms.length - shown.length} 個，全部顯示</button>
            )}
        </Section>
    );
}

/**
 * 地區字形：本字與它的繁簡對應字，各按大陸、香港、臺灣、日本、韓國的寫法並排（思源宋體按 lang 選字形）。
 * 本字那一行：該地區沒有 IRG 源編號的格子淡顯（該地原本不收這個碼位，字形只是字體的推斷）。
 */
function RegionGlyphs({ ch, rec, simp, onGo }: { ch: string; rec: ZiRecord; simp: Partner[]; onGo: (c: string) => void }) {
    const rows = [{ ch, role: '本字', own: true }, ...simp.slice(0, 4).map((p) => ({ ch: p.ch, role: roleText(p, 'simp') || '繁簡', own: false }))];
    return (
        <Section title="地區字形" desc="同一碼位各地的規範寫法，用思源宋體按地區顯示；淡色＝該地沒有這個字的源編號">
            <div className="overflow-x-auto">
                <table className="w-full max-w-[560px] table-fixed text-center">
                    <thead>
                        <tr className="text-[13px] text-secondary">
                            <th className="w-16 pb-1 text-left font-normal" />
                            {GLYPH_REGIONS.map((r) => <th key={r.irg} className="pb-1 font-normal">{r.name}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => {
                            const covered = regionFontCovers(row.ch);
                            return (
                                <tr key={row.ch} className="border-t border-border">
                                    <th className="py-1 text-left text-xs font-normal text-secondary">
                                        {row.own ? row.role : (
                                            <button type="button" onClick={() => onGo(row.ch)} className="hover:text-vermilion">
                                                <span className="text-lg text-ink">{row.ch}</span> {row.role}
                                            </button>
                                        )}
                                    </th>
                                    {covered ? GLYPH_REGIONS.map((r) => {
                                        const dim = row.own && !rec.src?.[r.irg]?.length;
                                        return (
                                            <td
                                                key={r.irg}
                                                lang={r.lang}
                                                title={`${row.ch} U+${hex(row.ch)} · ${r.name}${dim ? '（該地無源編號）' : ''}`}
                                                className={`py-1 text-[40px] leading-tight ${dim ? 'opacity-30' : ''}`}
                                                style={{ fontFamily: REGION_FONT_FAMILY }}
                                            >{row.ch}</td>
                                        );
                                    }) : (
                                        <td colSpan={GLYPH_REGIONS.length} className="py-3 text-sm text-secondary">
                                            缺字：思源宋體未收 U+{hex(row.ch)}，無從對照各地字形
                                        </td>
                                    )}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </Section>
    );
}

function IrgTable({ ch, src }: { ch: string; src?: Record<string, string[]> }) {
    const rows = REGIONS.filter(([k]) => src?.[k]?.length);
    if (!rows.length) return <p className="text-sm text-secondary">無</p>;
    const regionFont = regionFontCovers(ch);
    return (
        <table className="w-full text-sm">
            <thead><tr className="border-b border-border text-left text-[13px] text-secondary"><th className="w-14 py-1.5 font-normal">字形</th><th className="font-normal">地區</th><th className="font-normal">源編號</th></tr></thead>
            <tbody>
                {rows.map(([k, name, lang]) => (
                    <tr key={k} className="border-b border-border">
                        <td
                            lang={lang}
                            className="py-1 text-[28px] leading-none"
                            style={regionFont && GLYPH_REGIONS.some((r) => r.irg === k) ? { fontFamily: REGION_FONT_FAMILY } : undefined}
                        >{ch}</td>
                        <td>{name}</td>
                        <td className="font-mono tabular-nums">{src![k].join(' · ')}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

/** 關係線的樣式：顏色、線型、圖例名 */
const EDGE_STYLE: Record<GraphEdge['kind'], { color: string; dash?: string; label: string }> = {
    var: { color: '#8B0000', label: '異體' },
    simp: { color: '#22426b', label: '繁簡' },
    borrow: { color: '#b7791f', dash: '5 3', label: '通假' },
    dist: { color: '#999999', dash: '2 3', label: '人定不是' },
    rel: { color: '#b9b2a0', label: '部件對應' },
    near: { color: '#b9b2a0', dash: '1 3', label: '形近' },
};

function RelationGraph({ ch, rec, index, opt, setShowNear, onGo }: {
    ch: string; rec: ZiRecord | null; index: ZiIndex; opt: GraphOptions; setShowNear: (v: boolean) => void; onGo: (c: string) => void;
}) {
    // 第二層要讀第一層異體、繁簡字的記錄（各在自己的分片裏，取過的有緩存）
    const [more, setMore] = useState<{ ch: string; recs: Map<string, ZiRecord> } | null>(null);
    const [hover, setHover] = useState<string | null>(null);
    const { showLink, showRelated, showNear, max1, max2, maxNear } = opt;
    // 父組件每次渲染都給新對象，按字段記住
    const gopt = useMemo<GraphOptions>(() => ({ showLink, showRelated, showNear, max1, max2, maxNear }), [showLink, showRelated, showNear, max1, max2, maxNear]);
    useEffect(() => {
        setHover(null);
        if (!rec) return;
        let live = true;
        const want = expandable(rec, gopt);
        Promise.all(want.map((c) => getShard(index, c.codePointAt(0)!).then((sh) => [c, sh?.[c]] as const).catch(() => [c, undefined] as const)))
            .then((rows) => {
                if (!live) return;
                const m = new Map<string, ZiRecord>();
                rows.forEach(([c, r]) => { if (r) m.set(c, r); });
                setMore({ ch, recs: m });
            });
        return () => { live = false; };
    }, [ch, rec, index, gopt]);

    const recs = more?.ch === ch ? more.recs : null;
    const graph = useMemo(() => buildGraph(ch, (c) => (c === ch ? rec : recs?.get(c)), gopt), [ch, rec, recs, gopt]);
    const { nodes, size } = useMemo(() => layoutGraph(graph), [graph]);
    const pos = useMemo(() => new Map(nodes.map((n) => [n.ch, n])), [nodes]);
    const n1 = nodes.filter((n) => n.hop === 1).length;
    const n2 = nodes.filter((n) => n.hop === 2).length;
    const lit = (e: GraphEdge) => !hover || e.a === hover || e.b === hover;
    // 平時只畫骨架（本字到第一層、第二層到經由的字），其餘的線指到字上纔出，免得糊成一團
    const spine = (e: GraphEdge) => {
        if (e.a === ch || e.b === ch) return true;
        const pa = pos.get(e.a);
        const pb = pos.get(e.b);
        return pa?.via === e.b || pb?.via === e.a;
    };
    const near = useMemo(() => {
        if (!hover) return null;
        const s = new Set([hover]);
        graph.edges.forEach((e) => { if (e.a === hover) s.add(e.b); if (e.b === hover) s.add(e.a); });
        return s;
    }, [hover, graph]);
    const kindsShown = [...new Set(graph.edges.map((e) => e.kind))];

    return (
        <div className="px-4 pb-6 pt-4">
            <b className="block font-medium">關係網</b>
            <p className="text-[13px] leading-relaxed text-secondary">
                {rec ? (n1 ? <>本字直連 {n1} 字{n2 ? <>，再順異體、繁簡往外一層 {n2} 字</> : null}{!recs && n1 ? '（讀取中…）' : ''}。指到字上看它的全部連線，點字跳過去。</> : '庫裏沒有這個字的關係。') : '庫裏沒有這個字的記錄。'}
                {graph.dropped.hop1 + graph.dropped.hop2 > 0 && <> 字多，只畫了關係最多的，另有 {graph.dropped.hop1 + graph.dropped.hop2} 字沒畫。</>}
            </p>
            {n1 > 0 && (
                <svg
                    viewBox={`${-size} ${-size} ${2 * size} ${2 * size}`}
                    className="mx-auto mt-2 block w-full max-w-[420px] select-none"
                    role="img"
                    aria-label={`${ch} 的關係網`}
                    onMouseLeave={() => setHover(null)}
                >
                    {graph.edges.map((e) => {
                        const a = pos.get(e.a);
                        const b = pos.get(e.b);
                        if (!a || !b) return null;
                        if (!spine(e) && !(hover && lit(e))) return null;
                        const st = EDGE_STYLE[e.kind];
                        const strong = e.kind === 'var' && e.confirmed;
                        return (
                            <line
                                key={`${e.a}${e.b}`}
                                x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                                stroke={st.color}
                                strokeWidth={strong ? 2.2 : 1.2}
                                strokeDasharray={st.dash}
                                opacity={lit(e) ? (a.hop + b.hop >= 3 ? 0.55 : 0.85) : 0.08}
                            >
                                <title>{`${e.a}—${e.b}：${e.kinds.map((k) => EDGE_STYLE[k].label).join('、')}${strong ? '（確證）' : ''}`}</title>
                            </line>
                        );
                    })}
                    {nodes.map((n) => {
                        const center = n.hop === 0;
                        const dim = near && !near.has(n.ch);
                        return (
                            <g
                                key={n.ch}
                                transform={`translate(${n.x} ${n.y})`}
                                className={center ? '' : 'cursor-pointer'}
                                opacity={dim ? 0.25 : 1}
                                onMouseEnter={() => setHover(n.ch)}
                                onClick={() => !center && onGo(n.ch)}
                                role={center ? undefined : 'link'}
                                aria-label={center ? undefined : `${n.ch} U+${hex(n.ch)}`}
                                tabIndex={center ? undefined : 0}
                                onKeyDown={(ev) => { if (!center && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); onGo(n.ch); } }}
                                onFocus={() => setHover(n.ch)}
                            >
                                <title>{`${n.ch} U+${hex(n.ch)}${n.kind ? ` · ${EDGE_STYLE[n.kind].label}` : ''}${n.via ? `（經 ${n.via}）` : ''}`}</title>
                                <circle
                                    r={n.r}
                                    fill={center ? '#f6e7e3' : '#ffffff'}
                                    stroke={center ? '#8B0000' : n.kind ? EDGE_STYLE[n.kind].color : '#D4CFC0'}
                                    strokeWidth={center ? 1.8 : n.hop === 1 ? 1.2 : 0.8}
                                />
                                <text
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fontSize={n.r * 1.25}
                                   
                                    fill={center ? '#8B0000' : '#2b2b2b'}
                                >{n.ch}</text>
                            </g>
                        );
                    })}
                </svg>
            )}
            {n1 > 0 && (
                <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-secondary">
                    {kindsShown.sort((a, b) => Object.keys(EDGE_STYLE).indexOf(a) - Object.keys(EDGE_STYLE).indexOf(b)).map((k) => (
                        <li key={k} className="flex items-center gap-1">
                            <svg width="20" height="6" aria-hidden><line x1="0" y1="3" x2="20" y2="3" stroke={EDGE_STYLE[k].color} strokeWidth={k === 'var' ? 2.2 : 1.4} strokeDasharray={EDGE_STYLE[k].dash} /></svg>
                            {EDGE_STYLE[k].label}{k === 'var' ? '（粗＝確證）' : ''}
                        </li>
                    ))}
                </ul>
            )}
            {rec && (
                <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[13px] text-secondary">
                    <input type="checkbox" checked={opt.showNear} onChange={(e) => setShowNear(e.target.checked)} />含形近字
                </label>
            )}
        </div>
    );
}

/** 本標準私用碼在字體裏還沒有字形時的佔位：虛線框裏寫碼位末四位 */

/** 外來私用碼字體裏沒有字形：虛線框寫碼位末四位 */
function PuaPlaceholder({ cp, size = 'small' }: { cp: number; size?: 'small' | 'large' }) {
    const large = size === 'large';
    return (
        <span
            title={`U+${cp.toString(16).toUpperCase()}：字體裏沒有這個字形`}
            className={`grid place-items-center rounded border-2 border-dashed border-secondary/60 font-mono text-secondary ${large ? 'h-[104px] w-[104px] text-2xl' : 'h-9 w-9 text-[11px]'}`}
        >{cp.toString(16).toUpperCase().slice(-4)}</span>
    );
}
