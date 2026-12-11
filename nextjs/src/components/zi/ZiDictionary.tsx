'use client';

/**
 * 汉字字典（/zi?c=字）。三栏：左·检字（查字框、分区）｜中·字页｜右·本片字表（同一 256 码位分片）。
 * 页面结构跟 hanzi 库的表走：中栏主体是关系（异体、繁简、通假、人定、部件对应、形近），每条标出处。
 * 设计见 open-guji/hanzi `doc/字典网站-设计初稿-2026-12-11.md`；数据读法见 lib/zi/data.ts。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getShard, getZiIndex, lookupCode, type ZiIndex, type ZiRecord, type ZiShard } from '@/lib/zi/data';
import { BLOCKS, REGIONS, blockName, blockOf, hex, idsRegionLabel, parseQuery, parseRs } from '@/lib/zi/meta';
import {
    DEFAULT_OPTIONS, GROUPS, hasConfirmedVariant, hasRelations, isOwnSource, isWeakSource,
    partners, roleText, sourceLabel, type Group, type Options, type Partner,
} from '@/lib/zi/relations';
import { GLYPH_REGIONS, REGION_FONT_FAMILY, regionFontCovers } from '@/lib/zi/region';

const DEFAULT_CHAR = '歷';

function readCharFromUrl(): string {
    if (typeof window === 'undefined') return DEFAULT_CHAR;
    const c = new URLSearchParams(window.location.search).get('c');
    if (!c) return DEFAULT_CHAR;
    const q = parseQuery(c);
    return q.kind === 'char' ? q.ch : DEFAULT_CHAR;
}

type Loaded = { ch: string; rec: ZiRecord | null; shard: ZiShard | null };

export default function ZiDictionary() {
    const [index, setIndex] = useState<ZiIndex | null>(null);
    const [error, setError] = useState<string>('');
    const [ch, setCh] = useState<string>('');
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [opt, setOpt] = useState<Options>(DEFAULT_OPTIONS);
    const [showRelated, setShowRelated] = useState(true);
    const [onlyRel, setOnlyRel] = useState(false);
    const [codeHits, setCodeHits] = useState<{ q: string; wb: [string, string[]][]; cj: [string, string[]][] } | null>(null);

    // 首次：取入口索引、读地址里的字
    useEffect(() => {
        setCh(readCharFromUrl());
        getZiIndex().then(setIndex).catch((e) => setError(String(e?.message ?? e)));
        const onPop = () => setCh(readCharFromUrl());
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, []);

    // 字变了：取它所在的分片
    useEffect(() => {
        if (!index || !ch) return;
        let live = true;
        const cp = ch.codePointAt(0)!;
        getShard(index, cp)
            .then((shard) => { if (live) setLoaded({ ch, rec: shard?.[ch] ?? null, shard }); })
            .catch((e) => { if (live) setError(String(e?.message ?? e)); });
        return () => { live = false; };
    }, [index, ch]);

    useEffect(() => {
        if (ch) document.title = `${ch} U+${hex(ch)} - 汉字字典`;
    }, [ch]);

    const go = useCallback((next: string) => {
        setCodeHits(null);
        setCh(next);
        const url = `${window.location.pathname}?c=${encodeURIComponent(next)}`;
        if (url !== `${window.location.pathname}${window.location.search}`) window.history.pushState(null, '', url);
        document.getElementById('zi-main')?.scrollIntoView({ block: 'start', behavior: 'auto' });
    }, []);

    const search = useCallback(async (raw: string) => {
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

    const curBlock = ch ? blockOf(ch.codePointAt(0)!)?.key : undefined;

    return (
        <div className="mx-auto grid w-full max-w-[1600px] grid-cols-1 gap-0 tablet:grid-cols-[minmax(0,1fr)_260px] desktop:grid-cols-[230px_minmax(0,1fr)_300px]">
            <nav aria-label="检字" className="hidden border-r border-border bg-paper/60 desktop:block">
                <div className="sticky top-16 max-h-[calc(100vh-4rem)] overflow-y-auto">
                    <SearchBox onSearch={search} />
                    <p className="px-4 pb-1 pt-3 text-xs text-secondary">分区（数字是库里收的字数）</p>
                    <ul className="px-2 pb-4">
                        {BLOCKS.filter((b) => index?.blocks[b.key]).map((b) => (
                            <li key={b.key}>
                                <button
                                    type="button"
                                    onClick={() => goBlock(b.key)}
                                    className={`flex w-full justify-between rounded px-3 py-1.5 text-left text-sm ${curBlock === b.key ? 'bg-vermilion/10 text-vermilion' : 'hover:bg-black/5'}`}
                                >
                                    <span>{b.name}</span>
                                    <span className="tabular-nums text-secondary">{index!.blocks[b.key].toLocaleString()}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    <p className="px-4 pb-4 text-xs leading-relaxed text-secondary">查字框可输一个字、码位（U+6B77），或五笔、仓颉码。</p>
                </div>
            </nav>

            <div id="zi-main" className="min-h-[70vh] px-4 py-6 tablet:px-8">
                <div className="mb-5 desktop:hidden"><SearchBox onSearch={search} compact /></div>
                {codeHits && <CodeHits hits={codeHits} onGo={go} onClose={() => setCodeHits(null)} />}
                {error ? (
                    <p className="text-secondary">字典数据没读到（{error}）。稍后再试。</p>
                ) : !index || !loaded || loaded.ch !== ch ? (
                    <p className="text-secondary">读取数据…</p>
                ) : (
                    <CharView ch={ch} rec={loaded.rec} index={index} opt={opt} showRelated={showRelated} onGo={go}>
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

            <aside aria-label="本片字表" className="border-t border-border bg-paper/60 tablet:border-l tablet:border-t-0">
                <div className="tablet:sticky tablet:top-16 tablet:max-h-[calc(100vh-4rem)] tablet:overflow-y-auto">
                    <ShardGrid ch={ch} shard={loaded?.ch === ch ? loaded.shard : null} onlyRel={onlyRel} setOnlyRel={setOnlyRel} onGo={go} />
                </div>
            </aside>
        </div>
    );
}

function SearchBox({ onSearch, compact = false }: { onSearch: (q: string) => void; compact?: boolean }) {
    const [v, setV] = useState('');
    return (
        <form
            role="search"
            className={compact ? 'flex gap-2' : 'p-3'}
            onSubmit={(e) => { e.preventDefault(); onSearch(v); }}
        >
            <input
                value={v}
                onChange={(e) => setV(e.target.value)}
                placeholder="查字：一个字、U+6B77、五笔或仓颉码"
                aria-label="查字"
                className="w-full rounded-md border border-border bg-white px-3 py-2 text-base text-ink outline-none focus:border-vermilion"
            />
            {compact && <button type="submit" className="shrink-0 rounded-md bg-vermilion px-4 text-white">查</button>}
        </form>
    );
}

function CodeHits({ hits, onGo, onClose }: { hits: { q: string; wb: [string, string[]][]; cj: [string, string[]][] }; onGo: (c: string) => void; onClose: () => void }) {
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

function CharView({ ch, rec, index, opt, showRelated, onGo, children }: {
    ch: string; rec: ZiRecord | null; index: ZiIndex; opt: Options; showRelated: boolean; onGo: (c: string) => void; children: React.ReactNode;
}) {
    const cp = ch.codePointAt(0)!;
    const groups = useMemo(() => GROUPS.map((g) => ({ g, ps: rec ? partners(rec, g, opt) : [] })), [rec, opt]);
    const nRelated = new Set(groups.flatMap((x) => x.ps.map((p) => p.ch))).size;
    const rs = (rec?.rs ?? '').split(' ').map(parseRs).filter((x): x is NonNullable<typeof x> => !!x);
    const block = blockName(rec?.b ?? blockOf(cp)?.key);

    return (
        <article>
            <header className="grid grid-cols-1 items-center gap-6 border-b-2 border-ink pb-5 mobile:grid-cols-[auto_minmax(0,1fr)]">
                <div
                    aria-label="字头"
                    className="grid aspect-square w-[150px] place-items-center border border-border bg-white font-serif text-[108px] leading-none"
                    style={{ backgroundImage: 'linear-gradient(#e7e2d6,#e7e2d6),linear-gradient(#e7e2d6,#e7e2d6)', backgroundSize: '1px 100%,100% 1px', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }}
                >{ch}</div>
                <div>
                    <div className="text-sm tabular-nums text-secondary">U+{hex(ch)} · 十进制 {cp}</div>
                    <h1 className="mb-2.5 mt-1 font-serif text-4xl">{ch}</h1>
                    <div className="flex flex-wrap gap-1.5 text-[13px]">
                        {block && <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">汉字 · {block}</span>}
                        {rec?.s ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.s} 画</span> : null}
                        {rs.map((r) => (
                            <span key={`${r.num}.${r.extra}`} className="rounded-full border border-border bg-white px-2.5 py-0.5">
                                部首 <span className="font-serif">{r.radical}</span>{r.simplified ? '（简化）' : ''} · 部外 {r.extra} 画
                            </span>
                        ))}
                        {rec?.kx && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">康熙 {rec.kx}</span>}
                        {rec && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{nRelated} 个相关字</span>}
                        {rec?.f?.length ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.f.length} 个未编码形</span> : null}
                    </div>
                </div>
            </header>

            {!rec ? (
                <p className="pt-6 text-secondary">库里没有这个字的记录{blockOf(cp) ? '' : '（不在汉字各区）'}。</p>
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

                    {rec.f?.length ? <FormsSection forms={rec.f} /> : null}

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

function FormsSection({ forms }: { forms: [string, string, string][] }) {
    const [all, setAll] = useState(false);
    const shown = all ? forms : forms.slice(0, 24);
    return (
        <Section title={`未编码异体形（${forms.length}）`} desc="Unicode 未收，按 IDS 认">
            <div className="flex flex-wrap gap-2">
                {shown.map(([key, src, ref]) => (
                    <span key={`${key}${src}${ref}`} title={ref} className="flex flex-col items-center gap-1 rounded-lg border border-border bg-white px-2 py-1.5">
                        <span className="font-serif text-lg">{key.replace(/\.$/, '')}</span>
                        <SourceTag src={src} />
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

function ShardGrid({ ch, shard, onlyRel, setOnlyRel, onGo }: {
    ch: string; shard: ZiShard | null; onlyRel: boolean; setOnlyRel: (v: boolean) => void; onGo: (c: string) => void;
}) {
    const cells = useMemo(() => {
        if (!shard) return [];
        return Object.entries(shard)
            .map(([c, r]) => ({ c, cp: c.codePointAt(0)!, rel: hasRelations(r), cf: hasConfirmedVariant(r) }))
            .sort((a, b) => a.cp - b.cp);
    }, [shard]);
    if (!ch) return null;
    const hi = ch.codePointAt(0)! >> 8;
    const lo = (hi << 8).toString(16).toUpperCase().padStart(4, '0');
    const up = ((hi << 8) + 0xff).toString(16).toUpperCase().padStart(4, '0');
    return (
        <div>
            <div className="sticky top-0 z-10 border-b border-border bg-paper px-4 pb-2.5 pt-4">
                <b className="block font-medium">U+{lo}–U+{up}</b>
                <span className="text-[13px] text-secondary">{cells.length} 字 · 红点＝有确证异体，灰点＝有其他关系</span>
                <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-[13px] text-secondary">
                    <input type="checkbox" checked={onlyRel} onChange={(e) => setOnlyRel(e.target.checked)} />只看有关系的字
                </label>
            </div>
            <div className="grid grid-cols-6 gap-0.5 p-2 tablet:grid-cols-5">
                {cells.map(({ c, rel, cf }) => (
                    <button
                        key={c}
                        type="button"
                        onClick={() => onGo(c)}
                        title={`U+${hex(c)}`}
                        aria-current={c === ch ? 'true' : undefined}
                        className={`relative grid aspect-square place-items-center rounded-md font-serif text-2xl ${c === ch ? 'bg-vermilion/10 outline outline-1 outline-vermilion' : 'hover:bg-white'} ${onlyRel && !rel ? 'opacity-30' : ''}`}
                    >
                        {c}
                        {rel && <i className={`absolute right-1 top-1 h-[5px] w-[5px] rounded-full ${cf ? 'bg-vermilion' : 'bg-secondary/50'}`} />}
                    </button>
                ))}
            </div>
        </div>
    );
}
