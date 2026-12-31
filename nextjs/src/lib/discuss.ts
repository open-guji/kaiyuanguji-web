// 討論區（反饋與校對合並，12-10）：/api/discuss 的類型、解析與頁面狀態（URL 查詢串）。
import { parseCands, type CandsField } from './proofing';
import { parseReason, reasonSpec } from './pendingReasons';

export type DiscussSrc = 'all' | 'machine' | 'ai' | 'reader';
export type DiscussState = 'open' | 'done' | 'all';
export const DISCUSS_SRC: { id: DiscussSrc; label: string }[] = [
    { id: 'all', label: '全部' }, { id: 'machine', label: '機器待審' }, { id: 'ai', label: 'AI 自檢' }, { id: 'reader', label: '讀者提出' },
];
export const PAGE_SIZE = 30;

export interface DiscussItem {
    id: string; ver: number; vol: string; cell: string; u?: number; state: string; src: string; reason?: string; at?: string;
    /** 卡片裏要顯示的字段（已解析） */
    /** 條目下的討論（Worker 只在有人表態或回覆時帶） */
    th?: { agree: number; disagree: number; replies: { name: string; text: string; ts: number }[] };
    c: string; cands?: CandsField; /** 沒有 cands/1 的老條目：由參校字、AI、上下文、字形庫、相似字拼出的候選（點選按「相似字」記，不記名次） */ derived?: boolean; note?: string; reasonLabel: string; reasonHint: string; source: DiscussSrc;
}
export interface DiscussList {
    total: number; offset: number; items: DiscussItem[];
    facets: { src: Record<string, number>; cat: Record<string, number>; vol: Record<string, number> };
}
export interface BookRow { book: string; open: number; done: number; reader: number; last?: string }

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const counts = (v: unknown): Record<string, number> => {
    const o = obj(v); const out: Record<string, number> = {};
    if (o) for (const [k, n] of Object.entries(o)) if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
    return out;
};

export function sourceOf(src: string, reason?: string): DiscussSrc {
    if (src.startsWith('human:reader')) return 'reader';
    return reason === 'vision_flagged' ? 'ai' : 'machine';
}

/** 「第 p 頁 c 列 s 字」；認不出就原樣給 */
export function whereOf(cell: string): string {
    const m = /^(\d+):(\d+):(\d+)/.exec(cell);
    return m ? `第 ${m[1]} 頁 ${m[2]} 列 ${m[3]} 字` : cell;
}

const candsOf = (doc: Record<string, unknown>): { cands?: CandsField; derived?: boolean } => {
    const real = parseCands(doc.cands);
    if (real) return { cands: real };
    const d = deriveCands(doc);
    return d ? { cands: d, derived: true } : {};
};
const thOf = (v: unknown): Pick<DiscussItem, 'th'> => {
    const o = obj(v);
    if (!o) return {};
    const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
    const replies = (Array.isArray(o.replies) ? o.replies : []).flatMap((r) => {
        const x = obj(r);
        return x && typeof x.name === 'string' && typeof x.text === 'string' ? [{ name: x.name, text: x.text, ts: n(x.ts) }] : [];
    });
    return { th: { agree: n(o.agree), disagree: n(o.disagree), replies } };
};
const one = (v: unknown): string => (typeof v === 'string' && [...v].length === 1 ? v : '');
/** 老條目沒有 cands/1：按「參校 → AI → 上下文 → 字形庫前三 → 相似字前三」拼候選，同字合併來源 */
export function deriveCands(doc: Record<string, unknown>): CandsField | undefined {
    const by = new Map<string, Set<string>>();
    const add = (c: string, k: string) => { if (c) (by.get(c) ?? by.set(c, new Set()).get(c)!).add(k); };
    add(one(obj(doc.ref)?.c), 'ref');
    add(one(obj(doc.ai)?.c), 'ai');
    add(one(obj(doc.ctx)?.c), 'ctx');
    for (const x of (Array.isArray(doc.lib_top) ? doc.lib_top : []).slice(0, 3)) add(one(obj(x)?.c), 'lib');
    for (const x of (Array.isArray(doc.alt) ? doc.alt : []).slice(0, 3)) add(one(obj(x)?.c), 'b');
    if (!by.size) return undefined;
    const list = [...by].slice(0, 8).map(([c, k]) => ({ c, src: [...k] }));
    return { top: list.length, list };
}

export function parseDiscuss(raw: unknown): DiscussList | null {
    const o = obj(raw);
    if (!o || o.success === false || !Array.isArray(o.items)) return null;
    const items: DiscussItem[] = [];
    for (const x of o.items) {
        const it = obj(x);
        if (!it || typeof it.id !== 'string' || typeof it.vol !== 'string' || typeof it.cell !== 'string') continue;
        const doc = obj(it.doc) ?? {};
        const reason = typeof it.reason === 'string' ? it.reason : undefined;
        const spec = reasonSpec(reason ?? doc.pending_reason);
        const src = typeof it.src === 'string' ? it.src : '';
        items.push({
            id: it.id, ver: typeof it.ver === 'number' ? it.ver : 1, vol: it.vol, cell: it.cell,
            ...(typeof it.u === 'number' ? { u: it.u } : {}), state: typeof it.state === 'string' ? it.state : 'open', src, reason,
            ...(typeof it.at === 'string' ? { at: it.at } : {}),
            c: typeof doc.c === 'string' ? doc.c : '', ...candsOf(doc),
            ...(typeof doc.note === 'string' && doc.note ? { note: doc.note.slice(0, 300) } : {}),
            ...thOf(it.th),
            reasonLabel: spec.label, reasonHint: spec.hint, source: sourceOf(src, reason),
        });
    }
    const f = obj(o.facets) ?? {};
    return { total: typeof o.total === 'number' ? o.total : items.length, offset: typeof o.offset === 'number' ? o.offset : 0, items, facets: { src: counts(f.src), cat: counts(f.cat), vol: counts(f.vol) } };
}

export function parseBooks(raw: unknown): BookRow[] {
    const o = obj(raw);
    const list = o && Array.isArray(o.books) ? o.books : [];
    const out: BookRow[] = [];
    for (const x of list) {
        const b = obj(x);
        if (!b || typeof b.book !== 'string') continue;
        const n = (k: string) => (typeof b[k] === 'number' ? b[k] as number : 0);
        out.push({ book: b.book, open: n('open'), done: n('done'), reader: n('reader'), ...(typeof b.last === 'string' ? { last: b.last } : {}) });
    }
    return out;
}

/** 去掉前導 0 的冊號，與 Worker 分面裏的寫法對齊（`004` → `4`） */
export const volKey = (vol: string) => vol.toLowerCase().replace(/^vol/, '').replace(/^0+(?=.)/, '');

export type DiscussTab = 'char' | 'text' | 'meta';
export const DISCUSS_TABS: { id: DiscussTab; label: string }[] = [{ id: 'char', label: '判字' }, { id: 'text', label: '文本討論' }, { id: 'meta', label: '元數據討論' }];
export interface DiscussQuery { book: string; vol: string; src: DiscussSrc; cat: string; q: string; state: DiscussState; /** 書內三個類別：判字（待審的字）、文本討論（讀者意見）、元數據討論；缺省判字 */ tab: DiscussTab; board: string }
export function queryFromParams(p: URLSearchParams | null): DiscussQuery {
    const g = (k: string) => p?.get(k) ?? '';
    const src = g('src'); const st = g('state');
    return {
        book: /^[0-9a-z]{4,24}$/.test(g('book')) ? g('book') : '', vol: /^[A-Za-z0-9._-]{1,16}$/.test(g('vol')) ? g('vol') : '',
        src: (['machine', 'ai', 'reader'] as string[]).includes(src) ? src as DiscussSrc : 'all',
        cat: /^[a-z_]{1,40}$/.test(g('cat')) ? g('cat') : '', q: g('q').slice(0, 40), state: st === 'done' || st === 'all' ? st : 'open', tab: g('tab') === 'meta' ? 'meta' : g('tab') === 'text' ? 'text' : 'char',
        // 板塊 id 見 lib/discuss-boards；舊的 board=all／board=1（全部板塊）已取消，落到討論區首頁
        board: ['suggestion', 'bug', 'resource', 'other', 'history', 'rank'].includes(g('board')) ? g('board') : '',
    };
}
export function queryToSearch(q: DiscussQuery): string {
    const p = new URLSearchParams();
    if (q.book) p.set('book', q.book);
    if (q.vol) p.set('vol', q.vol);
    if (q.src !== 'all') p.set('src', q.src);
    if (q.cat) p.set('cat', q.cat);
    if (q.q) p.set('q', q.q);
    if (q.state !== 'open') p.set('state', q.state);
    if (q.tab !== 'char') p.set('tab', q.tab);
    if (q.board) p.set('board', q.board);
    return p.toString();
}
export const apiSearch = (q: DiscussQuery, offset: number) => {
    const p = new URLSearchParams(queryToSearch(q));
    p.delete('tab');
    if (!q.vol) p.delete('vol');
    p.set('limit', String(PAGE_SIZE));
    if (offset) p.set('offset', String(offset));
    return p.toString();
};
export const catLabel = (cat: string) => reasonSpec(parseReason(cat)).label;
