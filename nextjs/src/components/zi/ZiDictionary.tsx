'use client';

/**
 * 汉字字典。/zi 不带 c 是首页（ZiHome：查字框、示例字、规模、来源）；/zi?c=字 是字页：
 * 上·查字条｜下两栏：字页｜右·关系网（本字往外两层，见 lib/zi/graph.ts）。左栏检字（分区）12-12 起先隐藏，分区挪到首页。
 * 页面结构跟 hanzi 库的表走：中栏主体是关系（异体、繁简、通假、人定、部件对应、形近），每条标出处。
 * 设计见 open-guji/hanzi `doc/字典网站-设计初稿-2026-12-11.md`；数据读法见 lib/zi/data.ts。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    exemplarUrl, getShard, getUcharList, getZiIndex, lookupAlias, lookupCode,
    type ZiAlias, type ZiIndex, type ZiRecord, type ZiShard, type ZiUchar,
} from '@/lib/zi/data';
import { DEFAULT_GRAPH_OPTIONS, buildGraph, expandable, layoutGraph, type GraphEdge, type GraphOptions } from '@/lib/zi/graph';
import { BLOCKS, REGIONS, blockName, blockOf, hex, idsRegionLabel, parseQuery, parseRs } from '@/lib/zi/meta';
import {
    DEFAULT_OPTIONS, GROUPS, isOwnSource, isWeakSource,
    partners, roleText, sourceLabel, type Group, type Options, type Partner,
} from '@/lib/zi/relations';
import { GLYPH_REGIONS, REGION_FONT_FAMILY, regionFontCovers } from '@/lib/zi/region';
import { UCHAR_STATUS, ZONE_NAME, foreignSourceName, isForeignPua, looksLikeIds, placeholderText, ucharZone } from '@/lib/zi/pua';
import ZiHome from './ZiHome';

/** 地址里的字；没有 c（或认不出）是首页，返回 '' */
function readCharFromUrl(): string {
    if (typeof window === 'undefined') return '';
    const c = new URLSearchParams(window.location.search).get('c');
    if (!c) return '';
    const q = parseQuery(c);
    return q.kind === 'char' ? q.ch : '';
}

type CodeHitsData = { q: string; wb: [string, string[]][]; cj: [string, string[]][] };

type Loaded = { ch: string; rec: ZiRecord | null; shard: ZiShard | null; alias?: ZiAlias[] };

export default function ZiDictionary() {
    const [index, setIndex] = useState<ZiIndex | null>(null);
    const [error, setError] = useState<string>('');
    // null：还没读地址；''：首页
    const [ch, setCh] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [opt, setOpt] = useState<Options>(DEFAULT_OPTIONS);
    const [showRelated, setShowRelated] = useState(true);
    const [showNear, setShowNear] = useState(true);
    const [codeHits, setCodeHits] = useState<CodeHitsData | null>(null);

    // 首次：取入口索引、读地址里的字
    useEffect(() => {
        setCh(readCharFromUrl());
        getZiIndex().then(setIndex).catch((e) => setError(String(e?.message ?? e)));
        const onPop = () => { setCodeHits(null); setCh(readCharFromUrl()); };
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, []);

    // 字变了：取它所在的分片
    useEffect(() => {
        if (!index || !ch) return;
        let live = true;
        const cp = ch.codePointAt(0)!;
        if (isForeignPua(cp)) {
            // 外来私用码不当字头，只查别名表
            lookupAlias(index, ch)
                .then((alias) => { if (live) setLoaded({ ch, rec: null, shard: null, alias }); })
                .catch((e) => { if (live) setError(String(e?.message ?? e)); });
            return () => { live = false; };
        }
        getShard(index, cp)
            .then((shard) => { if (live) setLoaded({ ch, rec: shard?.[ch] ?? null, shard }); })
            .catch((e) => { if (live) setError(String(e?.message ?? e)); });
        return () => { live = false; };
    }, [index, ch]);

    useEffect(() => {
        if (ch) document.title = `${ch} U+${hex(ch)} - 汉字字典`;
        else if (ch === '') document.title = '汉字字典';
    }, [ch]);

    const go = useCallback((next: string) => {
        setCodeHits(null);
        setCh(next);
        const url = next ? `${window.location.pathname}?c=${encodeURIComponent(next)}` : window.location.pathname;
        if (url !== `${window.location.pathname}${window.location.search}`) window.history.pushState(null, '', url);
        window.scrollTo({ top: 0, behavior: 'auto' });
    }, []);

    const search = useCallback(async (raw: string) => {
        if (looksLikeIds(raw) && index) {
            // IDS：先查本项目私用码登记册，同 IDS 的直接去那个码
            const hit = (await getUcharList(index).catch(() => [])).find((r) => r[3] === raw.trim());
            if (hit) { go(hit[0]); return; }
        }
        const q = parseQuery(raw);
        if (q.kind === 'char') go(q.ch);
        if (q.kind === 'code' && index) {
            const [wb, cj] = await Promise.all([lookupCode(index, 'wb', q.code), lookupCode(index, 'cj', q.code)]);
            setCodeHits({ q: q.code, wb: wb.slice(0, 30), cj: cj.slice(0, 30) });
        }
    }, [go, index]);

    const goBlock = useCallback((key: string) => {
        if (!index) return;
        const b = BLOCKS.find((x) => x.key === key);
        if (!b) return;
        const [lo] = b.ranges[0];
        // 区里第一个库里有的分片的第一个字
        const keys = Object.keys(index.files).filter((k) => k.startsWith('c:')).map((k) => parseInt(k.slice(2), 16)).sort((a, z) => a - z);
        const hi = keys.find((h) => (h << 8) + 0xff >= lo && b.ranges.some(([l, r]) => (h << 8) <= r && (h << 8) + 0xff >= l));
        if (hi === undefined) return;
        getShard(index, hi << 8).then((shard) => {
            const first = Object.keys(shard ?? {}).map((c) => c.codePointAt(0)!).filter((cp) => blockOf(cp)?.key === key).sort((a, z) => a - z)[0];
            if (first !== undefined) go(String.fromCodePoint(first));
        });
    }, [index, go]);


    if (ch === null) return <div className="min-h-[70vh]" />;

    const hitsView = codeHits && <CodeHits hits={codeHits} onGo={go} onClose={() => setCodeHits(null)} />;

    if (ch === '') {
        return (
            <ZiHome
                index={index}
                error={error}
                onSearch={search}
                onGo={go}
                onBlock={goBlock}
                searchBox={<SearchBox onSearch={search} size="large" />}
                codeHits={hitsView}
            />
        );
    }

    return (
        <div className="mx-auto w-full max-w-[1440px]">
            <div className="flex items-center gap-3 border-b border-border px-4 py-3 tablet:gap-5 tablet:px-8">
                <a
                    href="/zi"
                    onClick={(e) => { e.preventDefault(); go(''); }}
                    className="shrink-0 font-serif text-base tracking-widest hover:text-vermilion mobile:text-xl"
                >汉字字典</a>
                <div className="min-w-0 flex-1 tablet:max-w-[640px]"><SearchBox onSearch={search} /></div>
            </div>
            <div className="grid grid-cols-1 gap-0 tablet:grid-cols-[minmax(0,1fr)_300px] desktop:grid-cols-[minmax(0,1fr)_340px]">
            <div id="zi-main" className="min-h-[70vh] px-4 py-6 tablet:px-8">
                {hitsView}
                {error ? (
                    <p className="text-secondary">字典数据没读到（{error}）。稍后再试。</p>
                ) : !index || !loaded || loaded.ch !== ch ? (
                    <p className="text-secondary">读取数据…</p>
                ) : (
                    <CharView ch={ch} rec={loaded.rec} alias={loaded.alias} index={index} opt={opt} showRelated={showRelated} onGo={go}>
                        <div className="mt-4 flex flex-wrap gap-4 text-sm text-secondary">
                            <label className="flex cursor-pointer items-center gap-1.5">
                                <input type="checkbox" checked={opt.showLink} onChange={(e) => setOpt({ ...opt, showLink: e.target.checked })} />
                                含字统网连线（噪声多，如字喃同音）
                            </label>
                            <label className="flex cursor-pointer items-center gap-1.5">
                                <input type="checkbox" checked={showRelated} onChange={(e) => setShowRelated(e.target.checked)} />
                                显示部件对应
                            </label>
                        </div>
                    </CharView>
                )}
            </div>

            <aside aria-label="关系网" className="border-t border-border bg-paper/60 tablet:border-l tablet:border-t-0">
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
                placeholder="查字：一个字、U+6B77、五笔或仓颉码"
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
            {rows.length === 0 ? <p className="text-sm text-secondary">无</p> : (
                <ul className="space-y-1 text-sm">
                    {rows.map(([code, chars]) => (
                        <li key={code} className="flex gap-2">
                            <span className="w-14 shrink-0 font-mono text-secondary">{code}</span>
                            <span className="flex flex-wrap gap-1">
                                {chars.map((c) => <button key={c} type="button" onClick={() => onGo(c)} className="font-serif text-xl hover:text-vermilion">{c}</button>)}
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
                <h2 className="font-medium">输入码「{hits.q}」</h2>
                <button type="button" onClick={onClose} className="text-sm text-secondary hover:text-ink">收起</button>
            </div>
            <div className="flex flex-col gap-4 tablet:flex-row">{block('五笔', hits.wb)}{block('仓颉', hits.cj)}</div>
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
            <span className="font-serif text-[34px] leading-tight">{p.ch}</span>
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

function CharView({ ch, rec, alias, index, opt, showRelated, onGo, children }: {
    ch: string; rec: ZiRecord | null; alias?: ZiAlias[]; index: ZiIndex; opt: Options; showRelated: boolean; onGo: (c: string) => void; children: React.ReactNode;
}) {
    const cp = ch.codePointAt(0)!;
    const groups = useMemo(() => GROUPS.map((g) => ({ g, ps: rec ? partners(rec, g, opt) : [] })), [rec, opt]);
    const nRelated = new Set(groups.flatMap((x) => x.ps.map((p) => p.ch))).size;
    const rs = (rec?.rs ?? '').split(' ').map(parseRs).filter((x): x is NonNullable<typeof x> => !!x);
    const block = blockName(rec?.b ?? blockOf(cp)?.key);
    const u = rec?.u;
    const zone = ucharZone(cp);
    const foreign = isForeignPua(cp);
    // 本标准私用码字体还没有字形（glyph=none）时显示虚线占位框
    const placeholder = (zone && (!u || u.g === 'none' || !u.g)) || foreign;

    return (
        <article>
            <header className="grid grid-cols-1 items-center gap-6 border-b-2 border-ink pb-5 mobile:grid-cols-[auto_minmax(0,1fr)]">
                <div
                    aria-label="字头"
                    className="grid aspect-square w-[150px] place-items-center border border-border bg-white font-serif text-[108px] leading-none"
                    style={{ backgroundImage: 'linear-gradient(#e7e2d6,#e7e2d6),linear-gradient(#e7e2d6,#e7e2d6)', backgroundSize: '1px 100%,100% 1px', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }}
                >{placeholder ? <PuaPlaceholder cp={cp} size="large" /> : ch}</div>
                <div>
                    <div className="text-sm tabular-nums text-secondary">U+{hex(ch)} · 十进制 {cp}</div>
                    <h1 className="mb-2.5 mt-1 font-serif text-4xl">{placeholder ? (u?.ids || `U+${hex(ch)}`) : ch}</h1>
                    <div className="flex flex-wrap gap-1.5 text-[13px]">
                        {block && <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">汉字 · {block}</span>}
                        {zone && <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">本项目私用码 · {ZONE_NAME[zone]}</span>}
                        {u && <UcharStatusBadge st={u.st} />}
                        {foreign && <span className="rounded-full bg-black/5 px-2.5 py-0.5 text-secondary">外来私用码</span>}
                        {rec?.s ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.s} 画</span> : null}
                        {rs.map((r) => (
                            <span key={`${r.num}.${r.extra}`} className="rounded-full border border-border bg-white px-2.5 py-0.5">
                                部首 <span className="font-serif">{r.radical}</span>{r.simplified ? '（简化）' : ''} · 部外 {r.extra} 画
                            </span>
                        ))}
                        {rec?.kx && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">康熙 {rec.kx}</span>}
                        {rec && !u && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{nRelated} 个相关字</span>}
                        {rec?.f?.length ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.f.length} 个未编码形</span> : null}
                    </div>
                </div>
            </header>

            {foreign ? (
                <AliasView ch={ch} alias={alias ?? []} onGo={onGo} />
            ) : u ? (
                <UcharView ch={ch} u={u} index={index} onGo={onGo} />
            ) : !rec ? (
                <p className="pt-6 text-secondary">
                    {zone ? '本项目私用码登记册里没有这个码（还没发出，或不在当前数据版本里）。' : `库里没有这个字的记录${blockOf(cp) ? '' : '（不在汉字各区）'}。`}
                </p>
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
                                ) : <p className="text-sm text-secondary">无</p>}
                            </Section>
                        );
                    })}
                    {children}

                    {rec.un?.length ? <OwnCodesSection codes={rec.un} onGo={onGo} /> : null}
                    {rec.f?.length ? <FormsSection forms={rec.f} onGo={onGo} /> : null}

                    <div className="grid grid-cols-1 gap-x-8 tablet:grid-cols-2">
                        <Section title="构形 IDS" desc="地区标记：通用＝各地字形相同">
                            {rec.ids?.length ? rec.ids.map(([seq, reg]) => (
                                <div key={`${seq}${reg}`} className="flex items-baseline gap-2 py-0.5">
                                    <span className="font-serif text-[22px] tracking-wide">{seq}</span>
                                    {reg && <span className="rounded bg-black/5 px-1.5 text-xs text-secondary">{idsRegionLabel(reg)}</span>}
                                </div>
                            )) : <p className="text-sm text-secondary">无</p>}
                        </Section>
                        <Section title="输入码" desc="项目组字表">
                            <table className="w-full text-sm">
                                <tbody>
                                    <tr className="border-b border-border"><th className="w-16 py-1.5 text-left font-normal text-secondary">五笔</th><td className="font-mono">{rec.wb?.join(' · ') || '—'}</td></tr>
                                    <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">仓颉</th><td className="font-mono">{rec.cj?.join(' · ') || '—'}</td></tr>
                                </tbody>
                            </table>
                        </Section>
                    </div>

                    <Section title="各地来源" desc="IRG 源编号（Unihan）；字形按地区字体近似，不是源字形图">
                        <IrgTable ch={ch} src={rec.src} />
                    </Section>
                </>
            )}

            <footer className="mt-8 border-t border-border pt-3.5 text-[13px] leading-relaxed text-secondary">
                数据版本 {index.version}{index.release ? `（发布号 ${index.release}）` : ''}，共 {index.chars.toLocaleString()} 字。
                蓝色来源是异体字典（几家认按家族算，同一路出身只算一家）；灰色是证据或旁证（部件检索、字统网、项目组字表），不计家数；朱色是本项目的人定与刻本实证。
                关系来自 {index.sources.length} 个来源，各自许可见来源表。
            </footer>
        </article>
    );
}

function FormsSection({ forms, onGo }: { forms: [string, string, string][]; onGo: (c: string) => void }) {
    const [all, setAll] = useState(false);
    const shown = all ? forms : forms.slice(0, 24);
    return (
        <Section title={`未编码异体形（${forms.length}）`} desc="Unicode 未收，按 IDS 认">
            <div className="flex flex-wrap gap-2">
                {shown.map(([key, src, ref]) => (
                    <span key={`${key}${src}${ref}`} title={ref} className="flex flex-col items-center gap-1 rounded-lg border border-border bg-white px-2 py-1.5">
                        <span className="font-serif text-lg">{key.replace(/\.$/, '')}</span>
                        <SourceTag src={src} />
                        {ref.split(';').filter((r) => /^U\+[0-9A-F]{4,6}$/.test(r)).map((r) => (
                            <button
                                key={r}
                                type="button"
                                onClick={() => onGo(String.fromCodePoint(parseInt(r.slice(2), 16)))}
                                title={`${foreignSourceName(src)}给这个形的私用码`}
                                className="font-mono text-[11px] text-secondary hover:text-vermilion"
                            >{r}</button>
                        ))}
                    </span>
                ))}
            </div>
            {forms.length > shown.length && (
                <button type="button" onClick={() => setAll(true)} className="mt-2 text-sm text-vermilion">另 {forms.length - shown.length} 个，全部显示</button>
            )}
        </Section>
    );
}

/**
 * 地区字形：本字与它的繁简对应字，各按大陆、香港、台湾、日本、韩国的写法并排（思源宋体按 lang 选字形）。
 * 本字那一行：该地区没有 IRG 源编号的格子淡显（该地原本不收这个码位，字形只是字体的推断）。
 */
function RegionGlyphs({ ch, rec, simp, onGo }: { ch: string; rec: ZiRecord; simp: Partner[]; onGo: (c: string) => void }) {
    const rows = [{ ch, role: '本字', own: true }, ...simp.slice(0, 4).map((p) => ({ ch: p.ch, role: roleText(p, 'simp') || '繁简', own: false }))];
    return (
        <Section title="地区字形" desc="同一码位各地的规范写法，用思源宋体按地区显示；淡色＝该地没有这个字的源编号">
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
                                                <span className="font-serif text-lg text-ink">{row.ch}</span> {row.role}
                                            </button>
                                        )}
                                    </th>
                                    {covered ? GLYPH_REGIONS.map((r) => {
                                        const dim = row.own && !rec.src?.[r.irg]?.length;
                                        return (
                                            <td
                                                key={r.irg}
                                                lang={r.lang}
                                                title={`${row.ch} U+${hex(row.ch)} · ${r.name}${dim ? '（该地无源编号）' : ''}`}
                                                className={`py-1 text-[40px] leading-tight ${dim ? 'opacity-30' : ''}`}
                                                style={{ fontFamily: REGION_FONT_FAMILY }}
                                            >{row.ch}</td>
                                        );
                                    }) : (
                                        <td colSpan={GLYPH_REGIONS.length} className="py-3 text-sm text-secondary">
                                            缺字：思源宋体未收 U+{hex(row.ch)}，无从对照各地字形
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
    if (!rows.length) return <p className="text-sm text-secondary">无</p>;
    const regionFont = regionFontCovers(ch);
    return (
        <table className="w-full text-sm">
            <thead><tr className="border-b border-border text-left text-[13px] text-secondary"><th className="w-14 py-1.5 font-normal">字形</th><th className="font-normal">地区</th><th className="font-normal">源编号</th></tr></thead>
            <tbody>
                {rows.map(([k, name, lang]) => (
                    <tr key={k} className="border-b border-border">
                        <td
                            lang={lang}
                            className="py-1 font-serif text-[28px] leading-none"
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

/** 关系线的样式：颜色、线型、图例名 */
const EDGE_STYLE: Record<GraphEdge['kind'], { color: string; dash?: string; label: string }> = {
    var: { color: '#8B0000', label: '异体' },
    simp: { color: '#22426b', label: '繁简' },
    borrow: { color: '#b7791f', dash: '5 3', label: '通假' },
    dist: { color: '#999999', dash: '2 3', label: '人定不是' },
    rel: { color: '#b9b2a0', label: '部件对应' },
    near: { color: '#b9b2a0', dash: '1 3', label: '形近' },
};

function RelationGraph({ ch, rec, index, opt, setShowNear, onGo }: {
    ch: string; rec: ZiRecord | null; index: ZiIndex; opt: GraphOptions; setShowNear: (v: boolean) => void; onGo: (c: string) => void;
}) {
    // 第二层要读第一层异体、繁简字的记录（各在自己的分片里，取过的有缓存）
    const [more, setMore] = useState<{ ch: string; recs: Map<string, ZiRecord> } | null>(null);
    const [hover, setHover] = useState<string | null>(null);
    const { showLink, showRelated, showNear, max1, max2, maxNear } = opt;
    // 父组件每次渲染都给新对象，按字段记住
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
    // 平时只画骨架（本字到第一层、第二层到经由的字），其余的线指到字上才出，免得糊成一团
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
            <b className="block font-medium">关系网</b>
            <p className="text-[13px] leading-relaxed text-secondary">
                {rec ? (n1 ? <>本字直连 {n1} 字{n2 ? <>，再顺异体、繁简往外一层 {n2} 字</> : null}{!recs && n1 ? '（读取中…）' : ''}。指到字上看它的全部连线，点字跳过去。</> : '库里没有这个字的关系。') : '库里没有这个字的记录。'}
                {graph.dropped.hop1 + graph.dropped.hop2 > 0 && <> 字多，只画了关系最多的，另有 {graph.dropped.hop1 + graph.dropped.hop2} 字没画。</>}
            </p>
            {n1 > 0 && (
                <svg
                    viewBox={`${-size} ${-size} ${2 * size} ${2 * size}`}
                    className="mx-auto mt-2 block w-full max-w-[420px] select-none"
                    role="img"
                    aria-label={`${ch} 的关系网`}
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
                                <title>{`${e.a}—${e.b}：${e.kinds.map((k) => EDGE_STYLE[k].label).join('、')}${strong ? '（确证）' : ''}`}</title>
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
                                <title>{`${n.ch} U+${hex(n.ch)}${n.kind ? ` · ${EDGE_STYLE[n.kind].label}` : ''}${n.via ? `（经 ${n.via}）` : ''}`}</title>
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
                                    className="font-serif"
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
                            {EDGE_STYLE[k].label}{k === 'var' ? '（粗＝确证）' : ''}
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

/** 本标准私用码在字体里还没有字形时的占位：虚线框里写码位末四位 */
function PuaPlaceholder({ cp, size = 'small' }: { cp: number; size?: 'small' | 'large' }) {
    const large = size === 'large';
    return (
        <span
            title={`U+${cp.toString(16).toUpperCase()}：字体里还没有这个字形`}
            className={`grid place-items-center rounded border-2 border-dashed border-secondary/60 font-mono text-secondary ${large ? 'h-[104px] w-[104px] text-2xl' : 'h-9 w-9 text-[11px]'}`}
        >{placeholderText(cp)}</span>
    );
}

function UcharStatusBadge({ st }: { st: string }) {
    const s = UCHAR_STATUS[st];
    const cls = st === 'draft' ? 'bg-[#fdf3d8] text-[#8a5a00]' : s?.live ? 'border border-border bg-white' : 'bg-black/5 text-secondary';
    return <span title={s?.desc} className={`rounded-full px-2.5 py-0.5 ${cls}`}>{s?.name ?? st}</span>;
}

/** 首见出处 书:章:字格编号 → 文字 */
function firstSeenText(fs: string): string {
    const [book, juan, cell] = fs.split(':');
    return [book && `书 ${book}`, juan && `第 ${juan} 章`, cell && `字格 ${cell}`].filter(Boolean).join(' · ');
}

/** 本标准私用码的字页：内容全从登记册来 */
function UcharView({ ch, u, index, onGo }: { ch: string; u: ZiUchar; index: ZiIndex; onGo: (c: string) => void }) {
    const s = UCHAR_STATUS[u.st];
    const to = u.to && /^U\+[0-9A-F]{4,6}$/.test(u.to) ? String.fromCodePoint(parseInt(u.to.slice(2), 16)) : '';
    const img = exemplarUrl(index, u.ex);
    const idsChars = [...(u.ids ?? '')].filter((c) => blockOf(c.codePointAt(0)!));
    return (
        <>
            {s && !s.live && (
                <div className="mt-5 rounded-lg border border-vermilion/40 bg-vermilion/5 px-4 py-3 text-sm">
                    此码{s.name}：{s.desc}。
                    {to && <> 改用 <button type="button" onClick={() => onGo(to)} className="font-medium text-vermilion underline underline-offset-4">{u.to}</button>。</>}
                </div>
            )}
            {u.st === 'draft' && (
                <p className="mt-5 text-sm text-secondary">草稿码：{UCHAR_STATUS.draft.desc}。审定后会另发正式码，各书文本里统一改用新码。</p>
            )}
            <div className="grid grid-cols-1 gap-x-8 tablet:grid-cols-2">
                <Section title="构形 IDS" desc="登记册里的规范化 IDS">
                    {u.ids ? (
                        <>
                            <div className="font-serif text-[26px] tracking-wide">{u.ids}</div>
                            {idsChars.length > 0 && (
                                <div className="mt-1 flex flex-wrap gap-1 text-sm text-secondary">
                                    部件：{idsChars.map((c) => <button key={c} type="button" onClick={() => onGo(c)} className="font-serif text-lg text-ink hover:text-vermilion">{c}</button>)}
                                </div>
                            )}
                        </>
                    ) : <p className="text-sm text-secondary">无</p>}
                </Section>
                <Section title="最近字" desc="它是哪个字的异体就写哪个字，说不上就写字形最像的">
                    {u.near ? (
                        <button type="button" onClick={() => onGo(u.near!)} className="rounded-lg border border-border bg-white px-3 py-1 font-serif text-[34px] hover:border-ink">{u.near}</button>
                    ) : <p className="text-sm text-secondary">登记册里还没写</p>}
                </Section>
            </div>
            <Section title="刻例图" desc="这个字唯一的最终依据；字体只为显示">
                {img ? (
                    <figure className="inline-block rounded-lg border border-border bg-white p-2">
                        <a href={img} target="_blank" rel="noreferrer"><img src={img} alt={`${u.ids ?? ''} 刻例`} className="h-32 w-auto [image-rendering:auto]" /></a>
                        {u.fs && <figcaption className="mt-1 text-xs text-secondary">首见：{firstSeenText(u.fs)}</figcaption>}
                    </figure>
                ) : <p className="text-sm text-secondary">{u.ex ? '刻例图还没随这一版数据发出。' : '无'}{u.fs ? ` 首见：${firstSeenText(u.fs)}` : ''}</p>}
            </Section>
            <Section title="登记">
                <table className="w-full max-w-[640px] text-sm">
                    <tbody>
                        <tr className="border-b border-border"><th className="w-24 py-1.5 text-left font-normal text-secondary">码位</th><td className="font-mono">U+{hex(ch)}（{ZONE_NAME[u.z ?? ''] ?? '—'}）</td></tr>
                        <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">状态</th><td>{s?.name ?? u.st}{s ? `：${s.desc}` : ''}</td></tr>
                        {u.xr && <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">别家编号</th><td className="font-mono">{u.xr.split(';').join(' · ')}</td></tr>}
                        <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">字形</th><td>{u.g === 'auto' ? '由 IDS 自动合成' : u.g === 'hand' ? '人修过' : '字体里还没有'}</td></tr>
                        <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">登记</th><td>{[u.by, u.at].filter(Boolean).join(' · ') || '—'}</td></tr>
                        {u.note && <tr className="border-b border-border"><th className="py-1.5 text-left font-normal text-secondary">说明</th><td>{u.note}</td></tr>}
                    </tbody>
                </table>
            </Section>
        </>
    );
}

/** 最近字页上：以本字为最近字的本项目私用码 */
function OwnCodesSection({ codes, onGo }: { codes: string[]; onGo: (c: string) => void }) {
    return (
        <Section title={`本项目私用码（${codes.length}）`} desc="Unicode 未收、本项目登记发码的字，最近字是本字">
            <div className="flex flex-wrap gap-2">
                {codes.map((c) => {
                    const cp = c.codePointAt(0)!;
                    return (
                        <button key={c} type="button" onClick={() => onGo(c)} title={`U+${hex(c)}`} className="flex flex-col items-center gap-1 rounded-lg border border-border bg-white px-2 pb-1.5 pt-2 hover:border-ink">
                            <PuaPlaceholder cp={cp} />
                            <span className="font-mono text-[11px] text-secondary">U+{hex(c)}</span>
                        </button>
                    );
                })}
            </div>
        </Section>
    );
}

/** 外来私用码：不当字头，指回它对应的形与正字 */
function AliasView({ ch, alias, onGo }: { ch: string; alias: ZiAlias[]; onGo: (c: string) => void }) {
    return (
        <Section title="外来私用码" desc="别的来源自用的私用区码，不是本项目的码；这里只记它对应哪个形、归哪个正字">
            {alias.length ? (
                <ul className="space-y-2">
                    {alias.map(([src, ids, regular]) => (
                        <li key={`${src}${ids}${regular}`} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-white px-3 py-2 text-sm">
                            <SourceTag src={src} />
                            {ids ? <span className="font-serif text-xl">{ids}</span> : <span className="text-secondary">库里没有它的字形信息</span>}
                            {regular && (
                                <span>归 <button type="button" onClick={() => onGo(regular)} className="font-serif text-2xl hover:text-vermilion">{regular}</button></span>
                            )}
                        </li>
                    ))}
                </ul>
            ) : <p className="text-sm text-secondary">库里没有 U+{hex(ch)} 的来源记录。</p>}
        </Section>
    );
}
