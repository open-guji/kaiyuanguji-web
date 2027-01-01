/**
 * 全文搜索客户端：网站代理 `/api/fulltext`（转 guji-text-search 规范 v1 的 `/v1/search`）的类型与请求。
 *
 * - 响应形状见 guji-text-search api/spec.md §4.2；代理只额外给每组补 `title`、`byline`（查不到就不补）。
 * - `snippet` 是响应里唯一可作 innerHTML 的字段（引擎已转义，只含 `<mark>`）；其余字段一律当文本。
 * - `matches` 是段内码点偏移；`url` 是阅读页链接（带 `?ft=<章>:<起>-<止>&ftq=`，章内码点偏移），前端只取路径部分。
 * - 错误不抛给调用方：返回判别联合 `{ ok:false, kind }`，界面按 kind 降级。
 * - 运行时开关：`fetchFulltextStatus()` 查 `/api/fulltext?op=status`；搜索时代理回 503 `{error:'disabled'}` 映射成 kind `disabled`。
 */
import { snippetContextBefore } from './fulltext-locate';
import { fetchWithEdgeFallback } from '../edge-fallback';
import { DATA_ORIGIN } from '../hosts';

/** plain＝繁简异体归一（默认）；exact＝只认原字；near＝差一字（多一字、少一字、错一字，四字以上才放宽） */
export type FulltextMode = 'plain' | 'exact' | 'near';
export const FULLTEXT_MODES: FulltextMode[] = ['plain', 'exact', 'near'];

export interface FulltextMatch { start: number; end: number; ref?: string }

export interface FulltextHit {
    id: string;
    book_id: string;
    chapter: string;
    seq: number;
    label: string | null;
    length: number;
    matches: FulltextMatch[];
    snippet: string;
    url?: string;
    /** 平铺（group=none）时代理补的书名 */
    title?: string;
}

export interface FulltextGroup {
    book_id: string;
    title?: string;
    byline?: string;
    hit_count: number;
    group_capped?: boolean;
    hits: FulltextHit[];
}

export interface FulltextResponse {
    query: { q: string; mode: FulltextMode; normalized: string; truncated: boolean; near_active?: boolean };
    total: { passages: number; books: number; capped: boolean };
    groups: FulltextGroup[];
    next_cursor: string | null;
    diagnostics?: { code: string; message?: string }[];
    took_ms?: number | Record<string, number>;
}

export interface FulltextParams {
    q: string;
    mode?: FulltextMode;
    /** 只在这些书里搜（书 id） */
    books?: string[];
    /** book＝按书分组（默认）；none＝平铺，客户端把平铺结果包成一组（只用于限定一本书时） */
    group?: 'book' | 'none';
    limit?: number;
    per_book?: number;
    cursor?: string | null;
    /** 按成书时代筛（12 个时代键，见 FULLTEXT_PERIODS）与成书年上下限（含，公元前用负数） */
    period?: string[];
    year_from?: number;
    year_to?: number;
}

/** 成书时代轴（与引擎、代理一致，规范 §4.6）：键 → 显示名（繁体，页面按简繁开关转换） */
export const FULLTEXT_PERIODS: { key: string; label: string }[] = [
    { key: 'pre-qin', label: '先秦' }, { key: 'qin-han', label: '秦漢' }, { key: 'three-kingdoms', label: '三國' }, { key: 'jin', label: '晉' },
    { key: 'nanbeichao', label: '南北朝' }, { key: 'sui-tang', label: '隋唐' }, { key: 'five-dynasties', label: '五代' }, { key: 'song', label: '宋' },
    { key: 'liao-jin-yuan', label: '遼金元' }, { key: 'ming', label: '明' }, { key: 'qing', label: '清' }, { key: 'modern', label: '近現代' },
];

export type FulltextError =
    | { ok: false; kind: 'bad_query'; status: 400; message?: string }
    | { ok: false; kind: 'rate_limited'; status: 429; retryAfterSec: number | null }
    | { ok: false; kind: 'unavailable'; status: 503 }
    | { ok: false; kind: 'disabled'; status: 503 }
    | { ok: false; kind: 'timeout'; status?: 504 }
    | { ok: false; kind: 'offline' }
    | { ok: false; kind: 'bad_response'; status?: number };

export type FulltextResult = { ok: true; data: FulltextResponse } | FulltextError;

export const FULLTEXT_ENDPOINT = '/api/fulltext';
export const FULLTEXT_TIMEOUT_MS = 13000;
/** 走上海的主路径最多等多久，超了改走边缘函数路径（lib/edge-fallback.ts）；全文走边缘函数时冷查询可达 3～4 秒，所以比搜索长 */
const FULLTEXT_PRIMARY_TIMEOUT_MS = 5000;
/** 上游回 504（引擎复核超预算，多是冷查询）且还剩这么多时间时，悄悄再试一次：第一次已把索引读进缓存，第二次通常很快 */
const RETRY_504_MIN_LEFT_MS = 6000;
/** 与代理一致：查询最多 64 个字 */
export const FULLTEXT_MAX_Q = 64;

export function buildFulltextUrl(p: FulltextParams, base = FULLTEXT_ENDPOINT): string {
    const u = new URLSearchParams();
    u.set('q', p.q);
    if (p.mode && p.mode !== 'plain') u.set('mode', p.mode);
    if (p.books?.length) u.set('books', p.books.join(','));
    if (p.group === 'none') u.set('group', 'none');
    for (const k of ['limit', 'per_book'] as const) {
        const v = p[k];
        if (typeof v === 'number' && Number.isFinite(v)) u.set(k, String(Math.trunc(v)));
    }
    if (p.cursor) u.set('cursor', p.cursor);
    if (p.period?.length) u.set('period', p.period.join(','));
    if (typeof p.year_from === 'number' && Number.isFinite(p.year_from)) u.set('year_from', String(Math.trunc(p.year_from)));
    if (typeof p.year_to === 'number' && Number.isFinite(p.year_to)) u.set('year_to', String(Math.trunc(p.year_to)));
    return `${base}?${u.toString()}`;
}

/** 平铺响应（group=none，顶层 hits）包成一组，界面只处理分组形状 */
export function wrapFlat(v: unknown): unknown {
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, any>;
    if (Array.isArray(o.groups) || !Array.isArray(o.hits)) return v;
    const first = o.hits[0];
    const { hits, ...rest } = o;
    const groups = first && typeof first.book_id === 'string'
        ? [{ book_id: first.book_id, ...(typeof first.title === 'string' ? { title: first.title } : {}), hit_count: o.total?.passages ?? hits.length, hits }]
        : [];
    return { ...rest, groups };
}

const isMatch = (m: any): m is FulltextMatch => !!m && Number.isInteger(m.start) && Number.isInteger(m.end);

/** 形态检查：只确认界面要用到的字段；多余字段忽略（向前兼容）。 */
export function isFulltextResponse(v: unknown): v is FulltextResponse {
    if (!v || typeof v !== 'object') return false;
    const o = v as Record<string, any>;
    if (!o.query || typeof o.query.q !== 'string') return false;
    if (!o.total || typeof o.total.passages !== 'number' || typeof o.total.books !== 'number') return false;
    if (!Array.isArray(o.groups)) return false;
    if (o.next_cursor !== null && o.next_cursor !== undefined && typeof o.next_cursor !== 'string') return false;
    return o.groups.every((g: any) =>
        g && typeof g.book_id === 'string' && typeof g.hit_count === 'number' && Array.isArray(g.hits) &&
        g.hits.every((h: any) =>
            h && typeof h.id === 'string' && typeof h.chapter === 'string' && typeof h.snippet === 'string' &&
            Array.isArray(h.matches) && h.matches.every(isMatch)));
}

/** 阅读页链接：引擎给的是绝对地址（站点可能不同），只取路径＋查询串，留在本站 */
export function hitReaderHref(hit: Pick<FulltextHit, 'url' | 'book_id' | 'chapter'> & { snippet?: string }): string {
    if (hit.url) {
        try {
            const u = new URL(hit.url, 'https://x.invalid');
            if (u.pathname.startsWith('/read/')) {
                // 同章多处同样字句时，阅读页靠命中前的几个字认准是哪一处（ftc）
                const ctx = u.searchParams.has('ft') && hit.snippet ? snippetContextBefore(hit.snippet) : '';
                if (ctx) u.searchParams.set('ftc', ctx);
                return `${u.pathname}${u.search}`;
            }
        } catch { /* 落到下面 */ }
    }
    return `/read/${encodeURIComponent(hit.book_id)}/${encodeURIComponent(hit.chapter)}`;
}

export async function fetchFulltext(
    p: FulltextParams,
    opts: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal; base?: string } = {},
): Promise<FulltextResult> {
    const f = opts.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    if (!f) return { ok: false, kind: 'offline' };
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, opts.timeoutMs ?? FULLTEXT_TIMEOUT_MS);
    opts.signal?.addEventListener('abort', () => ctrl.abort());
    try {
        const started = Date.now();
        const total = opts.timeoutMs ?? FULLTEXT_TIMEOUT_MS;
        const get = () => fetchWithEdgeFallback(buildFulltextUrl(p, opts.base), { signal: ctrl.signal, headers: { Accept: 'application/json' } }, { fetchImpl: f, primaryTimeoutMs: FULLTEXT_PRIMARY_TIMEOUT_MS });
        let res = await get();
        if (res.status === 504 && total - (Date.now() - started) >= RETRY_504_MIN_LEFT_MS) res = await get();
        let body: any = null;
        const readBody = async () => { try { body = await res.json(); } catch { body = null; } return body; };
        if (res.status === 400) {
            await readBody();
            const message = body && typeof body.message === 'string' ? body.message : undefined;
            return { ok: false, kind: 'bad_query', status: 400, ...(message ? { message } : {}) };
        }
        if (res.status === 429) {
            const raw = res.headers?.get?.('Retry-After');
            const ra = raw ? Number(raw) : NaN;
            return { ok: false, kind: 'rate_limited', status: 429, retryAfterSec: Number.isFinite(ra) && ra >= 0 ? ra : null };
        }
        if (res.status === 503) {
            await readBody();
            return body?.error === 'disabled' ? { ok: false, kind: 'disabled', status: 503 } : { ok: false, kind: 'unavailable', status: 503 };
        }
        if (res.status === 504) return { ok: false, kind: 'timeout', status: 504 };
        if (!res.ok) return { ok: false, kind: 'bad_response', status: res.status };
        await readBody();
        body = wrapFlat(body);
        return isFulltextResponse(body) ? { ok: true, data: body } : { ok: false, kind: 'bad_response', status: res.status };
    } catch {
        if (timedOut) return { ok: false, kind: 'timeout' };
        return { ok: false, kind: 'offline' };
    } finally {
        clearTimeout(timer);
    }
}

export interface FulltextStatus {
    enabled: boolean;
    reason?: string;
}

export const FULLTEXT_STATUS_TIMEOUT_MS = 5000;

/**
 * 开关文件的公开地址（数据域名，缓存层／COS 直出，不进边缘函数）。
 * 12-27：首页、阅读首页每次打开都 GET /api/fulltext?op=status，每个读者一次函数调用；改成直接读开关文件（边缘函数读的也是它）。
 * 与函数的区别：函数还要求配了搜索机地址才报开；这里只看开关文件，搜索机没配时 /api/fulltext 仍回 503，搜索页照旧提示不可用。
 */
export const FULLTEXT_SWITCH_URL = `${DATA_ORIGIN}/fulltext/switch.json`;

/**
 * 运行时开关：读开关文件 `FULLTEXT_SWITCH_URL`（`{ enabled, reason? }`）；`opts.base` 给了就走旧口径 `<base>?op=status`（边缘函数）。
 * 任何失败（网络错、超时、非 200、形状不对）都当关：宁可不显示入口，也别挂着坏的。
 */
export async function fetchFulltextStatus(
    opts: { fetchImpl?: typeof fetch; timeoutMs?: number; base?: string } = {},
): Promise<FulltextStatus> {
    const f = opts.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    if (!f) return { enabled: false };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? FULLTEXT_STATUS_TIMEOUT_MS);
    try {
        const res = await f(opts.base ? `${opts.base}?op=status` : FULLTEXT_SWITCH_URL, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        if (!res.ok) return { enabled: false };
        const j: unknown = await res.json();
        if (!j || typeof j !== 'object' || (j as { enabled?: unknown }).enabled !== true) {
            const reason = j && typeof j === 'object' && typeof (j as { reason?: unknown }).reason === 'string' ? (j as { reason: string }).reason : undefined;
            return reason ? { enabled: false, reason } : { enabled: false };
        }
        return { enabled: true };
    } catch {
        return { enabled: false };
    } finally {
        clearTimeout(timer);
    }
}
