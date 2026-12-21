'use client';

/**
 * 漢字字典首頁（/zi 不帶 c）：大查字框、怎麼查、示例字、數據規模、關係怎麼讀、來源表。
 * 規模、來源表都從入口索引 index.<sha>.json 讀，跟庫版本走；示例字是手挑的，挑時（2026.12.3）都核過庫裏有對應關係。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { type ZiIndex, type ZiSourceRow } from '@/lib/zi/data';
import { GROUPS, sourceLabel } from '@/lib/zi/relations';
import { ZID_STATUS } from '@/lib/zi/zid';
import { ZidTile, useBasicFont, useZidList } from './ZidViews';

/**
 * 示例字：按「查了能看到什麼」分卡，每卡幾組，每組講清楚這幾個字怎麼對。
 * 字對都在 2026.12.3 核過：異體／繁簡／通假／人定負邊／形近各在庫裏有對應的邊；說明文字是給讀者的常識註解，不來自庫。
 */
const EXAMPLES: { title: string; desc: string; rows: { chars: string[]; note: string }[] }[] = [
    {
        title: '異體',
        desc: '同一個字的不同寫法；兩家以上字典都認的，字頁上加紅框',
        rows: [
            { chars: ['國', '囯', '圀', '国'], note: '國的异体库里有 30 多个，这几个多家字典都认' },
            { chars: ['峯', '峰'], note: '部件挪位：山在上或在左' },
            { chars: ['淚', '泪', '涙'], note: '换部件：戾换成目；涙是日本通行写法' },
            { chars: ['衆', '眾', '众'], note: '上部写法不同，众是古字也是简化字' },
        ],
    },
    {
        title: '一簡對多繁',
        desc: '一個簡化字合併了幾個繁體字，各管不同的詞',
        rows: [
            { chars: ['发', '發', '髮'], note: '發：出发、发展；髮：头发' },
            { chars: ['台', '臺', '檯', '颱'], note: '臺：楼台；檯：桌台；颱：台风；台本身也是古字（三台、台州）' },
            { chars: ['里', '裏', '裡'], note: '裏、裡是里外的里，两者互为异体；里本身是邻里、里程' },
            { chars: ['后', '後'], note: '後：前后；后本身是皇后，古书里两字分用' },
        ],
    },
    {
        title: '通假',
        desc: '古書借一個音同音近的字來寫，本字和借字是兩個詞，不算異體',
        rows: [
            { chars: ['說', '悅'], note: '說借为悅：「學而時習之，不亦說乎」' },
            { chars: ['蚤', '早'], note: '蚤借为早：「蚤起」' },
            { chars: ['信', '伸'], note: '信借为伸：「屈信」即屈伸' },
            { chars: ['罷', '疲'], note: '罷借为疲：「罷弊」' },
        ],
    },
    {
        title: '人定「不是同一個字」',
        desc: '有繁簡對應或被個別字表並在一起，但本項目審定不能當同一個字',
        rows: [
            { chars: ['干', '乾'], note: '乾坤的乾（qián）不简化，和干戈的干是两个字' },
            { chars: ['云', '雲'], note: '云是「子曰诗云」的云，雲是云彩' },
            { chars: ['葉', '叶'], note: '叶古读 xié（叶韵），本与葉无关' },
            { chars: ['鬱', '郁'], note: '郁是馥郁、郁郁乎文，鬱是忧鬱、鬱结' },
        ],
    },
    {
        title: '形近易混',
        desc: '刻本、OCR 裏容易認錯的幾組，字頁上列在「形近易混」',
        rows: [
            { chars: ['己', '已', '巳'], note: '己不封口，已半封，巳全封' },
            { chars: ['戊', '戌', '戍', '戎'], note: '戊中空，戌一横，戍一点，戎一十字' },
            { chars: ['未', '末'], note: '未上横短下横长，末上横长' },
            { chars: ['日', '曰'], note: '日瘦长，曰扁宽' },
            { chars: ['大', '太', '犬'], note: '差一点，看点的有无和位置' },
        ],
    },
];

/** 查字框下的输入示例：[显示, 填进去的] */
const QUERY_HINTS: [string, string][] = [
    ['國', '國'],
    ['U+570B', 'U+570B'],
    ['五筆 lgyi', 'lgyi'],
    ['倉頡 wirm', 'wirm'],
    ['IDS ⿰木鳥', '⿰木鳥'],
    ['未收字 Z1', 'Z1'],
];

type SourceKind = 'dict' | 'unicode' | 'own' | 'weak';

const SOURCE_KINDS: { key: SourceKind; title: string; desc: string; cls: string }[] = [
    { key: 'dict', title: '異體字典與字表', desc: '頁面上的藍色標籤；數「幾家認」時同一路出身只算一家', cls: 'bg-[#e8eef6] text-[#22426b]' },
    { key: 'unicode', title: 'Unicode 碼位屬性', desc: '筆畫、部首、IRG 各地源編號、Unihan 異體與繁簡', cls: 'bg-[#e8eef6] text-[#22426b]' },
    { key: 'own', title: '本項目整理', desc: '刻本實證、人定負邊、項目組字表、形近對錶', cls: 'bg-vermilion/10 text-vermilion' },
    { key: 'weak', title: '旁證與構形', desc: '部件檢索、字統網是灰色標籤，只當證據，不計家數；另有 IDS 構形', cls: 'bg-black/5 text-secondary' },
];

function kindOf(label: string): SourceKind {
    if (label.startsWith('unihan')) return 'unicode';
    if (label.startsWith('local:') || label.startsWith('near:')) return 'own';
    if (label.startsWith('charcomp:') || label === 'zi' || label.startsWith('zi:') || label.startsWith('yibai:')) return 'weak';
    return 'dict';
}

export default function ZiHome({ index, error, onSearch, onGo, onZid, onZList, onBrowse, searchBox, codeHits }: {
    index: ZiIndex | null;
    error: string;
    onSearch: (q: string) => void;
    onGo: (ch: string) => void;
    onZid: (n: number) => void;
    onZList: (q: string) => void;
    /** 進三欄的字表瀏覽（來源、Unicode 區、部件檢索） */
    onBrowse: () => void;
    searchBox: ReactNode;
    codeHits: ReactNode;
}) {
    const nZid = index?.zid ? Object.values(index.zid).reduce((a, b) => a + b, 0) : null;

    return (
        <div className="mx-auto w-full max-w-[1080px] px-4 pb-16 tablet:px-8">
            {/* 查字 */}
            <section className="pb-8 pt-10 text-center tablet:pt-16">
                <h1 className="text-4xl tracking-[0.2em] tablet:text-5xl">漢字字典</h1>
                <p className="mx-auto mt-3 max-w-[560px] text-[15px] leading-relaxed text-secondary">
                    查一個漢字的異體、繁簡、通假、形近字，每條關係都標明出自哪部字典。
                </p>
                <div className="mx-auto mt-7 max-w-[640px]">{searchBox}</div>
                <p className="mt-3 flex flex-wrap items-center justify-center gap-x-1 gap-y-1 text-sm text-secondary">
                    <span>可輸入一個字、碼位、五筆或倉頡碼、IDS、未收字編號，如</span>
                    {QUERY_HINTS.map(([shown, q]) => (
                        <button key={q} type="button" onClick={() => onSearch(q)} className="rounded px-1.5 py-0.5 text-ink underline decoration-border underline-offset-4 hover:text-vermilion">
                            {shown}
                        </button>
                    ))}
                </p>
                <p className="mt-2 text-sm">
                    <button type="button" onClick={onBrowse} className="text-vermilion underline-offset-4 hover:underline">按來源、Unicode 區、部件瀏覽字表 →</button>
                </p>
            </section>

            {codeHits && <div className="mx-auto max-w-[760px]">{codeHits}</div>}

            {/* 規模 */}
            <section aria-label="數據規模" className="grid grid-cols-2 border-y border-border tablet:grid-cols-4">
                <Stat n={index ? index.chars.toLocaleString() : '…'} label="收字" />
                <Stat n={!index ? '…' : (nZid ?? 0).toLocaleString()} label="未收字（本項目編號）" onClick={() => onZList('')} />
                <Stat n={index ? String(index.sources.length) : '…'} label="關係來源" />
                <Stat n={index ? (index.release || index.version) : '…'} label="數據版本" small />
            </section>
            {error && <p className="mt-3 text-center text-sm text-secondary">字典數據沒讀到（{error}）。稍後再試。</p>}

            {/* 示例 */}
            <section className="pt-10">
                <h2 className="mb-1 text-lg font-semibold">從這些字看起</h2>
                <p className="mb-4 text-sm text-secondary">點字進字頁。</p>
                <div className="grid grid-cols-1 gap-3 tablet:grid-cols-2">
                    {EXAMPLES.map((ex) => (
                        <div key={ex.title} className="rounded-lg border border-border bg-white p-4">
                            <h3 className="font-medium">{ex.title}</h3>
                            <p className="mb-2 mt-0.5 text-[13px] leading-relaxed text-secondary">{ex.desc}</p>
                            <ul className="divide-y divide-border">
                                {ex.rows.map((row) => (
                                    <li key={row.chars.join('')} className="flex items-center gap-3 py-2">
                                        <span className="flex shrink-0 gap-1">
                                            {row.chars.map((c) => (
                                                <button
                                                    key={c}
                                                    type="button"
                                                    onClick={() => onGo(c)}
                                                    title={`查「${c}」`}
                                                    className="grid h-10 w-10 place-items-center rounded-md border border-border bg-paper/40 text-[24px] leading-none hover:border-vermilion hover:text-vermilion"
                                                >{c}</button>
                                            ))}
                                        </span>
                                        <span className="text-[13px] leading-snug text-secondary" data-no-convert>{row.note}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                    <div className="rounded-lg border border-dashed border-border p-4 text-[13px] leading-relaxed text-secondary">
                        <h3 className="mb-1 text-[15px] font-medium text-ink">字頁上有什麼</h3>
                        <ul className="list-disc space-y-0.5 pl-4">
                            {GROUPS.map((g) => <li key={g.key}><span className="text-ink">{g.title}</span>：{g.desc.split('。')[0]}</li>)}
                            <li><span className="text-ink">地區字形、IRG 源編號、構形 IDS、五筆倉頡碼</span></li>
                            <li><span className="text-ink">關係網</span>：本字往外兩層的關係圖</li>
                        </ul>
                    </div>
                </div>
            </section>

            {index?.files['z:all'] && <ZidIntro index={index} onZid={onZid} onZList={onZList} />}

            {/* 來源 */}
            <section className="pt-10">
                <h2 className="mb-1 text-lg font-semibold">數據來源</h2>
                <p className="mb-4 text-sm leading-relaxed text-secondary">
                    關係不替讀者選邊：同一對字不同來源、不同說法都擺出來，各標出處。
                </p>
                {index ? <SourceTable rows={index.sources} /> : <p className="text-sm text-secondary">讀取數據…</p>}
                {index && (
                    <p className="mt-4 text-[13px] text-secondary">
                        數據版本 {index.version}{index.release ? `（發佈號 ${index.release}）` : ''}，由開源古籍的漢字關係庫導出。
                    </p>
                )}
            </section>
        </div>
    );
}

function Stat({ n, label, small = false, onClick }: { n: string; label: string; small?: boolean; onClick?: () => void }) {
    const body = (
        <>
            <div className={`tabular-nums ${small ? 'text-2xl leading-9' : 'text-3xl'}`}>{n}</div>
            <div className="mt-1 text-[13px] text-secondary">{label}</div>
        </>
    );
    return onClick
        ? <button type="button" onClick={onClick} className="px-3 py-5 text-center hover:text-vermilion">{body}</button>
        : <div className="px-3 py-5 text-center">{body}</div>;
}

function SourceTable({ rows }: { rows: ZiSourceRow[] }) {
    return (
        <div className="grid grid-cols-1 gap-6 tablet:grid-cols-2">
            {SOURCE_KINDS.map((k) => {
                const list = rows.filter(([label]) => kindOf(label) === k.key);
                if (!list.length) return null;
                return (
                    <div key={k.key}>
                        <h3 className="flex items-baseline gap-2 font-medium">
                            {k.title}<small className="text-xs font-normal text-secondary">{k.desc}</small>
                        </h3>
                        <ul className="mt-2 divide-y divide-border border-y border-border text-sm">
                            {list.map(([label, name, url]) => (
                                <li key={label} className="flex items-baseline gap-2 py-1.5">
                                    <span className={`shrink-0 whitespace-nowrap rounded px-1.5 text-xs leading-5 ${k.cls}`}>{sourceLabel(label)}</span>
                                    <span className="min-w-0 flex-1">
                                        {/^https?:/.test(url)
                                            ? <a href={url} target="_blank" rel="noreferrer" className="hover:text-vermilion hover:underline">{name}</a>
                                            : name}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                );
            })}
        </div>
    );
}

/** 元素進入（或接近）視口後變 true，之後保持 true */
function useNearViewport<T extends Element>(margin = 300): [React.RefObject<T | null>, boolean] {
    const ref = useRef<T | null>(null);
    const [near, setNear] = useState(false);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
        const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: `${margin}px` });
        io.observe(el);
        return () => io.disconnect();
    }, [margin]);
    return [ref, near];
}

/** 首頁的未收字一節：說明、各狀態字數、幾個例子、進瀏覽頁 */
function ZidIntro({ index, onZid, onZList }: { index: ZiIndex; onZid: (n: number) => void; onZList: (q: string) => void }) {
    // 這一節在首頁下半，登記冊整冊（z/all 解壓 2.4MB）和 basic 字體（165KB）等它滾進視口（提前 300px）再取；
    // 不然每個打開 /zi 的人都白下 ~600KB（page-weight 測試 12-15）。無 IntersectionObserver 的環境直接取。
    const [secRef, near] = useNearViewport<HTMLElement>();
    const rows = useZidList(index, near);
    const font = useBasicFont(near ? index : null);
    // 例子：Z1 和最近字有着落的前幾個
    const sample = useMemo(() => (rows?.length ? [rows[0], ...rows.filter((r) => r[2] && r[0] !== rows[0][0]).slice(0, 7)] : []), [rows]);
    return (
        <section ref={secRef} className="pt-10">
            <h2 className="mb-1 flex items-baseline gap-3 text-lg font-semibold">
                未收字
                <button type="button" onClick={() => onZList('')} className="text-sm font-normal text-vermilion underline-offset-4 hover:underline">瀏覽全部 →</button>
            </h2>
            <p className="mb-3 text-sm leading-relaxed text-secondary">
                Unicode 還沒收的字，本項目給它編號 zid（Z1、Z2…，從 1 起、只增不回收），記它的 IDS、最近字和 IRG 工作集、國標等外界編號。
                現在大多來自項目組字表，狀態是草稿；有字形的顯示字形，其餘按 IDS 顯示。可以按部件篩，如
                {['木', '鳥', '金', '口'].map((c) => (
                    <button key={c} type="button" onClick={() => onZList(c)} className="mx-0.5 text-ink underline decoration-border underline-offset-4 hover:text-vermilion">{c}</button>
                ))}。
            </p>
            {index.zid && (
                <p className="mb-3 flex flex-wrap gap-1.5 text-[13px]">
                    {Object.entries(index.zid).map(([st, n]) => (
                        <span key={st} className="rounded-full border border-border bg-white px-2.5 py-0.5">{ZID_STATUS[st]?.name ?? st} {n.toLocaleString()}</span>
                    ))}
                </p>
            )}
            {!rows ? <p className="text-sm text-secondary">讀取數據…</p> : (
                <div className="flex flex-wrap gap-2">{sample.map((r) => <ZidTile key={r[0]} row={r} onZid={onZid} font={font} />)}</div>
            )}
        </section>
    );
}
