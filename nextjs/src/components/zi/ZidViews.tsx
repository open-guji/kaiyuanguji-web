'use client';

/**
 * 未收字（zid）的字页、浏览页和挂在别处的小块。数据是登记册整册 z/all（见 lib/zi/zid.ts），
 * 字体里还没有这些字的字形（登记册 glyph=none），字头用虚线框写编号，字形靠 IDS 读。
 */
import { useEffect, useMemo, useState } from 'react';
import { getZidList, type ZiIndex } from '@/lib/zi/data';
import { blockOf, hex } from '@/lib/zi/meta';
import {
    ZID_SCHEMES, ZID_STATUS, filterZids, findIds, findZid, toZid, zidPua, zname, type Zid, type ZidRow,
} from '@/lib/zi/zid';

export type ZRoute = { kind: 'zid'; zid: number } | { kind: 'list'; q: string; st: string };

/** 登记册整册；enabled 为假或这一版没有时给 null／[] */
export function useZidList(index: ZiIndex | null, enabled = true): ZidRow[] | null {
    const [rows, setRows] = useState<ZidRow[] | null>(null);
    useEffect(() => {
        if (!index || !enabled) return;
        let live = true;
        getZidList(index).then((r) => { if (live) setRows(r); }).catch(() => { if (live) setRows([]); });
        return () => { live = false; };
    }, [index, enabled]);
    return rows;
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

/** 字体里还没有字形：虚线框写编号 */
export function ZidBox({ zid, size = 'small' }: { zid: number; size?: 'small' | 'large' }) {
    const large = size === 'large';
    return (
        <span
            title={`${zname(zid)}：字体里还没有这个字形`}
            className={`grid place-items-center rounded border-2 border-dashed border-secondary/60 font-mono text-secondary ${large ? 'h-[104px] w-[104px] text-2xl' : 'h-9 min-w-9 px-1 text-[11px]'}`}
        >{zname(zid)}</span>
    );
}

export function ZidStatusBadge({ st }: { st: string }) {
    const s = ZID_STATUS[st];
    const cls = st === 'draft' ? 'bg-[#fdf3d8] text-[#8a5a00]' : s?.live ? 'border border-border bg-white' : 'bg-black/5 text-secondary';
    return <span title={s?.desc} className={`rounded-full px-2.5 py-0.5 ${cls}`}>{s?.name ?? st}</span>;
}

/** 列表、字页上的一个未收字：编号、IDS、最近字 */
export function ZidTile({ row, onZid }: { row: ZidRow; onZid: (n: number) => void }) {
    const [zid, ids, near, st] = row;
    return (
        <button
            type="button"
            onClick={() => onZid(zid)}
            title={`${zname(zid)} ${ids}${near ? ` · 最近字 ${near}` : ''} · ${ZID_STATUS[st]?.name ?? st}`}
            className={`flex min-w-[96px] max-w-[220px] flex-col items-start gap-0.5 rounded-lg border bg-white px-2.5 py-1.5 text-left hover:border-vermilion ${ZID_STATUS[st]?.live === false ? 'border-dashed border-border opacity-60' : 'border-border'}`}
        >
            <span className="font-mono text-[11px] text-secondary">{zname(zid)}{near && <> · 近 <span className="font-serif text-[13px] text-ink">{near}</span></>}</span>
            <span className="break-all font-serif text-lg leading-snug">{ids || '？'}</span>
        </button>
    );
}

const th = 'w-28 py-1.5 pr-2 text-left align-top font-normal text-secondary';

/** 一个 zid 的字页 */
export function ZidPage({ zid, rows, index, onGo, onZid, onList }: {
    zid: number; rows: ZidRow[] | null; index: ZiIndex;
    onGo: (c: string) => void; onZid: (n: number) => void; onList: (q: string) => void;
}) {
    const row = rows ? findZid(rows, zid) : undefined;
    const z: Zid | null = row ? toZid(row) : null;
    const siblings = useMemo(
        () => (rows && z?.near ? rows.filter((r) => r[2] === z.near && r[0] !== z.zid) : []),
        [rows, z?.near, z?.zid],
    );
    const sameIds = useMemo(() => (rows && z?.ids ? findIds(rows, z.ids).filter((r) => r[0] !== z.zid) : []), [rows, z?.ids, z?.zid]);

    if (!rows) return <p className="text-secondary">读取未收字登记册…</p>;
    if (!z) {
        return (
            <div>
                <h1 className="font-serif text-3xl">{zname(zid)}</h1>
                <p className="pt-4 text-secondary">
                    登记册里没有这个编号{rows.length ? `（现有 Z1–Z${rows[rows.length - 1][0]}）` : '（这一版数据还没有未收字登记册）'}。
                </p>
                <button type="button" onClick={() => onList('')} className="mt-3 text-sm text-vermilion underline underline-offset-4">浏览全部未收字</button>
            </div>
        );
    }
    const s = ZID_STATUS[z.status];
    const pua = zidPua(z);
    const parts = [...new Set([...z.ids].filter((c) => blockOf(c.codePointAt(0)!)))];
    const toZ = z.to.match(/^Z(\d+)$/);
    const toU = /^U\+[0-9A-F]{4,6}$/.test(z.to) ? String.fromCodePoint(parseInt(z.to.slice(2), 16)) : '';
    const prev = rows[rows.indexOf(row!) - 1];
    const next = rows[rows.indexOf(row!) + 1];

    return (
        <article>
            <header className="grid grid-cols-1 items-center gap-6 border-b-2 border-ink pb-5 mobile:grid-cols-[auto_minmax(0,1fr)]">
                <div
                    aria-label="字头"
                    className="grid aspect-square w-[150px] place-items-center border border-border bg-white"
                    style={{ backgroundImage: 'linear-gradient(#e7e2d6,#e7e2d6),linear-gradient(#e7e2d6,#e7e2d6)', backgroundSize: '1px 100%,100% 1px', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }}
                ><ZidBox zid={z.zid} size="large" /></div>
                <div>
                    <div className="text-sm tabular-nums text-secondary">未收字编号 {zname(z.zid)}{pua ? ` · 字体码位 U+${pua.toString(16).toUpperCase()}` : ''}</div>
                    <h1 className="mb-2.5 mt-1 break-all font-serif text-4xl">{z.ids || '？'}</h1>
                    <div className="flex flex-wrap gap-1.5 text-[13px]">
                        <span className="rounded-full bg-vermilion/10 px-2.5 py-0.5 text-vermilion">Unicode 未收字</span>
                        <ZidStatusBadge st={z.status} />
                        {z.near && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">最近字 <span className="font-serif">{z.near}</span></span>}
                        {z.xref.length > 0 && <span className="rounded-full border border-border bg-white px-2.5 py-0.5">{z.xref.length} 个外界编号</span>}
                    </div>
                </div>
            </header>

            {s && !s.live && (
                <div className="mt-5 rounded-lg border border-vermilion/40 bg-vermilion/5 px-4 py-3 text-sm">
                    此号{s.name}：{s.desc}。
                    {toU && <> 改用 <button type="button" onClick={() => onGo(toU)} className="font-medium text-vermilion underline underline-offset-4"><span className="font-serif">{toU}</span> {z.to}</button>。</>}
                    {toZ && <> 改用 <button type="button" onClick={() => onZid(parseInt(toZ[1], 10))} className="font-medium text-vermilion underline underline-offset-4">{z.to}</button>。</>}
                </div>
            )}
            {z.status === 'draft' && (
                <p className="mt-5 text-sm text-secondary">草稿：{ZID_STATUS.draft.desc}。字体里还没有它的字形，先按 IDS 读。</p>
            )}

            <div className="grid grid-cols-1 gap-x-8 tablet:grid-cols-2">
                <Section title="构形 IDS" desc="登记册里的规范化 IDS">
                    <div className="break-all font-serif text-[26px] tracking-wide">{z.ids || '？'}</div>
                    {parts.length > 0 && (
                        <div className="mt-2 space-y-1 text-sm text-secondary">
                            <div className="flex flex-wrap items-center gap-1">
                                部件：{parts.map((c) => <button key={c} type="button" onClick={() => onGo(c)} title={`查「${c}」`} className="font-serif text-lg text-ink hover:text-vermilion">{c}</button>)}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2">
                                含这个部件的未收字：
                                {parts.map((c) => <button key={c} type="button" onClick={() => onList(c)} className="text-vermilion underline-offset-4 hover:underline"><span className="font-serif">{c}</span></button>)}
                            </div>
                        </div>
                    )}
                </Section>
                <Section title="最近字" desc="它是哪个字的异体就写哪个字；输出文本时可以拿它代替">
                    {z.near ? (
                        <button type="button" onClick={() => onGo(z.near)} className="rounded-lg border border-border bg-white px-3 py-1 font-serif text-[34px] hover:border-ink">{z.near}</button>
                    ) : <p className="text-sm text-secondary">登记册里还没写</p>}
                </Section>
            </div>

            <Section title="外界编号" desc="大型、稳定的字符集里这个字的编号">
                {z.xref.length ? (
                    <table className="w-full max-w-[640px] text-sm">
                        <tbody>
                            {z.xref.map(({ scheme, code }) => (
                                <tr key={`${scheme}${code}`} className="border-b border-border">
                                    <th className={th} title={ZID_SCHEMES[scheme]?.desc}>{ZID_SCHEMES[scheme]?.name ?? scheme}</th>
                                    <td className="py-1.5 font-mono">{code}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : <p className="text-sm text-secondary">无</p>}
            </Section>

            {(siblings.length > 0 || sameIds.length > 0) && (
                <Section title={`同一最近字的未收字（${siblings.length}）`} desc={sameIds.length ? `另有 ${sameIds.length} 个 IDS 完全相同` : undefined}>
                    <div className="flex flex-wrap gap-2">{[...sameIds, ...siblings.filter((r) => !sameIds.includes(r))].slice(0, 60).map((r) => <ZidTile key={r[0]} row={r} onZid={onZid} />)}</div>
                </Section>
            )}

            <Section title="登记">
                <table className="w-full max-w-[640px] text-sm">
                    <tbody>
                        <tr className="border-b border-border"><th className={th}>编号</th><td className="py-1.5 font-mono">{zname(z.zid)}</td></tr>
                        <tr className="border-b border-border"><th className={th}>状态</th><td className="py-1.5">{s?.name ?? z.status}{s ? `：${s.desc}` : ''}</td></tr>
                        <tr className="border-b border-border">
                            <th className={th}>字体码位</th>
                            <td className="py-1.5">{pua ? <><span className="font-mono">U+{pua.toString(16).toUpperCase()}</span>（open-hanzi-basic）</> : '—（只有草稿、已审定的字进字体）'}</td>
                        </tr>
                        <tr className="border-b border-border"><th className={th}>字形</th><td className="py-1.5">{z.glyph === 'src' ? '来自来源字体' : z.glyph === 'auto' ? '由 IDS 自动合成' : z.glyph === 'hand' ? '人修过' : '字体里还没有'}</td></tr>
                        <tr className="border-b border-border"><th className={th}>登记</th><td className="py-1.5">{[z.by, z.at].filter(Boolean).join(' · ') || '—'}</td></tr>
                        {z.note && <tr className="border-b border-border"><th className={th}>说明</th><td className="py-1.5">{z.note}</td></tr>}
                    </tbody>
                </table>
            </Section>

            <nav className="mt-6 flex flex-wrap items-center gap-3 text-sm">
                {prev && <button type="button" onClick={() => onZid(prev[0])} className="rounded border border-border bg-white px-3 py-1 hover:border-ink">← {zname(prev[0])}</button>}
                <button type="button" onClick={() => onList('')} className="text-vermilion underline-offset-4 hover:underline">全部未收字</button>
                {next && <button type="button" onClick={() => onZid(next[0])} className="rounded border border-border bg-white px-3 py-1 hover:border-ink">{zname(next[0])} →</button>}
            </nav>

            <footer className="mt-8 border-t border-border pt-3.5 text-[13px] leading-relaxed text-secondary">
                未收字编号 zid（open-hanzi-id）从 1 起、只增不回收、永不改派；状态变了编号不变。私用区码位只是字体的输出编码。
                数据版本 {index.version}{index.release ? `（发布号 ${index.release}）` : ''}。
            </footer>
        </article>
    );
}

const PAGE = 240;

/** 浏览、筛选全部未收字 */
export function ZidList({ q, st, rows, onZid, onFilter }: {
    q: string; st: string; rows: ZidRow[] | null;
    onZid: (n: number) => void; onFilter: (q: string, st: string) => void;
}) {
    const [v, setV] = useState(q);
    const [n, setN] = useState(PAGE);
    useEffect(() => { setV(q); setN(PAGE); }, [q, st]);
    const hits = useMemo(() => (rows ? filterZids(rows, q, st) : []), [rows, q, st]);
    const counts = useMemo(() => {
        const c: Record<string, number> = {};
        for (const r of rows ?? []) c[r[3]] = (c[r[3]] ?? 0) + 1;
        return c;
    }, [rows]);

    return (
        <div>
            <h1 className="font-serif text-3xl">未收字</h1>
            <p className="mt-2 max-w-[760px] text-sm leading-relaxed text-secondary">
                Unicode 还没收、本项目登记编号（zid）的字。字体里还没有字形，按 IDS 显示。
                筛选框可输入部件（如「木」或「木鳥」，IDS 里都含的才列）、最近字、Z 号、IRG 工作集流水号（WS2024-…）、国标区位（G2-…）或字表 id（han-…）。
            </p>
            <form role="search" className="mt-4 flex max-w-[640px] gap-2" onSubmit={(e) => { e.preventDefault(); onFilter(v.trim(), st); }}>
                <input
                    value={v}
                    onChange={(e) => setV(e.target.value)}
                    placeholder="部件、最近字、Z 号、外界编号"
                    aria-label="筛选未收字"
                    className="w-full rounded-md border border-border bg-white px-3 py-2 text-base text-ink outline-none focus:border-vermilion"
                />
                <button type="submit" className="shrink-0 rounded-md bg-vermilion px-4 text-white hover:bg-vermilion/90">筛选</button>
            </form>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[13px]">
                {[['', '全部', rows?.length ?? 0] as const, ...Object.keys(ZID_STATUS).filter((k) => counts[k]).map((k) => [k, ZID_STATUS[k].name, counts[k]] as const)].map(([key, name, c]) => (
                    <button
                        key={key || 'all'}
                        type="button"
                        onClick={() => onFilter(q, key)}
                        className={`rounded-full px-2.5 py-0.5 ${st === key ? 'bg-ink text-white' : 'border border-border bg-white hover:border-ink'}`}
                    >{name} {c.toLocaleString()}</button>
                ))}
                {q && <button type="button" onClick={() => onFilter('', st)} className="px-2 text-secondary hover:text-ink">清除「{q}」</button>}
            </div>
            {!rows ? <p className="mt-6 text-secondary">读取未收字登记册…</p> : (
                <>
                    <p className="mt-4 text-sm text-secondary">{q ? `「${q}」：` : ''}{hits.length.toLocaleString()} 个</p>
                    <div className="mt-2 flex flex-wrap gap-2">{hits.slice(0, n).map((r) => <ZidTile key={r[0]} row={r} onZid={onZid} />)}</div>
                    {hits.length > n && (
                        <button type="button" onClick={() => setN(n + PAGE * 2)} className="mt-4 rounded border border-border bg-white px-4 py-1.5 text-sm hover:border-ink">
                            再显示 {Math.min(PAGE * 2, hits.length - n)} 个（还有 {(hits.length - n).toLocaleString()} 个）
                        </button>
                    )}
                </>
            )}
        </div>
    );
}

/** 字页上：最近字是本字的未收字 */
export function ZnSection({ zn, index, onZid }: { zn: number[]; index: ZiIndex; onZid: (n: number) => void }) {
    const rows = useZidList(index);
    const list = rows ? zn.map((n) => findZid(rows, n)).filter((r): r is ZidRow => !!r) : null;
    return (
        <Section title={`未收字（${zn.length}）`} desc="Unicode 未收、本项目编号的字，最近字是本字">
            {!list ? <p className="text-sm text-secondary">读取…</p> : (
                <div className="flex flex-wrap gap-2">{list.map((r) => <ZidTile key={r[0]} row={r} onZid={onZid} />)}</div>
            )}
        </Section>
    );
}

/** IDS 相同的未收字：小链接（未编码异体形、外来私用码页用） */
export function ZidLinks({ ids, rows, onZid }: { ids: string; rows: ZidRow[] | null; onZid: (n: number) => void }) {
    if (!rows || !ids) return null;
    const hits = findIds(rows, ids.replace(/\.$/, ''));
    return (
        <>
            {hits.map((r) => (
                <button key={r[0]} type="button" onClick={() => onZid(r[0])} title="同 IDS 的未收字" className="font-mono text-[11px] text-vermilion hover:underline">{zname(r[0])}</button>
            ))}
        </>
    );
}

/** 外来私用码：不当字头，指回它对应的形、正字和同 IDS 的未收字 */
export function AliasView({ ch, alias, index, onGo, onZid, SourceTag }: {
    ch: string; alias: [string, string, string][]; index: ZiIndex;
    onGo: (c: string) => void; onZid: (n: number) => void; SourceTag: (p: { src: string }) => React.ReactNode;
}) {
    const rows = useZidList(index, alias.some((a) => a[1]));
    return (
        <Section title="外来私用码" desc="别的来源自用的私用区码，不是本项目的编号；这里只记它对应哪个形、归哪个正字">
            {alias.length ? (
                <ul className="space-y-2">
                    {alias.map(([src, ids, regular]) => {
                        const z = rows && ids ? findIds(rows, ids.replace(/\.$/, '')) : [];
                        return (
                            <li key={`${src}${ids}${regular}`} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-white px-3 py-2 text-sm">
                                <SourceTag src={src} />
                                {ids ? <span className="font-serif text-xl">{ids}</span> : <span className="text-secondary">库里没有它的字形信息</span>}
                                {regular && (
                                    <span>归 <button type="button" onClick={() => onGo(regular)} className="font-serif text-2xl hover:text-vermilion">{regular}</button></span>
                                )}
                                {z.map((r) => (
                                    <button key={r[0]} type="button" onClick={() => onZid(r[0])} className="rounded bg-vermilion/10 px-2 py-0.5 text-vermilion hover:bg-vermilion/20">
                                        本项目编号 {zname(r[0])}
                                    </button>
                                ))}
                            </li>
                        );
                    })}
                </ul>
            ) : <p className="text-sm text-secondary">库里没有 U+{hex(ch)} 的来源记录。</p>}
        </Section>
    );
}
