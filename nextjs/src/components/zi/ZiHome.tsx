'use client';

/**
 * 汉字字典首页（/zi 不带 c）：大查字框、怎么查、示例字、数据规模与分区、关系怎么读、来源表。
 * 规模、分区字数、来源表都从入口索引 index.<sha>.json 读，跟库版本走；示例字是手挑的，挑时（2026.12.3）都核过库里有对应关系。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { getShard, getUcharList, type ZiIndex, type ZiSourceRow, type ZiUcharRow } from '@/lib/zi/data';
import { UCHAR_STATUS } from '@/lib/zi/pua';
import { BLOCKS } from '@/lib/zi/meta';
import { GROUPS, sourceLabel } from '@/lib/zi/relations';

/**
 * 示例字：按「查了能看到什么」分卡，每卡几组，每组讲清楚这几个字怎么对。
 * 字对都在 2026.12.3 核过：异体／繁简／通假／人定负边／形近各在库里有对应的边；说明文字是给读者的常识注解，不来自库。
 */
const EXAMPLES: { title: string; desc: string; rows: { chars: string[]; note: string }[] }[] = [
    {
        title: '异体',
        desc: '同一个字的不同写法；两家以上字典都认的，字页上加红框',
        rows: [
            { chars: ['國', '囯', '圀', '国'], note: '國的异体库里有 30 多个，这几个多家字典都认' },
            { chars: ['峯', '峰'], note: '部件挪位：山在上或在左' },
            { chars: ['淚', '泪', '涙'], note: '换部件：戾换成目；涙是日本通行写法' },
            { chars: ['衆', '眾', '众'], note: '上部写法不同，众是古字也是简化字' },
        ],
    },
    {
        title: '一简对多繁',
        desc: '一个简化字合并了几个繁体字，各管不同的词',
        rows: [
            { chars: ['发', '發', '髮'], note: '發：出发、发展；髮：头发' },
            { chars: ['台', '臺', '檯', '颱'], note: '臺：楼台；檯：桌台；颱：台风；台本身也是古字（三台、台州）' },
            { chars: ['里', '裏', '裡'], note: '裏、裡是里外的里，两者互为异体；里本身是邻里、里程' },
            { chars: ['后', '後'], note: '後：前后；后本身是皇后，古书里两字分用' },
        ],
    },
    {
        title: '通假',
        desc: '古书借一个音同音近的字来写，本字和借字是两个词，不算异体',
        rows: [
            { chars: ['說', '悅'], note: '說借为悅：「學而時習之，不亦說乎」' },
            { chars: ['蚤', '早'], note: '蚤借为早：「蚤起」' },
            { chars: ['信', '伸'], note: '信借为伸：「屈信」即屈伸' },
            { chars: ['罷', '疲'], note: '罷借为疲：「罷弊」' },
        ],
    },
    {
        title: '人定「不是同一个字」',
        desc: '有繁简对应或被个别字表并在一起，但本项目审定不能当同一个字',
        rows: [
            { chars: ['干', '乾'], note: '乾坤的乾（qián）不简化，和干戈的干是两个字' },
            { chars: ['云', '雲'], note: '云是「子曰诗云」的云，雲是云彩' },
            { chars: ['葉', '叶'], note: '叶古读 xié（叶韵），本与葉无关' },
            { chars: ['鬱', '郁'], note: '郁是馥郁、郁郁乎文，鬱是忧鬱、鬱结' },
        ],
    },
    {
        title: '形近易混',
        desc: '刻本、OCR 里容易认错的几组，字页上列在「形近易混」',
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
    ['五笔 lgyi', 'lgyi'],
    ['仓颉 wirm', 'wirm'],
];

type SourceKind = 'dict' | 'unicode' | 'own' | 'weak';

const SOURCE_KINDS: { key: SourceKind; title: string; desc: string; cls: string }[] = [
    { key: 'dict', title: '异体字典与字表', desc: '页面上的蓝色标签；数「几家认」时同一路出身只算一家', cls: 'bg-[#e8eef6] text-[#22426b]' },
    { key: 'unicode', title: 'Unicode 码位属性', desc: '笔画、部首、IRG 各地源编号、Unihan 异体与繁简', cls: 'bg-[#e8eef6] text-[#22426b]' },
    { key: 'own', title: '本项目整理', desc: '刻本实证、人定负边、项目组字表、形近对表', cls: 'bg-vermilion/10 text-vermilion' },
    { key: 'weak', title: '旁证与构形', desc: '部件检索、字统网是灰色标签，只当证据，不计家数；另有 IDS 构形', cls: 'bg-black/5 text-secondary' },
];

function kindOf(label: string): SourceKind {
    if (label.startsWith('unihan')) return 'unicode';
    if (label.startsWith('local:') || label.startsWith('near:')) return 'own';
    if (label.startsWith('charcomp:') || label === 'zi' || label.startsWith('zi:') || label.startsWith('yibai:')) return 'weak';
    return 'dict';
}

export default function ZiHome({ index, error, onSearch, onGo, onBlock, searchBox, codeHits }: {
    index: ZiIndex | null;
    error: string;
    onSearch: (q: string) => void;
    onGo: (ch: string) => void;
    onBlock: (key: string) => void;
    searchBox: ReactNode;
    codeHits: ReactNode;
}) {
    const pua = usePuaCount(index);
    const blocks = BLOCKS.filter((b) => index?.blocks[b.key]);
    const maxBlock = Math.max(1, ...blocks.map((b) => index!.blocks[b.key]));

    return (
        <div className="mx-auto w-full max-w-[1080px] px-4 pb-16 tablet:px-8">
            {/* 查字 */}
            <section className="pb-8 pt-10 text-center tablet:pt-16">
                <h1 className="font-serif text-4xl tracking-[0.2em] tablet:text-5xl">汉字字典</h1>
                <p className="mx-auto mt-3 max-w-[560px] text-[15px] leading-relaxed text-secondary">
                    查一个汉字的异体、繁简、通假、形近字，每条关系都标明出自哪部字典。
                </p>
                <div className="mx-auto mt-7 max-w-[640px]">{searchBox}</div>
                <p className="mt-3 flex flex-wrap items-center justify-center gap-x-1 gap-y-1 text-sm text-secondary">
                    <span>可输入一个字、码位、五笔或仓颉码，如</span>
                    {QUERY_HINTS.map(([shown, q]) => (
                        <button key={q} type="button" onClick={() => onSearch(q)} className="rounded px-1.5 py-0.5 text-ink underline decoration-border underline-offset-4 hover:text-vermilion">
                            {shown}
                        </button>
                    ))}
                </p>
            </section>

            {codeHits && <div className="mx-auto max-w-[760px]">{codeHits}</div>}

            {/* 规模 */}
            <section aria-label="数据规模" className="grid grid-cols-2 border-y border-border tablet:grid-cols-4">
                <Stat n={index ? index.chars.toLocaleString() : '…'} label="收字" />
                <Stat n={pua === null ? '…' : pua.toLocaleString()} label="PUA 收字（私用区自编码）" />
                <Stat n={index ? String(index.sources.length) : '…'} label="关系来源" />
                <Stat n={index ? (index.release || index.version) : '…'} label="数据版本" small />
            </section>
            {error && <p className="mt-3 text-center text-sm text-secondary">字典数据没读到（{error}）。稍后再试。</p>}

            {/* 示例 */}
            <section className="pt-10">
                <h2 className="mb-1 text-lg font-semibold">从这些字看起</h2>
                <p className="mb-4 text-sm text-secondary">点字进字页。</p>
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
                                                    className="grid h-10 w-10 place-items-center rounded-md border border-border bg-paper/40 font-serif text-[24px] leading-none hover:border-vermilion hover:text-vermilion"
                                                >{c}</button>
                                            ))}
                                        </span>
                                        <span className="text-[13px] leading-snug text-secondary">{row.note}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                    <div className="rounded-lg border border-dashed border-border p-4 text-[13px] leading-relaxed text-secondary">
                        <h3 className="mb-1 text-[15px] font-medium text-ink">字页上有什么</h3>
                        <ul className="list-disc space-y-0.5 pl-4">
                            {GROUPS.map((g) => <li key={g.key}><span className="text-ink">{g.title}</span>：{g.desc.split('。')[0]}</li>)}
                            <li><span className="text-ink">地区字形、IRG 源编号、构形 IDS、五笔仓颉码</span></li>
                            <li><span className="text-ink">关系网</span>：本字往外两层的关系图</li>
                        </ul>
                    </div>
                </div>
            </section>

            {/* 分区 */}
            <section className="pt-10">
                <h2 className="mb-1 text-lg font-semibold">按分区浏览</h2>
                <p className="mb-4 text-sm text-secondary">Unicode 中日韩统一表意文字各区，数字是库里收的字数；点一区从它的第一个字看起。</p>
                {index ? (
                    <div className="grid grid-cols-1 gap-x-8 gap-y-1 mobile:grid-cols-2">
                        {blocks.map((b) => {
                            const n = index.blocks[b.key];
                            return (
                                <button key={b.key} type="button" onClick={() => onBlock(b.key)} className="group grid grid-cols-[72px_minmax(0,1fr)_64px] items-center gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-black/5">
                                    <span className="group-hover:text-vermilion">{b.name}</span>
                                    <span className="h-2 overflow-hidden rounded-full bg-black/5">
                                        <span className="block h-full rounded-full bg-vermilion/60" style={{ width: `${Math.max(1.5, (n / maxBlock) * 100)}%` }} />
                                    </span>
                                    <span className="text-right tabular-nums text-secondary">{n.toLocaleString()}</span>
                                </button>
                            );
                        })}
                    </div>
                ) : <p className="text-sm text-secondary">读取数据…</p>}
            </section>

            {index?.files['u:list'] && <OwnCodes index={index} onGo={onGo} />}

            {/* 来源 */}
            <section className="pt-10">
                <h2 className="mb-1 text-lg font-semibold">数据来源</h2>
                <p className="mb-4 text-sm leading-relaxed text-secondary">
                    关系不替读者选边：同一对字不同来源、不同说法都摆出来，各标出处。
                </p>
                {index ? <SourceTable rows={index.sources} /> : <p className="text-sm text-secondary">读取数据…</p>}
                {index && (
                    <p className="mt-4 text-[13px] text-secondary">
                        数据版本 {index.version}{index.release ? `（发布号 ${index.release}）` : ''}，由开源古籍的汉字关系库导出。
                    </p>
                )}
            </section>
        </div>
    );
}

/** 私用区码位范围（BMP 私用区、补充私用区 A、B） */
const PUA_RANGES: [number, number][] = [[0xe000, 0xf8ff], [0xf0000, 0xffffd], [0x100000, 0x10fffd]];
const isPua = (cp: number) => PUA_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);

/** 库里私用区的字数：入口索引没有这一项，取私用区的几个分片数（2026.12.3 是两片共约 4 KB） */
function usePuaCount(index: ZiIndex | null): number | null {
    const [n, setN] = useState<number | null>(null);
    useEffect(() => {
        if (!index) return;
        let live = true;
        const his = Object.keys(index.files)
            .filter((k) => k.startsWith('c:'))
            .map((k) => parseInt(k.slice(2), 16))
            .filter((hi) => isPua(hi << 8) || isPua((hi << 8) + 0xff));
        Promise.all(his.map((hi) => getShard(index, hi << 8)))
            .then((shards) => {
                if (!live) return;
                setN(shards.reduce((sum, sh) => sum + Object.keys(sh ?? {}).filter((c) => isPua(c.codePointAt(0)!)).length, 0));
            })
            .catch(() => { if (live) setN(null); });
        return () => { live = false; };
    }, [index]);
    return n;
}

function Stat({ n, label, small = false }: { n: string; label: string; small?: boolean }) {
    return (
        <div className="px-3 py-5 text-center">
            <div className={`font-serif tabular-nums ${small ? 'text-2xl leading-9' : 'text-3xl'}`}>{n}</div>
            <div className="mt-1 text-[13px] text-secondary">{label}</div>
        </div>
    );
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

/** 本项目私用码：Unicode 未收、本项目登记发码的字（hanzi 登记册） */
function OwnCodes({ index, onGo }: { index: ZiIndex; onGo: (ch: string) => void }) {
    const [rows, setRows] = useState<ZiUcharRow[] | null>(null);
    useEffect(() => { getUcharList(index).then(setRows).catch(() => setRows([])); }, [index]);
    return (
        <section className="pt-10">
            <h2 className="mb-1 text-lg font-semibold">本项目私用码</h2>
            <p className="mb-4 text-sm leading-relaxed text-secondary">
                Unicode 没收、刻本里确实出现的字，本项目在第 16 平面私用区给它发码：正式区 U+100000 起给审定过的字，草稿区 U+10C000 起给还不确定的字。
            </p>
            {!rows ? <p className="text-sm text-secondary">读取数据…</p> : rows.length === 0 ? <p className="text-sm text-secondary">还没有发码。</p> : (
                <div className="flex flex-wrap gap-2">
                    {rows.map(([c, zone, st, ids, near]) => (
                        <button key={c} type="button" onClick={() => onGo(c)} className="flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-left text-sm hover:border-vermilion">
                            <span className="font-mono text-secondary">U+{c.codePointAt(0)!.toString(16).toUpperCase()}</span>
                            <span className="font-serif text-lg">{ids || '？'}</span>
                            {near && <span className="text-secondary">近 <span className="font-serif text-ink">{near}</span></span>}
                            <span className={`rounded-full px-2 text-xs leading-5 ${st === 'draft' ? 'bg-[#fdf3d8] text-[#8a5a00]' : 'bg-black/5 text-secondary'}`}>
                                {UCHAR_STATUS[st]?.name ?? st}{zone === 'draft' && st !== 'draft' ? '（草稿区）' : ''}
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </section>
    );
}
