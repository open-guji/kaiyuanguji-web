// 貢獻榜客戶端（12-31）。設計見 docs/會員貢獻度與排行榜-設計.md §7.1「邊緣調用護栏」。
//
//   榜單：瀏覽器直接向數據域 Worker 取 GET /v1/web/contrib/board（公開、只讀、CORS 限本站、Worker 端緩存），**不經 EdgeOne 函數**；
//         只有討論區的「貢獻榜」頁與書內討論頁會取，sessionStorage 緩存 15 分鐘。
//   我的名次：/api/contrib-me（邊緣函數）。只有 ① 有登錄提示 kyg_in ② 在賬號頁（自動一次）或點「看我的名次」才會調用；
//         sessionStorage 緩存 5 分鐘。匿名讀者與爬蟲沒有 kyg_in，永遠不會調到。
//
// 護栏測試（__tests__/contrib-guard.test.ts）：這個文件只許被白名單裏的組件引用，頁眉、佈局、首頁、閱讀頁、條目頁都不許碰。
import { EV_URL } from './ev-beacon';
import { hasLoginHint } from './member-hint';

export const ME_API = '/api/contrib-me';
const WORKER_ORIGIN = (() => { try { return EV_URL ? new URL(EV_URL).origin : 'https://data.open-guji.com'; } catch { return 'https://data.open-guji.com'; } })();
const BOARD_TTL_MS = 15 * 60_000;
const ME_TTL_MS = 5 * 60_000;

export interface BoardKind { id: string; label: string; points: number }
export interface BoardRow { rank: number; name: string; points: number; by_kind: Record<string, number> }
export interface Board { kinds: BoardKind[]; rows: BoardRow[]; generatedAt: number | null }
export type BoardScope = { scope: 'total' } | { scope: 'month' } | { scope: 'book'; book: string };

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');

export function parseBoard(raw: unknown): Board | null {
    const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    if (!o || !Array.isArray(o.rows) || !Array.isArray(o.kinds)) return null;
    const kinds = o.kinds.flatMap((k): BoardKind[] => {
        const r = k && typeof k === 'object' ? k as Record<string, unknown> : null;
        return r && typeof r.id === 'string' ? [{ id: r.id.slice(0, 40), label: str(r.label, 20) || r.id.slice(0, 20), points: num(r.points) }] : [];
    });
    const rows = o.rows.flatMap((x): BoardRow[] => {
        const r = x && typeof x === 'object' ? x as Record<string, unknown> : null;
        if (!r) return [];
        const bk: Record<string, number> = {};
        if (r.by_kind && typeof r.by_kind === 'object') for (const [k, v] of Object.entries(r.by_kind as Record<string, unknown>)) bk[k] = num(v);
        return [{ rank: num(r.rank), name: str(r.name, 40), points: num(r.points), by_kind: bk }];
    });
    return { kinds, rows, generatedAt: typeof o.generated_at === 'number' ? o.generated_at : null };
}

export function boardUrl(s: BoardScope): string {
    const q = s.scope === 'book' ? `scope=book&book=${encodeURIComponent(s.book)}` : `scope=${s.scope}`;
    return `${WORKER_ORIGIN}/v1/web/contrib/board?${q}`;
}

// ---- sessionStorage 緩存 ----
function cacheGet<T>(key: string, ttl: number, now = Date.now()): T | null {
    try {
        const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(key);
        if (!raw) return null;
        const j = JSON.parse(raw) as { t?: number; v?: T };
        return typeof j.t === 'number' && now - j.t < ttl && j.v !== undefined ? j.v : null;
    } catch { return null; }
}
function cachePut(key: string, v: unknown, now = Date.now()) {
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, JSON.stringify({ t: now, v })); } catch { /* 存不下就算了 */ }
}

const inflight = new Map<string, Promise<Board | null>>();

/** 取榜單；15 分鐘內同一榜不重取。失敗返回 null */
export function fetchBoard(s: BoardScope, fetchImpl: typeof fetch = fetch, retryMs = 1500): Promise<Board | null> {
    const key = `kyg:contrib:board:${s.scope}${s.scope === 'book' ? `:${s.book}` : ''}`;
    const hit = cacheGet<Board>(key, BOARD_TTL_MS);
    if (hit) return Promise.resolve(hit);
    const cur = inflight.get(key);
    if (cur) return cur;
    // 數據庫偶爾繁忙（503）：失敗了隔 1.5 秒再取一次；仍失敗才顯示「暫時讀不到」
    const once = () => fetchImpl(boardUrl(s), { credentials: 'omit' })
        .then(async (r) => (r.ok ? parseBoard(await r.json().catch(() => null)) : null))
        .catch(() => null);
    const p = once()
        .then((b) => b ?? new Promise<Board | null>((resolve) => setTimeout(() => { void once().then(resolve); }, retryMs)))
        .then((b) => { if (b) cachePut(key, b); return b; })
        .finally(() => { inflight.delete(key); });
    inflight.set(key, p);
    return p;
}

// ---- 我的貢獻 ----
export interface MyScore { points: number; rank: number | null; byKind: Record<string, number> }
export interface MyContrib {
    hidden: boolean; kinds: BoardKind[]; all: MyScore; month: MyScore & { period: string }; book?: MyScore & { id: string };
    recent: { kind: string; points: number; book: string | null; ts: number }[];
}
const score = (v: unknown): MyScore => {
    const o = v && typeof v === 'object' ? v as Record<string, unknown> : {};
    const bk: Record<string, number> = {};
    if (o.by_kind && typeof o.by_kind === 'object') for (const [k, n] of Object.entries(o.by_kind as Record<string, unknown>)) bk[k] = num(n);
    return { points: num(o.points), rank: typeof o.rank === 'number' ? o.rank : null, byKind: bk };
};
export function parseMe(raw: unknown): MyContrib | null {
    const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    if (!o || o.success !== true) return null;
    const kinds = parseBoard({ rows: [], kinds: o.kinds })?.kinds ?? [];
    const month = o.month && typeof o.month === 'object' ? o.month as Record<string, unknown> : {};
    const book = o.book && typeof o.book === 'object' ? o.book as Record<string, unknown> : null;
    const recent = Array.isArray(o.recent) ? o.recent.flatMap((x) => {
        const r = x && typeof x === 'object' ? x as Record<string, unknown> : null;
        return r && typeof r.kind === 'string' ? [{ kind: r.kind.slice(0, 40), points: num(r.points), book: typeof r.book === 'string' ? r.book.slice(0, 40) : null, ts: num(r.ts) }] : [];
    }) : [];
    return { hidden: o.hidden === true, kinds, all: score(o.all), month: { ...score(month), period: str(month.period, 7) }, ...(book ? { book: { ...score(book), id: str(book.id, 40) } } : {}), recent };
}

export type MeResult = { ok: true; me: MyContrib } | { ok: false; reason: 'anon' | 'busy' | 'error' };

/**
 * 取我的貢獻。沒有登錄提示（kyg_in）直接返回 anon，**不發請求**（頁眉核實身份得 401 時會清掉 kyg_in，之後點按鈕也不再發請求）；5 分鐘內同一份不重取（force 例外：切換顯示後要刷新）。
 * 只許在賬號頁（自動一次）和「看我的名次」按鈕的點擊裏調用。
 */
export async function fetchMe(book = '', opts: { force?: boolean; fetchImpl?: typeof fetch } = {}): Promise<MeResult> {
    if (!hasLoginHint()) return { ok: false, reason: 'anon' };
    const key = `kyg:contrib:me:${book}`;
    if (!opts.force) { const hit = cacheGet<MyContrib>(key, ME_TTL_MS); if (hit) return { ok: true, me: hit }; }
    try {
        const r = await (opts.fetchImpl ?? fetch)(`${ME_API}${book ? `?book=${encodeURIComponent(book)}` : ''}`, { credentials: 'include', cache: 'no-store' });
        if (r.status === 401) return { ok: false, reason: 'anon' };
        if (r.status === 429) return { ok: false, reason: 'busy' };
        const me = r.ok ? parseMe(await r.json().catch(() => null)) : null;
        if (!me) return { ok: false, reason: 'error' };
        cachePut(key, me);
        return { ok: true, me };
    } catch { return { ok: false, reason: 'error' }; }
}

/** 切換「在貢獻榜上顯示我」；成功後清掉本地緩存 */
export async function setHidden(hidden: boolean, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    try {
        const r = await fetchImpl(ME_API, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hidden }) });
        if (!r.ok) return false;
        try { if (typeof sessionStorage !== 'undefined') for (const k of Object.keys(sessionStorage)) if (k.startsWith('kyg:contrib:')) sessionStorage.removeItem(k); } catch { /* 不影響 */ }
        return true;
    } catch { return false; }
}
