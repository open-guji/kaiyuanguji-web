/**
 * 整册读者意见（GUJI-597 反馈设计第四节）：先读 /api/fixes（边缘函数直读中心库收件箱，刚提的马上看到），
 * 取不到再退回 COS 上的公开清单 proof/fixes/<书>.json（每日 proofing-sync 从中心库发布，当天新提的次日才有）。
 * 两边形状相同，都由 edge-functions/api/fixes.js 的 toPublicFix 生成。
 */
import { getAid } from '@/lib/aid';
import { DATA_ORIGIN } from '@/lib/hosts';
import { isU } from '@/lib/cell-u';

// 不引 lib/proofing、lib/charfix：它们带着 book-index-ui，这页只是个列表，别拖大。下面几个常量与它们同口径
const PROOF_BASE = process.env.NEXT_PUBLIC_PROOF_SPRITE_BASE || `${DATA_ORIGIN}/proof`; // ＝lib/proofing PROOF_BASE
const CELL_RE = /^\d{1,6}:\d{1,7}:-?\d{1,4}(?:[ab]{1,2})?(?:\.[1-9])?$/; // ＝lib/charfix CELL_RE（含抬头字的 -1 格）
/** ＝lib/charfix SPAN_SUBS（接口 edge-functions/api/charfix.js 同序） */
export const SPAN_SUBS = ['wrong', 'missing', 'extra', 'order', 'punct', 'para', 'heading', 'note', 'entity', 'other'] as const;
export type SpanSub = (typeof SPAN_SUBS)[number];

export type FixKind = 'char' | 'span' | 'entity';

export interface PublicFix {
    kind: FixKind;
    /** 起始格位 */
    at: string;
    /** 末格位（一段、专名） */
    end?: string;
    /** 一段的类别 */
    sub?: SpanSub;
    /** 原文（改字的原字、一段的原文、专名原文） */
    old?: string;
    /** 建议（改字的新字、一段的应作） */
    new?: string;
    /** 改字：读者说这格是图形、不是字（GUJI-737 图片格；new 此时是 □） */
    fig?: boolean;
    /** 图形说明（fig 时可有） */
    alt?: string;
    note?: string;
    /** 文本版本（改字、一段） */
    tv?: string;
    /** 标点线版本（标点、分段类的一段意见；2026-12-04 起） */
    pv?: string;
    /** 来源的 6 位指纹：只用来数「几个人提的」 */
    who: string;
    /** 提出者的会员号（紧凑 8 位）；匿名读者没有。2026-12-31 起 /api/fixes 与每日清单带 */
    by?: string;
    /** 提出者的会员昵称（服务端返回时优先显示） */
    byName?: string;
    ts?: number;
    /** 字格永久编号（guji-char v0.6）：首格 u、末格 ue（一段、专名）；老意见没有 */
    u?: number;
    ue?: number;
}

/** 同一处（同类、同起止、同类别）的意见并成一组 */
export interface FixGroup {
    key: string;
    kind: FixKind;
    at: string;
    end?: string;
    sub?: SpanSub;
    old?: string;
    items: PublicFix[];
    /** 提的人数（按 who 去重） */
    people: number;
    /** 提出者的会员号（去重，按先后）；匿名读者不在其中，计入 anon */
    members: string[];
    /** 匿名读者人数（按 who 去重，不含已列出会员号的） */
    anon: number;
    /** 最近一条的时间 */
    latest: number;
    /** 讨论用的 target：`<kind>~<首格>~<末格>~<类别>`（与 /api/thread、proofing-sync 同口径） */
    target: string;
    /** 组里有意见带了字格永久编号就取来做链接（`?u=`）；都没有为空 */
    u?: number;
    ue?: number;
}

/** 整理组对一处意见的处理结果：已确认（最终状态，已落书文不可退回）、未采纳（可退回讨论中）、讨论中 */
export type FixState = 'confirmed' | 'rejected' | 'discussing';
export const FIX_STATES: readonly FixState[] = ['confirmed', 'rejected', 'discussing'];
const normalizeState = (v: unknown): FixState | undefined => (v === 'adopted' ? 'confirmed' : FIX_STATES.find((x) => x === v));

export interface FixThread {
    agree: number;
    disagree: number;
    replies: { name: string; text: string; ts?: number; team?: boolean }[];
    status?: { state: FixState; version?: string; reason?: string; ts?: number };
}

export const EMPTY_THREAD: FixThread = { agree: 0, disagree: 0, replies: [] };

/** 公开清单里本册的讨论：target → {同意数、有不同看法数、回复} */
export function parsePublicThreads(raw: unknown, vol: string): Map<string, FixThread> {
    const out = new Map<string, FixThread>();
    const t = asObj(asObj(asObj(raw)?.threads)?.[vol]);
    if (!t) return out;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
    for (const [target, v] of Object.entries(t)) {
        const o = asObj(v);
        if (!o) continue;
        const replies = Array.isArray(o.replies) ? o.replies.map(asObj).filter((r): r is Record<string, unknown> => !!r && typeof r.text === 'string' && !!r.text)
            .map((r) => ({ name: typeof r.name === 'string' ? r.name : '', text: r.text as string, ...(typeof r.ts === 'number' ? { ts: r.ts } : {}), ...(r.team === true ? { team: true } : {}) })) : [];
        const st = asObj(o.status);
        const state = normalizeState(st?.state);
        const status = st && state ? { state, ...(str(st.version) ? { version: str(st.version) } : {}), ...(str(st.reason) ? { reason: str(st.reason) } : {}), ...(typeof st.ts === 'number' ? { ts: st.ts } : {}) } : undefined;
        out.set(target, { agree: n(o.agree), disagree: n(o.disagree), replies, ...(status ? { status } : {}) });
    }
    return out;
}

const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function parseFix(raw: unknown): PublicFix | null {
    const o = asObj(raw);
    if (!o) return null;
    const kind = o.kind;
    if (kind !== 'char' && kind !== 'span' && kind !== 'entity') return null;
    const at = str(o.at);
    if (!at || !CELL_RE.test(at)) return null;
    const end = str(o.end);
    const sub = SPAN_SUBS.includes(o.sub as SpanSub) ? (o.sub as SpanSub) : undefined;
    return {
        kind, at,
        ...(end && CELL_RE.test(end) ? { end } : {}),
        ...(kind === 'span' ? { sub: sub ?? 'other' } : {}),
        old: str(o.old), new: str(o.new), note: str(o.note), tv: str(o.tv),
        ...(kind === 'span' && str(o.pv) ? { pv: str(o.pv) } : {}),
        ...(kind === 'char' && o.fig ? { fig: true, ...(str(o.alt) ? { alt: str(o.alt) } : {}) } : {}),
        who: str(o.who) ?? '',
        ...(MEMBER_CODE.test(str(o.by) ?? '') ? { by: str(o.by) } : {}),
        ...(str(o.byName) ? { byName: str(o.byName) } : {}),
        ts: typeof o.ts === 'number' && Number.isFinite(o.ts) ? o.ts : undefined,
        ...(isU(o.u) ? { u: o.u } : {}),
        ...(kind !== 'char' && isU(o.ue) ? { ue: o.ue } : {}),
    };
}

/** 会员号：8 位 Crockford base32（与边缘 normalizeMemberCode 同字符集） */
const MEMBER_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
/** 会员号给人看：KPMP-K8HK */
export const showMemberCode = (c: string): string => `${c.slice(0, 4)}-${c.slice(4)}`;

/** 从接口回包读出可选的昵称表（{ [会员号]: 昵称 }） */
export function parseNicknames(raw: unknown): Record<string, string> {
    const o = asObj(asObj(raw)?.nicknames);
    if (!o) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(o)) {
        if (MEMBER_CODE.test(k) && typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
}

/** 「xx 提出」：有昵称优先显示昵称，否则显示会员号；多人写「xx 等 N 人提出」，匿名写「匿名讀者提出」 */
export function proposedBy(g: Pick<FixGroup, 'members' | 'anon'> & { items?: PublicFix[] }, nicknames?: Record<string, string>): string {
    const total = g.members.length + g.anon;
    if (!g.members.length) return total > 1 ? `${total} 位匿名讀者提出` : '匿名讀者提出';
    const code = g.members[0];
    const fromItem = g.items?.find((x) => x.by === code && x.byName)?.byName;
    const first = nicknames?.[code] || fromItem || showMemberCode(code);
    return total === 1 ? `${first} 提出` : `${first} 等 ${total} 人提出`;
}

/**
 * 意见备注开头若是机器批注 `[batch=… | source=… | level=…]`，拆成正文与批注：
 * 批注不进卡片正文，只在「显示详细信息」里看。不是这个形状就原样当正文。
 */
export function splitNoteMeta(note: string): { body: string; meta: { key: string; value: string }[] } {
    const m = /^\s*\[((?:[A-Za-z_][\w-]*=[^\]|]*)(?:\|\s*[A-Za-z_][\w-]*=[^\]|]*)*)\]\s*/.exec(note);
    if (!m) return { body: note, meta: [] };
    const meta = m[1].split('|').map((kv) => { const i = kv.indexOf('='); return { key: kv.slice(0, i).trim(), value: kv.slice(i + 1).trim() }; });
    return { body: note.slice(m[0].length), meta };
}

/** 公开清单原文 → 本册条目；形状不对的条目丢掉 */
export function parsePublicFixes(raw: unknown, vol: string): PublicFix[] {
    const list = asObj(asObj(raw)?.volumes)?.[vol];
    if (!Array.isArray(list)) return [];
    return list.map(parseFix).filter((x): x is PublicFix => x !== null);
}

/** 格位 页:列:格[ab] 按数值排，同格 a 在 b 前 */
export function cellCompare(a: string, b: string): number {
    const pa = a.match(/^(\d+):(\d+):(-?\d+)([ab]{0,2})(?:\.([1-9]))?$/);
    const pb = b.match(/^(\d+):(\d+):(-?\d+)([ab]{0,2})(?:\.([1-9]))?$/);
    if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
    for (let i = 1; i <= 3; i++) {
        const d = Number(pa[i]) - Number(pb[i]);
        if (d) return d;
    }
    if (pa[4] !== pb[4]) return pa[4] < pb[4] ? -1 : 1;
    return Number(pa[5] ?? 0) - Number(pb[5] ?? 0);   // 同格号：整格在前，叠格按 .1、.2 自上而下
}

/** 按处并组，组按格位排；组内按时间排 */
export function groupFixes(fixes: PublicFix[]): FixGroup[] {
    const map = new Map<string, FixGroup>();
    for (const f of fixes) {
        const key = `${f.kind}|${f.at}|${f.end ?? ''}|${f.sub ?? ''}`;
        let g = map.get(key);
        if (!g) {
            const end = f.kind === 'char' ? '' : f.end ?? '';
            const target = `${f.kind}~${f.at}~${end}~${f.kind === 'span' ? f.sub ?? '' : ''}`;
            g = { key, kind: f.kind, at: f.at, ...(f.end ? { end: f.end } : {}), ...(f.sub ? { sub: f.sub } : {}), old: f.old, items: [], people: 0, members: [], anon: 0, latest: 0, target };
            map.set(key, g);
        }
        g.items.push(f);
    }
    const groups = [...map.values()];
    for (const g of groups) {
        g.items.sort((x, y) => (x.ts ?? 0) - (y.ts ?? 0));
        g.people = new Set(g.items.map((x) => x.who)).size;
        g.members = [...new Set(g.items.flatMap((x) => (x.by ? [x.by] : [])))];
        g.anon = new Set(g.items.filter((x) => !x.by).map((x) => x.who)).size;
        g.latest = Math.max(0, ...g.items.map((x) => x.ts ?? 0));
        // 链接用最近一条带 u 的意见（同一处的意见格位相同，u 也应相同）
        const withU = [...g.items].reverse().find((x) => x.u !== undefined);
        if (withU) { g.u = withU.u; if (withU.ue !== undefined) g.ue = withU.ue; }
    }
    return groups.sort((x, y) => cellCompare(x.at, y.at) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;
export const isFixBook = (b: string) => RE_BOOK.test(b);
export const isFixVol = (v: string) => RE_VOL.test(v);

/** 取一部书的公开清单；书号不合法、取不到给 null（与「没有意见」区分开：null＝没取到） */
export async function loadPublicFixes(book: string, fetchImpl: typeof fetch = fetch, base = PROOF_BASE): Promise<unknown | null> {
    if (!RE_BOOK.test(book)) return null;
    try {
        const res = await fetchImpl(`${base}/fixes/${book}.json`);
        if (res.status === 404) return { book, volumes: {} };
        return res.ok ? await res.json() : null;
    } catch {
        return null;
    }
}

export const FIXES_API = '/api/fixes';

/** 实时清单：/api/fixes 直读收件箱。取不到（静态环境没有这个函数、网络错）给 null */
export async function loadLiveFixes(book: string, vol: string, fetchImpl: typeof fetch = fetch): Promise<unknown | null> {
    if (!RE_BOOK.test(book) || !RE_VOL.test(vol)) return null;
    try {
        const res = await fetchImpl(`${FIXES_API}?book=${encodeURIComponent(book)}&volume=${encodeURIComponent(vol)}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const body = await res.json();
        return asObj(body)?.success === true && asObj(asObj(body)?.volumes) ? body : null;
    } catch {
        return null;
    }
}

/** 整书实时清单：/api/fixes?book=… 直读收件箱。取不到给 null */
export async function loadLiveBookFixes(book: string, fetchImpl: typeof fetch = fetch): Promise<unknown | null> {
    if (!RE_BOOK.test(book)) return null;
    try {
        const res = await fetchImpl(`${FIXES_API}?book=${encodeURIComponent(book)}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const body = await res.json();
        return asObj(body)?.success === true && asObj(asObj(body)?.volumes) ? body : null;
    } catch {
        return null;
    }
}

/** 单册：先实时、后兜底；两边都没取到才是 null */
export async function loadFixes(book: string, vol: string, fetchImpl: typeof fetch = fetch): Promise<unknown | null> {
    return (await loadLiveFixes(book, vol, fetchImpl)) ?? (await loadPublicFixes(book, fetchImpl));
}

/** 整书：先实时、后兜底；两边都没取到才是 null */
export async function loadBookFixes(book: string, fetchImpl: typeof fetch = fetch): Promise<unknown | null> {
    return (await loadLiveBookFixes(book, fetchImpl)) ?? (await loadPublicFixes(book, fetchImpl));
}

export const THREAD_API = '/api/thread';
export const REPLY_MAX = 500;
export const NAME_MAX = 20;
export type Stance = 'agree' | 'disagree' | 'reply';

/** 对一处意见表态或回复；失败返回错误文案（接口给的，或按状态码），成功 null。不抛 */
export async function submitThread(
    d: { book: string; volume: string; target: string; stance: Stance; name?: string; text?: string },
    msgs: { rate: string; failed: (status: number) => string; network: string },
    fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
    try {
        const res = await fetchImpl(THREAD_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                book_id: d.book, volume: d.volume, target: d.target, stance: d.stance,
                ...(d.stance === 'reply' ? { name: d.name, text: d.text } : {}),
                aid: getAid(),
            }),
        });
        let out: { success?: boolean; error?: string } | null = null;
        try { out = await res.json(); } catch { /* 非 JSON */ }
        if (res.ok && out?.success !== false) return null;
        if (res.status === 429) return msgs.rate;
        return out?.error || msgs.failed(res.status);
    } catch {
        return msgs.network;
    }
}
