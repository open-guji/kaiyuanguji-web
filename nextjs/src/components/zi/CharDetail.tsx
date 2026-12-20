'use client';

/**
 * 字典三欄版的右欄：一個字的字頁（版式借鉴朋友字典的详情：字首＋竖线＋属性、输入法卡片、字形出处、Unicode 提交源，
 * 内容用我们自己的库：关系分组、来源标签、地区字形、未编码形、关系网都保留）。数据见 lib/zi/data.ts，来源字形见 lib/zi/glyph.ts。
 */
import { useEffect, useMemo, useState } from 'react';
import { type ZiAlias, type ZiIndex, type ZiRecord } from '@/lib/zi/data';
import { getGlyphs, glyphSvg, glyphTransform, type Glyph } from '@/lib/zi/glyph';
import { DEFAULT_GRAPH_OPTIONS } from '@/lib/zi/graph';
import { CANGJIE_ROOTS, REGIONS, ageText, cleanIds, blockName, blockOf, hex, idsRegionLabel, parseRs, srcPrefix } from '@/lib/zi/meta';
import { GROUPS, partners, type Options } from '@/lib/zi/relations';
import { isPrivateUse } from '@/lib/zi/pua';
import { regionFontCovers, REGION_FONT_FAMILY, GLYPH_REGIONS } from '@/lib/zi/region';
import { AliasView, ZnSection } from './ZidViews';
import { FormsSection, PuaPlaceholder, RegionGlyphs, RelationGraph, Section, SourceTag, Tile } from './ZiParts';

/** 一個提交源字形的小圖塊：SVG（字形包）；包沒有或瀏覽器不能解壓時退回字體 */
export function GlyphTile({ code, glyph, ch, lang, title, state }: {
    code: string; glyph?: Glyph; ch: string; lang?: string; title: string; state: 'loading' | 'ready';
}) {
    let visual: React.ReactNode;
    if (glyph?.kind === 'path') {
        visual = (
            <svg viewBox="0 0 1000 1000" role="img" aria-label={code} className="h-14 w-14" data-testid="glyph-svg">
                <g transform={glyphTransform(glyph)}><path d={glyph.d} fill="currentColor" /></g>
            </svg>
        );
    } else if (glyph?.kind === 'raw') {
        // eslint-disable-next-line @next/next/no-img-element
        visual = <img alt={code} className="h-14 w-14" src={`data:image/svg+xml;utf8,${encodeURIComponent(glyphSvg(glyph))}`} />;
    } else if (state === 'loading') {
        visual = <span aria-hidden className="h-14 w-14 animate-pulse rounded bg-black/5" />;
    } else {
        visual = <span lang={lang} className="grid h-14 w-14 place-items-center text-[44px] leading-none" style={regionFontCovers(ch) ? { fontFamily: REGION_FONT_FAMILY } : undefined}>{ch}</span>;
    }
    return (
        <span title={title} className="flex w-[84px] flex-col items-center gap-1 rounded-lg border border-border bg-white px-1.5 pb-1.5 pt-2">
            {visual}
            <span className="max-w-full truncate font-mono text-[11px] text-secondary">{code}</span>
        </span>
    );
}

/** IDS 結構符（⿰⿱…）字體裏多半沒有，畫成小示意圖：外框＋分界線 */
const IDC_PATHS: Record<string, string> = {
    '⿰': 'M6 1V11', '⿱': 'M1 6H11', '⿲': 'M4.3 1V11M7.7 1V11', '⿳': 'M1 4.3H11M1 7.7H11',
    '⿴': 'M3.5 3.5H8.5V8.5H3.5Z', '⿵': 'M1 11V1H11V11M4 11V5H8V11', '⿶': 'M1 1V11H11V1M4 1V7H8V1',
    '⿷': 'M11 1H1V11H11M11 4H5V8H11', '⿸': 'M11 1H1V11M5 5H11V11H5Z', '⿹': 'M1 1H11V11M1 5H7V11H1Z',
    '⿺': 'M1 1V11H11M5 1H11V7H5Z', '⿻': 'M1 1H8V8H1ZM4 4H11V11H4Z',
};

export function IdsText({ s }: { s: string }) {
    return (
        <>
            {[...s].map((c, i) => IDC_PATHS[c] ? (
                <svg key={i} viewBox="0 0 12 12" width="14" height="14" role="img" aria-label={c} className="mx-px inline-block align-[-1px] text-secondary">
                    <rect x="0.5" y="0.5" width="11" height="11" rx="1" fill="none" stroke="currentColor" strokeOpacity="0.35" />
                    <path d={IDC_PATHS[c]} fill="none" stroke="currentColor" strokeWidth="1.2" />
                </svg>
            ) : <span key={i}>{c}</span>)}
        </>
    );
}

function Info({ lines }: { lines: string[] }) {
    if (!lines.length) return null;
    return (
        <span className="group/info relative inline-flex">
            <span tabIndex={0} aria-label="碼位加入資訊" className="ml-1 inline-grid h-4 w-4 cursor-help place-items-center rounded-full border border-secondary/60 text-[10px] leading-none text-secondary">i</span>
            <span role="tooltip" className="pointer-events-none absolute left-0 top-full z-20 mt-1 hidden w-max max-w-[220px] rounded-md border border-border bg-white px-2.5 py-1.5 text-xs text-ink shadow group-hover/info:block group-focus-within/info:block">
                {lines.map((l) => <span key={l} className="block">{l}</span>)}
            </span>
        </span>
    );
}

function CangjieGrid({ code }: { code: string }) {
    return (
        <span className="inline-flex gap-px">
            {[...code].map((c, i) => (
                <span key={i} className="flex w-6 flex-col items-center rounded-sm bg-black/[0.04] py-0.5 leading-tight">
                    <span className="font-mono text-[11px] text-secondary">{c}</span>
                    <span className="text-[15px]">{CANGJIE_ROOTS[c] ?? c}</span>
                </span>
            ))}
        </span>
    );
}

export default function CharDetail({ ch, rec, alias, index, opt, setOpt, showRelated, setShowRelated, showNear, setShowNear, onGo, onZid }: {
    ch: string; rec: ZiRecord | null; alias?: ZiAlias[]; index: ZiIndex; opt: Options; setOpt: (o: Options) => void;
    showRelated: boolean; setShowRelated: (v: boolean) => void; showNear: boolean; setShowNear: (v: boolean) => void;
    onGo: (c: string) => void; onZid: (n: number) => void;
}) {
    const cp = ch.codePointAt(0)!;
    const groups = useMemo(() => GROUPS.map((g) => ({ g, ps: rec ? partners(rec, g, opt) : [] })), [rec, opt]);
    const nRelated = new Set(groups.flatMap((x) => x.ps.map((p) => p.ch))).size;
    const rs = (rec?.rs ?? '').split(' ').map(parseRs).filter((x): x is NonNullable<typeof x> => !!x);
    const block = blockName(rec?.b ?? blockOf(cp)?.key);
    const foreign = isPrivateUse(cp);

    // 來源字形：只在有記錄時取（外來私用碼沒有）
    const [glyphs, setGlyphs] = useState<{ ch: string; map: Map<string, Glyph> | null }>({ ch: '', map: null });
    useEffect(() => {
        if (!rec || !index.glyph) return;
        let live = true;
        getGlyphs(index, cp)
            .then((map) => { if (live) setGlyphs({ ch, map }); })
            .catch(() => { if (live) setGlyphs({ ch, map: new Map() }); });
        return () => { live = false; };
    }, [rec, index, cp, ch]);
    const gstate: 'loading' | 'ready' = glyphs.ch === ch && glyphs.map ? 'ready' : 'loading';
    const [openUc, setOpenUc] = useState(true);

    const names = index.srcnames ?? {};
    const srcRows: [string, string, string][] = [];
    for (const c of rec?.gb ?? []) srcRows.push([c, REGIONS.find(([k]) => k === 'G')?.[1] ?? '中國大陸', names[srcPrefix(c)]?.[0] ?? '國標']);
    for (const c of rec?.pr ?? []) srcRows.push([c, '臺灣', names[srcPrefix(c)]?.[0] ?? '提案']);
    for (const c of rec?.ws ?? []) srcRows.push([c, 'IRG', `國際表意文字工作組 ${srcPrefix(c).slice(2)} 年工作集`]);
    const tiles = REGIONS.flatMap(([k, name, lang]) => (rec?.src?.[k] ?? []).map((code) => ({ code, name, lang, k })));

    const idsLine = rec?.ids?.length ? rec.ids : null;
    const hasInput = !!(rec?.wb?.length || rec?.cj?.length);

    return (
        <article className="px-4 py-4 tablet:px-6">
            <div className="grid grid-cols-1 gap-4 border-b-2 border-ink pb-5 mobile:grid-cols-[auto_minmax(0,1fr)]">
                <div className="flex gap-4">
                    <div
                        aria-label="字頭"
                        lang="zh-CN"
                        className="grid aspect-square w-[150px] shrink-0 place-items-center border border-border bg-white text-[108px] leading-none"
                        style={{ backgroundImage: 'linear-gradient(#e7e2d6,#e7e2d6),linear-gradient(#e7e2d6,#e7e2d6)', backgroundSize: '1px 100%,100% 1px', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }}
                    >{foreign ? <PuaPlaceholder cp={cp} size="large" /> : ch}</div>
                    <div aria-hidden className="hidden w-0.5 self-stretch bg-ink mobile:block" />
                    <ul aria-label="基本屬性" className="min-w-0 space-y-1.5 text-sm">
                        {rs.map((r) => (
                            <li key={`${r.num}.${r.extra}`}>
                                {r.radical}{r.simplified ? '（簡化）' : ''} 部 · 外 {r.extra} 畫{rec?.s ? `，共 ${rec.s} 畫` : ''}
                            </li>
                        ))}
                        {!rs.length && rec?.s ? <li>共 {rec.s} 畫</li> : null}
                        <li className="flex items-center font-mono tabular-nums">
                            U+{hex(ch)}
                            <Info lines={[block && `${block}區`, rec ? ageText(rec.ag, index.agey) : ''].filter(Boolean) as string[]} />
                        </li>
                        {rec?.kx && <li className="text-secondary">康熙 {rec.kx}</li>}
                        {idsLine && (
                            <li className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                {idsLine.map(([seq, reg]) => (
                                    <span key={`${seq}${reg}`} className="inline-flex items-baseline gap-1">
                                        <span title={seq} className="text-[20px] tracking-wide"><IdsText s={cleanIds(seq)} /></span>
                                        {reg && <span className="rounded bg-black/5 px-1 text-[11px] text-secondary">{idsRegionLabel(reg)}</span>}
                                    </span>
                                ))}
                            </li>
                        )}
                        <li className="flex flex-wrap gap-1.5 pt-1 text-[13px]">
                            {foreign && <span className="rounded-full bg-black/5 px-2.5 py-0.5 text-secondary">私用區碼位</span>}
                            {rec && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{nRelated} 個相關字</span>}
                            {rec?.f?.length ? <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{rec.f.length} 個未編碼形</span> : null}
                            {rec?.zn?.length ? <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">{rec.zn.length} 個未收字</span> : null}
                        </li>
                    </ul>
                </div>
                {hasInput && (
                    <aside aria-label="輸入法編碼" className="self-start rounded-lg border border-border bg-white px-3.5 py-2.5 text-sm shadow-sm">
                        {rec?.wb?.length ? (
                            <div className="mb-2">
                                <h3 className="mb-0.5 text-[12px] text-secondary">五筆輸入法編碼</h3>
                                <div className="font-mono text-base">{rec.wb.join(' , ')}</div>
                            </div>
                        ) : null}
                        {rec?.cj?.length ? (
                            <div>
                                <h3 className="mb-0.5 text-[12px] text-secondary">倉頡輸入法編碼</h3>
                                <div className="flex flex-wrap gap-x-3 gap-y-1">{rec.cj.map((c) => <CangjieGrid key={c} code={c} />)}</div>
                            </div>
                        ) : null}
                    </aside>
                )}
            </div>

            {foreign ? (
                <AliasView ch={ch} alias={alias ?? []} index={index} onGo={onGo} onZid={onZid} SourceTag={SourceTag} />
            ) : !rec ? (
                <p className="pt-6 text-secondary">庫裏沒有這個字的記錄{blockOf(cp) ? '' : '（不在漢字各區）'}。</p>
            ) : (
                <>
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

                    <RegionGlyphs ch={ch} rec={rec} simp={groups.find((x) => x.g.key === 'simp')?.ps ?? []} onGo={onGo} />

                    {rec.zn?.length ? <ZnSection zn={rec.zn} index={index} onZid={onZid} /> : null}
                    {rec.f?.length ? <FormsSection forms={rec.f} index={index} onGo={onGo} onZid={onZid} /> : null}

                    {(srcRows.length > 0 || tiles.length > 0) && (
                        <Section title="字形出處" desc="字體來源證據，本站字形所示以中國大陸標準為準">
                            {srcRows.length > 0 && (
                                <table className="mb-3 w-full text-sm">
                                    <tbody>
                                        {srcRows.map(([code, region, what]) => (
                                            <tr key={code} className="border-b border-border">
                                                <td className="w-32 py-1.5 font-mono tabular-nums">{code}</td>
                                                <td className="w-24 text-secondary">{region}</td>
                                                <td>{what}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                            {tiles.length > 0 && (
                                <div>
                                    <button
                                        type="button"
                                        aria-expanded={openUc}
                                        onClick={() => setOpenUc(!openUc)}
                                        className="mb-2 flex w-full items-center gap-3 text-[13px] text-secondary hover:text-ink"
                                    >
                                        <span className="h-px flex-1 bg-border" />
                                        <span>{openUc ? '收起' : '展開'} Unicode 提交源（{tiles.length}）</span>
                                        <span className="h-px flex-1 bg-border" />
                                    </button>
                                    {openUc && (
                                        <div className="flex flex-wrap gap-2" data-testid="uc-tiles">
                                            {tiles.map((t) => (
                                                <GlyphTile
                                                    key={t.code}
                                                    code={t.code}
                                                    glyph={glyphs.ch === ch ? glyphs.map?.get(t.code) : undefined}
                                                    ch={ch}
                                                    lang={t.lang}
                                                    title={`${t.name} · ${t.code}${GLYPH_REGIONS.some((r) => r.irg === t.k) ? '' : ''}`}
                                                    state={gstate}
                                                />
                                            ))}
                                        </div>
                                    )}
                                    <p className="mt-2 text-xs text-secondary">此僅作 Unicode 字形來源核查，不可作各地規範字形標準。{index.glyph ? '' : '（這一版數據沒有來源字形圖，退回字體顯示）'}</p>
                                </div>
                            )}
                        </Section>
                    )}

                    <section className="pt-6">
                        <div className="rounded-lg border border-border bg-paper/60">
                            <RelationGraph
                                ch={ch}
                                rec={rec}
                                index={index}
                                opt={{ ...DEFAULT_GRAPH_OPTIONS, ...opt, showRelated, showNear }}
                                setShowNear={setShowNear}
                                onGo={onGo}
                            />
                        </div>
                    </section>
                </>
            )}

            <footer className="mt-8 border-t border-border pt-3.5 text-[13px] leading-relaxed text-secondary">
                數據版本 {index.version}{index.release ? `（發佈號 ${index.release}）` : ''}，共 {index.chars.toLocaleString()} 字。
                藍色來源是異體字典（幾家認按家族算，同一路出身只算一家）；灰色是證據或旁證（部件檢索、字統網、項目組字表），不計家數；硃色是本項目的人定與刻本實證。
                關係來自 {index.sources.length} 個來源，各自許可見來源表。字形出處與部件選擇器參考並採用了團隊成員的字典網站成果。
            </footer>
        </article>
    );
}
