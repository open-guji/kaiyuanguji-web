'use client';

/**
 * 字典頁共用的小塊：來源標籤、關係方塊、各節標題、未編碼形、地區字形、關係網、佔位框。
 * 原在 ZiDictionary.tsx，12-20 改三欄版時搬出來，內容沒變。
 */
import { useEffect, useMemo, useState } from 'react';
import { getShard, type ZiIndex, type ZiRecord } from '@/lib/zi/data';
import { buildGraph, expandable, layoutGraph, type GraphEdge, type GraphOptions } from '@/lib/zi/graph';
import { hex } from '@/lib/zi/meta';
import { isOwnSource, isWeakSource, roleText, sourceLabel, type Group, type Partner } from '@/lib/zi/relations';
import { GLYPH_REGIONS, REGION_FONT_FAMILY, regionFontCovers } from '@/lib/zi/region';
import { foreignSourceName } from '@/lib/zi/pua';
import { ZidLinks, useZidList } from './ZidViews';

export function SourceTag({ src }: { src: string }) {
    const cls = isOwnSource(src)
        ? 'bg-vermilion/10 text-vermilion'
        : isWeakSource(src) ? 'bg-black/5 text-secondary' : 'bg-[#e8eef6] text-[#22426b]';
    return <span title={src} className={`whitespace-nowrap rounded px-1.5 text-xs leading-5 ${cls}`}>{sourceLabel(src)}</span>;
}

export function Tile({ p, group, onGo }: { p: Partner; group: Group; onGo: (c: string) => void }) {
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

export function Section({ title, desc, children }: { title: React.ReactNode; desc?: string; children: React.ReactNode }) {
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

export function FormsSection({ forms, index, onGo, onZid }: {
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
export function RegionGlyphs({ ch, rec, simp, onGo }: { ch: string; rec: ZiRecord; simp: Partner[]; onGo: (c: string) => void }) {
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

/** 關係線的樣式：顏色、線型、圖例名 */
export const EDGE_STYLE: Record<GraphEdge['kind'], { color: string; dash?: string; label: string }> = {
    var: { color: '#8B0000', label: '異體' },
    simp: { color: '#22426b', label: '繁簡' },
    borrow: { color: '#b7791f', dash: '5 3', label: '通假' },
    dist: { color: '#999999', dash: '2 3', label: '人定不是' },
    rel: { color: '#b9b2a0', label: '部件對應' },
    near: { color: '#b9b2a0', dash: '1 3', label: '形近' },
};

export function RelationGraph({ ch, rec, index, opt, setShowNear, onGo }: {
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
export function PuaPlaceholder({ cp, size = 'small' }: { cp: number; size?: 'small' | 'large' }) {
    const large = size === 'large';
    return (
        <span
            title={`U+${cp.toString(16).toUpperCase()}：字體裏沒有這個字形`}
            className={`grid place-items-center rounded border-2 border-dashed border-secondary/60 font-mono text-secondary ${large ? 'h-[104px] w-[104px] text-2xl' : 'h-9 w-9 text-[11px]'}`}
        >{cp.toString(16).toUpperCase().slice(-4)}</span>
    );
}

