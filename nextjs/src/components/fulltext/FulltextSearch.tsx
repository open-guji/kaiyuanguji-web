'use client';

/**
 * 正文搜索页（/search）。地址即状态：`?q=<字句>&mode=plain|exact|near&book=<书id>`，可分享、可后退。
 *
 * - 不限书：按书分组，每页 10 部书、每书 3 段，「再显示」用 next_cursor 续翻。
 * - 限一本书（book=）：平铺，每页 20 段，同样用游标续翻。
 * - 开关：构建期总闸＋运行时开关（useFulltextStatus），关时只出说明，不发请求。
 * - 安全：只有 snippet 走 innerHTML（safeSnippetHtml）；书名、查询词等一律文本节点。
 */
import Link from '@/components/common/SiteLink';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
    FULLTEXT_MAX_Q, FULLTEXT_MODES, FULLTEXT_PERIODS, fetchFulltext, hitReaderHref,
    type FulltextError, type FulltextGroup, type FulltextHit, type FulltextMode, type FulltextResponse,
} from '@/lib/fulltext/fulltext-client';
import { useSiteT } from '@/i18n/use-site-t';
import type { SiteT } from '@/i18n/translate';
import { readerPath } from '@/lib/reader-route';
import { safeSnippetHtml } from './snippet';
import { useFulltextStatus } from './use-fulltext-status';
import s from './FulltextSearch.module.css';

const BOOK_RE = /^[0-9a-z]{8,16}$/;
const PAGE_BOOKS = 10;
const PER_BOOK = 3;
const PAGE_HITS_SCOPED = 20;

export function modeFromParam(v: string | null): FulltextMode {
    if (v === 'fuzzy') return 'plain'; // 旧地址
    return (FULLTEXT_MODES as string[]).includes(v ?? '') ? (v as FulltextMode) : 'plain';
}

/** 时代／成书年筛选（可选）：地址上是 period（一个时代键）、year_from、year_to */
export interface FulltextFilters { period?: string | null; year_from?: number | null; year_to?: number | null }

const PERIOD_KEYS = FULLTEXT_PERIODS.map((x) => x.key);
/** 从地址参数读筛选：时代键不认识、年份不是 −3000…2100 的整数一律当没填 */
export function filtersFromParams(sp: { get(k: string): string | null }): FulltextFilters {
    const per = sp.get('period');
    const yr = (k: string): number | null => {
        const v = sp.get(k);
        if (!v || !/^-?\d{1,4}$/.test(v)) return null;
        const n = Number(v);
        return n >= -3000 && n <= 2100 ? n : null;
    };
    let from = yr('year_from');
    let to = yr('year_to');
    if (from !== null && to !== null && from > to) { from = null; to = null; }
    return { period: per && PERIOD_KEYS.includes(per) ? per : null, year_from: from, year_to: to };
}

/** 生成搜索地址（默认 /search，阅读页内嵌时是 /read）；mode 默认值不写进地址 */
export function searchHref(q: string, mode: FulltextMode = 'plain', book?: string | null, base = '/search', filters?: FulltextFilters): string {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (mode !== 'plain') p.set('mode', mode);
    if (book) p.set('book', book);
    if (filters?.period) p.set('period', filters.period);
    if (typeof filters?.year_from === 'number') p.set('year_from', String(filters.year_from));
    if (typeof filters?.year_to === 'number') p.set('year_to', String(filters.year_to));
    const qs = p.toString();
    return qs ? `${base}?${qs}` : base;
}

export function errorMessage(e: FulltextError, t: SiteT): string {
    switch (e.kind) {
        case 'bad_query': return t('fulltext.errBadQuery');
        case 'rate_limited': return e.retryAfterSec != null ? t('fulltext.errRateLimitedIn', { n: e.retryAfterSec }) : t('fulltext.errRateLimited');
        case 'timeout': return t('fulltext.errTimeout');
        case 'offline': return t('fulltext.errOffline');
        default: return t('fulltext.errUnavailable');
    }
}

function HitItem({ hit, t }: { hit: FulltextHit; t: SiteT }) {
    return (
        <li className={s.hit}>
            <Link href={hitReaderHref(hit)} className={s.hitLink} prefetch={false}>
                <span className={s.hitWhere}>
                    {hit.label || hit.chapter}
                    <span className={s.dot} aria-hidden>·</span>
                    {t('fulltext.paragraph', { n: hit.seq })}
                </span>
                {/* eslint-disable-next-line react/no-danger -- 只放行 <mark> 与小注、组字 span，见 safeSnippetHtml */}
                <span className={s.snippet} dangerouslySetInnerHTML={{ __html: safeSnippetHtml(hit.snippet, s.zi, s.note) }} />
            </Link>
        </li>
    );
}

function BookGroup({ g, q, mode, scoped, base, filters, t }: { g: FulltextGroup; q: string; mode: FulltextMode; scoped: boolean; base: string; filters: FulltextFilters; t: SiteT }) {
    const more = !scoped && g.hit_count > g.hits.length;
    const count = `${g.hit_count}${g.group_capped ? '+' : ''}`;
    return (
        <section className={s.book} aria-label={g.title ?? g.book_id}>
            {!scoped && (
                <header className={s.bookHead}>
                    <h2 className={s.bookTitle}>
                        <Link href={readerPath(g.book_id)} prefetch={false}>{g.title ? `《${g.title}》` : g.book_id}</Link>
                    </h2>
                    {g.byline && <span className={s.byline}>{g.byline}</span>}
                    <span className={s.count}>{t('fulltext.hitCount', { n: count })}</span>
                </header>
            )}
            <ol className={s.hits}>
                {g.hits.map((h) => <HitItem key={h.id} hit={h} t={t} />)}
            </ol>
            {more && (
                <Link className={s.allInBook} href={searchHref(q, mode, g.book_id, base, filters)} prefetch={false}>
                    {t('fulltext.allInBook', { n: count })} →
                </Link>
            )}
        </section>
    );
}

function Summary({ data, scoped, t }: { data: FulltextResponse; scoped: boolean; t: SiteT }) {
    const plus = data.total.capped ? '+' : '';
    const { q, normalized, truncated, mode } = data.query;
    const nearShort = data.diagnostics?.some((d) => d.code === 'near_short_query');
    return (
        <div className={s.summary} role="status">
            <p className={s.summaryMain}>
                {scoped
                    ? t('fulltext.summaryScoped', { passages: `${data.total.passages}${plus}` })
                    : t('fulltext.summary', { books: `${data.total.books}${plus}`, passages: `${data.total.passages}${plus}` })}
                {mode === 'plain' && normalized && normalized !== q && (
                    <span className={s.summaryNote}>{t('fulltext.normalized', { n: normalized })}</span>
                )}
            </p>
            {(data.total.capped || truncated || nearShort) && (
                <ul className={s.notes}>
                    {data.total.capped && <li>{t('fulltext.capped')}</li>}
                    {truncated && <li>{t('fulltext.truncated')}</li>}
                    {nearShort && <li>{t('fulltext.nearShort')}</li>}
                </ul>
            )}
        </div>
    );
}

/** 时代／成书年筛选条：改动即换地址重搜；只有时代或年份有值时才显示「清除」 */
function FilterBar({ filters, q, mode, book, basePath, t }: { filters: FulltextFilters; q: string; mode: FulltextMode; book: string | null; basePath: string; t: SiteT }) {
    const router = useRouter();
    const [from, setFrom] = useState(filters.year_from?.toString() ?? '');
    const [to, setTo] = useState(filters.year_to?.toString() ?? '');
    useEffect(() => { setFrom(filters.year_from?.toString() ?? ''); setTo(filters.year_to?.toString() ?? ''); }, [filters.year_from, filters.year_to]);
    const go = (f: FulltextFilters) => router.replace(searchHref(q, mode, book, basePath, f), { scroll: false });
    const num = (v: string): number | null => (/^-?\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : null);
    const applyYears = () => {
        let a = num(from), b = num(to);
        if (a !== null && (a < -3000 || a > 2100)) a = null;
        if (b !== null && (b < -3000 || b > 2100)) b = null;
        if (a !== null && b !== null && a > b) { [a, b] = [b, a]; }
        go({ ...filters, year_from: a, year_to: b });
    };
    const active = !!(filters.period || typeof filters.year_from === 'number' || typeof filters.year_to === 'number');
    return (
        <div className={s.filters} role="group" aria-label={t('fulltext.filterLabel')}>
            <label className={s.filterItem}>
                <span>{t('fulltext.period')}</span>
                <select value={filters.period ?? ''} onChange={(e) => go({ ...filters, period: e.target.value || null })}>
                    <option value="">{t('fulltext.periodAny')}</option>
                    {FULLTEXT_PERIODS.map((p) => <option key={p.key} value={p.key}>{t(`fulltext.periodName.${p.key}` as Parameters<SiteT>[0])}</option>)}
                </select>
            </label>
            <span className={s.filterItem}>
                <span>{t('fulltext.year')}</span>
                <input inputMode="numeric" value={from} onChange={(e) => setFrom(e.target.value)} onBlur={applyYears} onKeyDown={(e) => { if (e.key === 'Enter') applyYears(); }} placeholder={t('fulltext.yearFrom')} aria-label={t('fulltext.yearFrom')} className={s.year} />
                <span aria-hidden>—</span>
                <input inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value)} onBlur={applyYears} onKeyDown={(e) => { if (e.key === 'Enter') applyYears(); }} placeholder={t('fulltext.yearTo')} aria-label={t('fulltext.yearTo')} className={s.year} />
            </span>
            {active && <button type="button" className={s.linkBtn} onClick={() => go({})}>{t('fulltext.filterClear')} ×</button>}
        </div>
    );
}

function Intro({ t }: { t: SiteT }) {
    return (
        <div className={s.intro}>
            <h2>{t('fulltext.intro.h')}</h2>
            <ul>
                <li>{t('fulltext.intro.tips')}</li>
                <li>{t('fulltext.intro.tipMode')}</li>
                <li>{t('fulltext.intro.tipMeta')} <Link href="/index">{t('fulltext.intro.metaLink')}</Link>。</li>
            </ul>
        </div>
    );
}

interface Props {
    fetchImpl?: typeof fetch;
    /** 本组件所在页的路径：独立页 /search，阅读页内嵌 /read。切换方式、限一本书都在这条路径上改查询串 */
    basePath?: string;
    /** 内嵌：不出页标题和检索框（检索框由所在页提供），只出匹配方式与结果 */
    embedded?: boolean;
}

export default function FulltextSearch({ fetchImpl, basePath = '/search', embedded = false }: Props) {
    const t = useSiteT();
    const router = useRouter();
    const sp = useSearchParams();
    const q = (sp.get('q') ?? '').trim();
    const mode = modeFromParam(sp.get('mode'));
    const filters = filtersFromParams(sp);
    const filterKey = `${filters.period ?? ''}|${filters.year_from ?? ''}|${filters.year_to ?? ''}`;
    const bookRaw = sp.get('book');
    const book = bookRaw && BOOK_RE.test(bookRaw) ? bookRaw : null;
    const live = useFulltextStatus(fetchImpl);

    const [input, setInput] = useState(q);
    useEffect(() => { setInput(q); }, [q]);

    const [data, setData] = useState<FulltextResponse | null>(null);
    const [error, setError] = useState<FulltextError | null>(null);
    const [loading, setLoading] = useState(false);
    const [disabled, setDisabled] = useState(false);
    // 搜了 2 秒还没回：提示在算（近似匹配冷查询可到 4 秒）
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        if (!loading) { setSlow(false); return; }
        const id = setTimeout(() => setSlow(true), 2000);
        return () => clearTimeout(id);
    }, [loading]);
    const seq = useRef(0);

    const run = useCallback(async (cursor: string | null) => {
        const my = ++seq.current;
        setLoading(true);
        if (!cursor) { setData(null); setError(null); }
        const flt = {
            ...(filters.period ? { period: [filters.period] } : {}),
            ...(typeof filters.year_from === 'number' ? { year_from: filters.year_from } : {}),
            ...(typeof filters.year_to === 'number' ? { year_to: filters.year_to } : {}),
        };
        const r = await fetchFulltext(
            book
                ? { q, mode, books: [book], group: 'none', limit: PAGE_HITS_SCOPED, cursor, ...flt }
                : { q, mode, limit: PAGE_BOOKS, per_book: PER_BOOK, cursor, ...flt },
            { fetchImpl },
        );
        if (my !== seq.current) return; // 过期响应丢弃
        setLoading(false);
        if (!r.ok) {
            if (r.kind === 'disabled') { setDisabled(true); return; }
            setError(r);
            return;
        }
        setError(null);
        setData((prev) => {
            if (!cursor || !prev) return r.data;
            if (book) {
                // 平铺续页：并进同一组
                const [g0] = prev.groups;
                const add = r.data.groups[0]?.hits ?? [];
                return { ...r.data, groups: g0 ? [{ ...g0, hits: [...g0.hits, ...add] }] : r.data.groups };
            }
            return { ...r.data, groups: [...prev.groups, ...r.data.groups] };
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filters 是每次渲染新建的对象，用 filterKey 代表它的值
    }, [q, mode, book, fetchImpl, filterKey]);

    useEffect(() => {
        if (live !== true || !q) { setData(null); setError(null); return; }
        void run(null);
    }, [live, q, run]);

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const v = input.trim().slice(0, FULLTEXT_MAX_Q * 2);
        if (!v) return;
        router.push(searchHref(v, mode, book, basePath, filters));
    };
    const setMode = (m: FulltextMode) => {
        if (m === mode) return;
        router.replace(searchHref(q, m, book, basePath, filters), { scroll: false });
    };

    const off = live === false || disabled;
    const scopeTitle = book ? (data?.groups[0]?.title ?? book) : null;
    const remainingBooks = data && !book ? Math.max(0, data.total.books - data.groups.length) : 0;

    return (
        <div className={embedded ? s.embedded : s.page}>
            {!embedded && (
            <header className={s.head}>
                <h1 className={s.h1}>{t('fulltext.title')}</h1>
                <p className={s.lead}>{t('fulltext.lead')}</p>
            </header>
            )}

            {!embedded && (
            <form role="search" className={s.form} onSubmit={submit} action="/search" method="get">
                <label htmlFor="ft-q" className={s.sr}>{t('fulltext.searchLabel')}</label>
                <input
                    id="ft-q" name="q" type="search" className={s.input} value={input}
                    onChange={(e) => setInput(e.target.value)} placeholder={t('fulltext.placeholder')}
                    autoComplete="off" spellCheck={false} lang="zh"
                />
                {mode !== 'plain' && <input type="hidden" name="mode" value={mode} />}
                {book && <input type="hidden" name="book" value={book} />}
                {filters.period && <input type="hidden" name="period" value={filters.period} />}
                {typeof filters.year_from === 'number' && <input type="hidden" name="year_from" value={filters.year_from} />}
                {typeof filters.year_to === 'number' && <input type="hidden" name="year_to" value={filters.year_to} />}
                <button type="submit" className={s.submit}>{t('fulltext.search')}</button>
            </form>
            )}

            {!embedded && <p className={s.syntax}>{t('fulltext.syntax')}</p>}

            <div className={s.controls}>
                <div role="radiogroup" aria-label={t('fulltext.modeLabel')} className={s.modes}>
                    {FULLTEXT_MODES.map((m) => (
                        <button
                            key={m} type="button" role="radio" aria-checked={mode === m}
                            className={mode === m ? `${s.mode} ${s.modeOn}` : s.mode}
                            onClick={() => setMode(m)}
                        >{t(`fulltext.mode.${m}`)}</button>
                    ))}
                </div>
                <span className={s.modeHint}>{t(`fulltext.modeHint.${mode}`)}</span>
            </div>

            <FilterBar filters={filters} q={q} mode={mode} book={book} basePath={basePath} t={t} />

            {book && (
                <div className={s.scope}>
                    <span>{t('fulltext.scope', { title: scopeTitle ?? book })}</span>
                    {q && <Link href={searchHref(q, mode, null, basePath, filters)} className={s.scopeClear}>{t('fulltext.scopeClear')} ×</Link>}
                </div>
            )}

            {off && <p className={s.off} role="status">{t('fulltext.off')}</p>}

            {!off && !q && !embedded && <Intro t={t} />}

            {!off && q && (
                <div className={s.results} aria-busy={loading}>
                    {error && (
                        <div className={s.error} role="alert">
                            {errorMessage(error, t)}
                            {error.kind !== 'bad_query' && <button type="button" className={s.retry} onClick={() => void run(null)}>{t('fulltext.retry')}</button>}
                        </div>
                    )}
                    {data && <Summary data={data} scoped={!!book} t={t} />}
                    {data && data.groups.length === 0 && (
                        <div className={s.empty}>
                            <p>{t('fulltext.empty', { q: data.query.q })}</p>
                            {mode === 'exact' && <button type="button" className={s.linkBtn} onClick={() => setMode('plain')}>{t('fulltext.emptyTryPlain')}</button>}
                            {mode === 'plain' && [...q].length >= 4 && <button type="button" className={s.linkBtn} onClick={() => setMode('near')}>{t('fulltext.emptyTryNear')}</button>}
                        </div>
                    )}
                    {data?.groups.map((g) => <BookGroup key={g.book_id} g={g} q={q} mode={mode} scoped={!!book} base={basePath} filters={filters} t={t} />)}
                    {loading && <p className={s.loading}>{slow ? t(mode === 'near' ? 'fulltext.loadingSlowNear' : 'fulltext.loadingSlow') : t('fulltext.loading')}</p>}
                    {!loading && data?.next_cursor && (
                        <button type="button" className={s.more} onClick={() => void run(data.next_cursor)}>
                            {book ? t('fulltext.loadMoreHits') : t('fulltext.loadMore', { n: Math.min(PAGE_BOOKS, remainingBooks || PAGE_BOOKS) })}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
