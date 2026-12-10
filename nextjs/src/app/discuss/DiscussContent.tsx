'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { createTextApi } from 'book-index-ui';
import { chapterTitles, versionKeys, volTitle, pickFields, submitReview, candSourceWord, type Pick } from '@/lib/proofing';
import { getAid } from '@/lib/aid';
import { EMPTY_THREAD, NAME_MAX, REPLY_MAX, groupFixes, loadFixes, parsePublicFixes, parsePublicThreads, submitThread, type FixGroup, type FixThread, type Stance } from '@/lib/fixes';
import { useMember } from '@/lib/use-member';
import FeedbackPageContent from '@/app/feedback/FeedbackPageContent';
import { useFeedback } from '@/components/feedback/FeedbackProvider';
import { FEEDBACK_API } from '@/lib/feedback';
import CellCrop from '@/components/proof/CellCrop';
import { useDiscussImages, type CellView } from '@/lib/useDiscussImages';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import {
    DISCUSS_SRC, PAGE_SIZE, apiSearch, catLabel, parseBooks, parseDiscuss, queryFromParams, queryToSearch, volKey, whereOf,
    type BookRow, type DiscussItem, type DiscussList, type DiscussQuery,
} from '@/lib/discuss';

const line = { borderColor: 'var(--color-tint-2)' };
const chip = (on: boolean): React.CSSProperties => ({
    border: '1px solid var(--color-tint-2)', borderRadius: 999, padding: '2px 10px', fontSize: 13, cursor: 'pointer',
    background: on ? 'var(--color-ink)' : 'transparent', color: on ? 'var(--color-paper)' : 'var(--color-ink)',
});

async function getJson(qs: string): Promise<unknown | null> {
    try {
        const r = await fetch(`/api/discuss?${qs}`);
        return r.ok ? await r.json() : null;
    } catch { return null; }
}

/** 一张条目卡：候选字直接点，投票当场提交（不再跳校对页） */
function Card({ it, book, view }: { it: DiscussItem; book: string; view: CellView | null }) {
    const [sent, setSent] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const [custom, setCustom] = useState('');
    const shown = view?.c || it.c;
    const cell = { c: shown } as Parameters<typeof candSourceWord>[1];
    const cands = it.cands?.list ?? [];
    const send = async (choice: 'char' | 'unsure', ch?: string, pick?: Pick, label?: string) => {
        if (busy) return;
        setBusy(true); setErr('');
        const e = await submitReview({
            book, vol: it.vol, a: it.cell, item: it.id, ver: it.ver, ...(it.u !== undefined ? { u: it.u } : {}), choice, ...(ch ? { char: ch } : {}),
            ...(shown ? { shown } : {}), ...pickFields(pick, it.cands?.by),
        }, getAid(), undefined, undefined, 3000);
        setBusy(false);
        if (e) setErr(e); else setSent(label ?? ch ?? '');
    };
    return (
        <li className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="discuss-card">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {view?.src && view.crop && <CellCrop src={view.src} crop={view.crop} estimated={view.crop.estimated} size={96} />}
                {shown && <span className="text-[22px]" title="机器读字" style={{ fontFamily: 'var(--font-serif)' }}>{shown}</span>}
                <span className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>第 {volKey(it.vol)} 册 · {whereOf(it.cell)}</span>
                <span className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{DISCUSS_SRC.find((s) => s.id === it.source)?.label}</span>
                <span className="text-[12px]" title={it.reasonHint}>{it.reasonLabel}</span>
                <Link className="ml-auto text-[12px] underline" href={`/proofing/${book}/${it.vol}?u=${it.u ?? ''}`} style={{ color: 'var(--color-ink-3)' }}>看原图</Link>
            </div>
            {it.note && <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-2)' }}>{it.note}</p>}
            {sent ? (
                <p className="my-2 text-[14px]" data-testid="discuss-sent">已提交：{sent}　<button type="button" className="underline" onClick={() => setSent('')}>改投</button></p>
            ) : (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                    {cands.slice(0, 8).map((cd, i) => (
                        <button key={cd.c} type="button" disabled={busy} onClick={() => send('char', cd.c, it.derived ? { src: 'alt' } : { src: 'cand', rank: i + 1 })}
                            className="rounded border px-2 py-1 text-center" style={line} data-testid="discuss-cand">
                            <div className="text-[20px]" style={{ fontFamily: 'var(--font-serif)' }}>{cd.c}</div>
                            <div className="text-[11px]" style={{ color: 'var(--color-ink-3)' }}>{candSourceWord({ c: cd.c, src: cd.src }, cell) || ' '}</div>
                        </button>
                    ))}
                    <input value={custom} maxLength={2} onChange={(e) => setCustom(e.target.value.trim())} placeholder="另写一字" aria-label="另写一字"
                        className="w-[84px] rounded border px-2 py-1 text-[14px]" style={line} />
                    <button type="button" disabled={busy || [...custom].length !== 1} onClick={() => send('char', custom, { src: 'custom' })} className="rounded border px-2 py-1 text-[13px]" style={line}>提交</button>
                    <button type="button" disabled={busy} onClick={() => send('unsure', undefined, undefined, '看不清')} className="rounded border px-2 py-1 text-[13px]" style={line}>看不清</button>
                </div>
            )}
            {err && <p className="mt-1 text-[12px]" style={{ color: 'var(--color-cinnabar, #b33)' }} role="alert">{err}</p>}
            <Discussion id={it.id} vol={it.vol} target={`item~${it.id}`} th={it.th} book={book} />
        </li>
    );
}

const NAME_KEY = 'kyg-th-name';
const readName = () => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } };
const stanceKey = (id: string) => `kyg-stance:item:${id}`;
const readStance = (id: string): Stance | null => { try { const v = localStorage.getItem(stanceKey(id)); return v === 'agree' || v === 'disagree' ? v : null; } catch { return null; } };

/** 条目下的讨论：同意／有不同看法（一人一票可改，数字当场变）与回复；回复匿名读者填称呼，登录会员用昵称。 */
function Discussion({ id, vol, target, th, book }: { id: string; vol: string; target: string; th?: { agree: number; disagree: number; replies: { name: string; text: string }[] }; book: string }) {
    const { state } = useMember();
    const memberName = state.status === 'member' ? (state.member.nickname || state.member.code || '') : '';
    const [stance, setStance] = useState<Stance | null>(null);
    const [counts, setCounts] = useState({ a: th?.agree ?? 0, d: th?.disagree ?? 0 });
    const [open, setOpen] = useState(false);
    const [name, setName] = useState('');
    const [text, setText] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const [mine, setMine] = useState<{ name: string; text: string }[]>([]);
    useEffect(() => { setStance(readStance(id)); setName(readName()); }, [id]);
    const msgs = { rate: '提交太频繁，请稍后再试', failed: (n: number) => `提交失败（${n}）`, network: '网络出错，请稍后再试' };
    const vote = async (s: 'agree' | 'disagree') => {
        if (busy || stance === s) return;
        const prev = stance, before = counts;
        setStance(s);
        setCounts((c) => ({ a: c.a + (s === 'agree' ? 1 : 0) - (prev === 'agree' ? 1 : 0), d: c.d + (s === 'disagree' ? 1 : 0) - (prev === 'disagree' ? 1 : 0) }));
        setBusy(true); setErr('');
        const e = await submitThread({ book, volume: vol, target, stance: s }, msgs);
        setBusy(false);
        if (e) { setStance(prev); setCounts(before); setErr(e); return; }
        try { localStorage.setItem(stanceKey(id), s); } catch { /* 存不了就算了 */ }
    };
    const who = memberName || name.trim();
    const send = async () => {
        if (busy || !who || !text.trim()) return;
        setBusy(true); setErr('');
        const e = await submitThread({ book, volume: vol, target, stance: 'reply', name: who, text: text.trim() }, msgs);
        setBusy(false);
        if (e) { setErr(e); return; }
        if (!memberName) { try { localStorage.setItem(NAME_KEY, who); } catch { /* 存不了就算了 */ } }
        setMine((m) => [...m, { name: who, text: text.trim() }]);
        setText('');
    };
    const replies = [...(th?.replies ?? []), ...mine];
    return (
        <div className="mt-2 border-t pt-2 text-[13px]" style={line} data-testid="discuss-thread">
            <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy} onClick={() => vote('agree')} aria-pressed={stance === 'agree'} style={chip(stance === 'agree')}>同意 {counts.a}</button>
                <button type="button" disabled={busy} onClick={() => vote('disagree')} aria-pressed={stance === 'disagree'} style={chip(stance === 'disagree')}>有不同看法 {counts.d}</button>
                <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={chip(false)}>回复 {replies.length}</button>
            </div>
            {open && (
                <div className="mt-2">
                    {replies.map((r, i) => <p key={i} className="my-1"><b>{r.name}</b>：{r.text}</p>)}
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                        {!memberName && <input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="称呼" aria-label="称呼" className="w-[90px] rounded border px-2 py-1" style={line} />}
                        <input value={text} maxLength={REPLY_MAX} onChange={(e) => setText(e.target.value)} placeholder="写回复" aria-label="回复内容" className="min-w-[200px] flex-1 rounded border px-2 py-1" style={line} />
                        <button type="button" disabled={busy || !who || !text.trim()} onClick={send} className="rounded border px-2 py-1" style={line}>发送</button>
                    </div>
                </div>
            )}
            {err && <p className="mt-1 text-[12px]" style={{ color: 'var(--color-cinnabar, #b33)' }} role="alert">{err}</p>}
        </div>
    );
}

const SUB_LABEL: Record<string, string> = { wrong: '改字', missing: '缺字', extra: '衍字', order: '次序', punct: '标点', para: '分段', heading: '标题', note: '注文', entity: '专名', other: '其他' };

/** 读者提出的一段类意见（标点、分段、专名、缺多字）：还不是条目，先在讨论区里按册列出并可讨论（沿用读者意见页的讨论口径，target＝`kind~首格~末格~类别`） */
function SpanSection({ book, vol }: { book: string; vol: string }) {
    const [raw, setRaw] = useState<unknown | null | undefined>(undefined);
    useEffect(() => {
        let live = true;
        setRaw(undefined);
        loadFixes(book, vol).then((r) => { if (live) setRaw(r); });
        return () => { live = false; };
    }, [book, vol]);
    const groups = useMemo(() => (raw ? groupFixes(parsePublicFixes(raw, vol)).filter((g) => g.kind !== 'char') : []), [raw, vol]);
    const threads = useMemo(() => parsePublicThreads(raw, vol), [raw, vol]);
    if (raw === undefined) return null;
    return (
        <section className="mt-6" data-testid="discuss-spans" aria-label="读者提出的一段类意见">
            <h2 className="m-0 text-[16px]">读者提出的一段类意见 · 第 {volKey(vol)} 册</h2>
            {raw === null && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>暂时读不到。</p>}
            {raw !== null && groups.length === 0 && <p className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>这一册还没有读者提出的标点、分段、专名或缺多字意见。</p>}
            <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
                {groups.map((g: FixGroup) => {
                    const th: FixThread = threads.get(g.target) ?? EMPTY_THREAD;
                    const first = g.items[0];
                    return (
                        <li key={g.key} className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="discuss-span-card">
                            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>
                                <span>{whereOf(g.at)}{g.end ? ` 至 ${whereOf(g.end)}` : ''}</span>
                                <span>{g.kind === 'entity' ? '专名' : SUB_LABEL[g.sub ?? 'other']}</span>
                                <span>读者提出 · {g.people} 人</span>
                                <Link className="ml-auto text-[12px] underline" href={`/proofing/${book}/${vol}${g.u !== undefined ? `?u=${g.u}` : ''}`}>看原图</Link>
                            </div>
                            <p className="my-1 text-[15px]">{first?.old ? <>原文「{first.old}」</> : null}{first?.new ? <> → 建议「{first.new}」</> : null}</p>
                            {first?.note && <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-2)' }}>{first.note}</p>}
                            <Discussion id={g.target} vol={vol} target={g.target} th={th} book={book} />
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

const FB_TYPE: Record<string, string> = { bug: '内容有误', resource: '资源线索', suggestion: '功能建议', other: '其他' };
const FB_STATUS: Record<string, string> = { pending: '待处理', in_progress: '处理中', resolved: '已解决', wontfix: '不采纳', duplicate: '重复' };

/** 元数据讨论：这本书（条目页）上提的反馈，按 resourceId 读公开反馈；新反馈走全站反馈弹窗并带上这本书 */
function MetaDiscussion({ book, title }: { book: string; title: string }) {
    const { open } = useFeedback();
    const [rows, setRows] = useState<{ id: string; type: string; status: string; content: string; reply?: string; createdAt?: string }[] | null | undefined>(undefined);
    const load = useCallback((fresh = false) => {
        setRows(undefined);
        fetch(`${FEEDBACK_API}?limit=50&resourceId=${encodeURIComponent(book)}${fresh ? '&fresh=1' : ''}`)
            .then((r) => r.json())
            .then((d) => setRows(d?.success ? (d.items ?? []) : null))
            .catch(() => setRows(null));
    }, [book]);
    useEffect(() => { load(); }, [load]);
    return (
        <section className="mt-4" data-testid="discuss-meta">
            <div className="flex flex-wrap items-center gap-3">
                <button type="button" className="rounded border px-3 py-1.5 text-[14px]" style={line} onClick={() => open({ context: { resourceId: book, label: title || book }, type: 'bug', onSubmitted: () => load(true) })}>提一条元数据反馈</button>
                <Link className="text-[13px] underline" href={`/item/${book}`} style={{ color: 'var(--color-ink-3)' }}>看条目页</Link>
            </div>
            {rows === undefined && <p>读取中…</p>}
            {rows === null && <p role="alert">暂时读不到，请稍后再试。</p>}
            {rows && rows.length === 0 && <p className="text-[14px]" style={{ color: 'var(--color-ink-3)' }}>这本书还没有元数据（书名、作者、版本等）的反馈。</p>}
            <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
                {(rows ?? []).map((it) => (
                    <li key={it.id} className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }}>
                        <div className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{FB_TYPE[it.type] ?? it.type} · {FB_STATUS[it.status] ?? it.status}{it.createdAt ? ` · ${it.createdAt.slice(0, 10)}` : ''}</div>
                        <p className="my-1 text-[14px]">{it.content}</p>
                        {it.reply && <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-2)' }}>回复：{it.reply}</p>}
                    </li>
                ))}
            </ul>
        </section>
    );
}

const BOARDS: { id: string; label: string; hint: string }[] = [
    { id: 'all', label: '全部板块', hint: '所有公开的意见' },
    { id: 'suggestion', label: '功能建议', hint: '希望网站增加或改进的功能' },
    { id: 'bug', label: '内容有误／功能问题', hint: '书名、作者等内容有误，或功能出了问题（带书的会同时出现在那本书的元数据讨论里）' },
    { id: 'resource', label: '资源线索', hint: '可用的底本、影像、数据线索' },
    { id: 'other', label: '其他', hint: '不属于以上几类' },
];

/** 板块讨论（原 /feedback）：左边板块，右边该板块的意见列表；「想参与」永不公开，不在其中 */
function BoardView({ board }: { board: string }) {
    const cur = BOARDS.find((b) => b.id === board) ?? BOARDS[0];
    return (
        <div className="mx-auto flex max-w-[1200px] gap-6 px-4 py-4" data-testid="discuss-board">
            <nav aria-label="板块" className="hidden w-[220px] shrink-0 self-start border-r pr-3 lg:block" style={line}>
                <div className="mb-2 text-[12px]" style={{ color: 'var(--color-ink-3)' }}><Link href="/discuss" className="underline">← 讨论区</Link></div>
                <ul className="m-0 list-none p-0">
                    {BOARDS.map((b) => (
                        <li key={b.id}>
                            <Link href={`/discuss?board=${b.id}`} aria-current={b.id === cur.id ? 'page' : undefined} className="block py-1 text-[14px]" style={{ fontWeight: b.id === cur.id ? 700 : 400 }}>{b.label}</Link>
                        </li>
                    ))}
                </ul>
            </nav>
            <main className="min-w-0 flex-1">
                <div className="mb-1 lg:hidden"><Link href="/discuss" className="text-[13px] underline" style={{ color: 'var(--color-ink-3)' }}>← 讨论区</Link></div>
                <h1 className="m-0 text-[24px]" style={{ fontFamily: 'var(--font-serif)' }}>{cur.label}</h1>
                <p className="mt-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>{cur.hint}</p>
                <FeedbackPageContent board={cur.id} />
            </main>
        </div>
    );
}

function BookDirectory() {
    const router = useRouter();
    const { source } = useSource();
    const [titles, setTitles] = useState<Record<string, string>>({});
    const [rows, setRows] = useState<BookRow[] | null | undefined>(undefined);
    const [offset, setOffset] = useState(0);
    const [id, setId] = useState('');
    useEffect(() => {
        let live = true;
        setRows(undefined);
        getJson(`limit=${PAGE_SIZE}${offset ? `&offset=${offset}` : ''}`).then((r) => { if (live) setRows(r ? parseBooks(r) : null); });
        return () => { live = false; };
    }, [offset]);
    // 当前这页的书名（逐本取，取不到就显示书号）
    useEffect(() => {
        let live = true;
        for (const b of rows ?? []) {
            Promise.resolve(getTransport(source).getEntry?.(b.book)).then((e) => { if (live && e?.title) setTitles((t) => ({ ...t, [b.book]: e.title })); }).catch(() => { /* 无书名 */ });
        }
        return () => { live = false; };
    }, [rows, source]);
    return (
        <main className="mx-auto max-w-[900px] px-4 py-6" data-testid="discuss-books">
            <h1 className="m-0 text-[24px]" style={{ fontFamily: 'var(--font-serif)' }}>讨论区</h1>
            <section aria-label="版块" className="my-3">
                <h2 className="m-0 text-[16px]">版块讨论</h2>
                <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>想参与、功能建议、纠错等不针对某一本书的意见：</p>
                <Link href="/discuss?board=all" className="inline-block rounded border px-3 py-1.5 text-[14px]" style={line} data-testid="discuss-boards">进入版块讨论 →</Link>
            </section>
            <h2 className="m-0 mt-4 text-[16px]">书籍讨论</h2>
            <p className="text-[14px]" style={{ color: 'var(--color-ink-3)' }}>按书进入，下面按待处理条目多少排；知道书号可直接输入。</p>
            <form className="my-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (/^[0-9a-z]{4,24}$/.test(id.trim())) router.push(`/discuss?book=${id.trim()}`); }}>
                <input value={id} onChange={(e) => setId(e.target.value)} placeholder="书号，如 d59f2870u874" aria-label="书号" className="w-[260px] rounded border px-2 py-1.5 text-[14px]" style={line} />
                <button type="submit" className="rounded border px-3 py-1.5 text-[14px]" style={line}>进入</button>
            </form>
            {rows === undefined && <p>读取中…</p>}
            {rows === null && <p role="alert">暂时读不到，请稍后再试。</p>}
            {rows && (
                <ul className="m-0 list-none p-0">
                    {rows.map((b) => (
                        <li key={b.book} className="border-b py-2" style={line}>
                            <Link href={`/discuss?book=${b.book}`} className="text-[16px]">{titles[b.book] || b.book}</Link>
                            <span className="ml-3 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>待处理 {b.open} · 已处理 {b.done}{b.reader ? ` · 读者提出 ${b.reader}` : ''}</span>
                        </li>
                    ))}
                    {rows.length === 0 && <li className="py-3">暂无待处理的书。</li>}
                </ul>
            )}
            {rows && (offset > 0 || rows.length === PAGE_SIZE) && (
                <div className="mt-3 flex gap-3 text-[14px]">
                    <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>上一页</button>
                    <button type="button" disabled={rows.length < PAGE_SIZE} onClick={() => setOffset(offset + PAGE_SIZE)}>下一页</button>
                </div>
            )}
        </main>
    );
}

function BookView({ q }: { q: DiscussQuery }) {
    const router = useRouter();
    const { source } = useSource();
    const [title, setTitle] = useState('');
    const [toc, setToc] = useState<{ vol: string; title: string }[]>([]);
    const [data, setData] = useState<DiscussList | null | undefined>(undefined);
    const [more, setMore] = useState<DiscussItem[]>([]);
    const [kw, setKw] = useState(q.q);
    const seq = useRef(0);
    const search = queryToSearch(q);
    const go = useCallback((patch: Partial<DiscussQuery>) => router.replace(`/discuss?${queryToSearch({ ...q, ...patch })}`), [router, q]);

    useEffect(() => {
        let live = true;
        Promise.resolve(getTransport(source).getEntry?.(q.book)).then((e) => { if (live && e?.title) setTitle(e.title); }).catch(() => { /* 无书名就显示书号 */ });
        (async () => {
            const api = createTextApi(getTransport(source));
            const key = versionKeys(await api.getManifest(q.book))[0];
            if (!key) return;
            const titles = chapterTitles(await api.getIndex(q.book, key));
            if (live) setToc([...titles].map(([vol, t]) => ({ vol, title: volTitle(vol, t) })));
        })().catch(() => { /* 没有目录就没有 */ });
        return () => { live = false; };
    }, [q.book, source]);

    useEffect(() => {
        const my = ++seq.current;
        setData(undefined); setMore([]);
        getJson(apiSearch(q, 0)).then((r) => { if (my === seq.current) setData(r ? parseDiscuss(r) : null); });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [search]);
    useEffect(() => { const t = setTimeout(() => { if (kw !== q.q) go({ q: kw }); }, 400); return () => clearTimeout(t); }, [kw, q.q, go]);

    const items = useMemo(() => [...(data?.items ?? []), ...more], [data, more]);
    const loadMore = async () => {
        const r = await getJson(apiSearch(q, items.length));
        const d = r ? parseDiscuss(r) : null;
        if (d) setMore((m) => [...m, ...d.items]);
    };
    const viewOf = useDiscussImages(q.book, items.map((it) => it.vol), source);
    const volCount = (v: string) => data?.facets.vol[volKey(v)];
    return (
        <div className="mx-auto flex max-w-[1200px] gap-6 px-4 py-4" data-testid="discuss-book">
            <nav aria-label="册目录" className="hidden w-[220px] shrink-0 self-start border-r pr-3 lg:block" style={line}>
                <div className="mb-2 text-[12px]" style={{ color: 'var(--color-ink-3)' }}>目录 · 共 {toc.length || '—'} 册</div>
                <button type="button" onClick={() => go({ vol: '' })} style={chip(!q.vol)} data-testid="discuss-vol-all">全选 · 全部册{data ? ` (${data.total})` : ''}</button>
                <ul className="m-0 mt-2 max-h-[70vh] list-none overflow-y-auto p-0">
                    {toc.map((e) => (
                        <li key={e.vol}>
                            <button type="button" onClick={() => go({ vol: e.vol })} aria-current={q.vol === e.vol ? 'page' : undefined}
                                className="flex w-full justify-between py-1 text-left text-[14px]" style={{ fontWeight: q.vol === e.vol ? 700 : 400 }}>
                                <span className="truncate">{e.title}</span><span style={{ color: 'var(--color-ink-3)' }}>{volCount(e.vol) ?? ''}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </nav>
            <main className="min-w-0 flex-1">
                <div className="mb-1"><Link href="/discuss" className="text-[13px] underline" style={{ color: 'var(--color-ink-3)' }}>← 全部书</Link></div>
                <h1 className="m-0 text-[24px]" style={{ fontFamily: 'var(--font-serif)' }}>{title || q.book}</h1>
                <div className="mt-2 flex gap-2" role="tablist" aria-label="讨论类别">
                    <button type="button" role="tab" aria-selected={q.tab !== 'meta'} style={chip(q.tab !== 'meta')} onClick={() => go({ tab: 'text' })}>文本讨论</button>
                    <button type="button" role="tab" aria-selected={q.tab === 'meta'} style={chip(q.tab === 'meta')} onClick={() => go({ tab: 'meta' })}>元数据讨论</button>
                    <span className="self-center text-[13px]" style={{ color: 'var(--color-ink-3)' }}>{q.tab !== 'meta' ? (q.vol ? `第 ${volKey(q.vol)} 册` : '全部册') : ''}</span>
                </div>
                {q.tab === 'meta' && <MetaDiscussion book={q.book} title={title} />}
                <div hidden={q.tab === 'meta'}>
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="来源">
                    {DISCUSS_SRC.map((s) => (
                        <button key={s.id} type="button" style={chip(q.src === s.id)} onClick={() => go({ src: s.id })} data-testid={`discuss-src-${s.id}`}>
                            {s.label}{data ? ` ${s.id === 'all' ? Object.values(data.facets.src).reduce((a, b) => a + b, 0) : data.facets.src[s.id] ?? 0}` : ''}
                        </button>
                    ))}
                </div>
                {data && Object.keys(data.facets.cat).length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="问题类别">
                        <button type="button" style={chip(!q.cat)} onClick={() => go({ cat: '' })}>所有类别</button>
                        {Object.entries(data.facets.cat).sort((a, b) => b[1] - a[1]).map(([c, n]) => (
                            <button key={c} type="button" style={chip(q.cat === c)} onClick={() => go({ cat: c })}>{catLabel(c)} {n}</button>
                        ))}
                    </div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                    <input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="搜字或备注" aria-label="搜索" className="w-[200px] rounded border px-2 py-1 text-[14px]" style={line} />
                    <label className="text-[13px]"><input type="checkbox" checked={q.state === 'all'} onChange={(e) => go({ state: e.target.checked ? 'all' : 'open' })} /> 显示已处理</label>
                </div>
                <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
                    {data === undefined && <li>读取中…</li>}
                    {data === null && <li role="alert">暂时读不到，请稍后再试。</li>}
                    {data && items.length === 0 && <li className="py-4" style={{ color: 'var(--color-ink-3)' }}>没有符合条件的条目。</li>}
                    {items.map((it) => <Card key={it.id} it={it} book={q.book} view={viewOf(it.vol, it.cell)} />)}
                </ul>
                {data && items.length < data.total && (
                    <button type="button" onClick={loadMore} className="mt-3 rounded border px-4 py-1.5 text-[14px]" style={line} data-testid="discuss-more">加载更多（{items.length}/{data.total}）</button>
                )}
                {q.vol && (q.src === 'all' || q.src === 'reader') && <SpanSection book={q.book} vol={q.vol} />}
                {!q.vol && q.src === 'reader' && <p className="mt-3 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>选一册，可查看读者提出的标点、分段、专名、缺多字意见。</p>}
                </div>
            </main>
        </div>
    );
}

export default function DiscussContent() {
    const q = queryFromParams(useSearchParams());
    if (q.board) return <BoardView board={q.board} />;
    return q.book ? <BookView q={q} /> : <BookDirectory />;
}
