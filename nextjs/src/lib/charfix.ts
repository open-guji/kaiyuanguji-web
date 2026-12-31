/**
 * 阅读页「改字」（GUJI-561）、「这段有问题」、「专名有误」与「编辑正文」：算专名命中、提交到 /api/charfix。
 * 全链路见 docs/读者反馈.md。格位就是 char.json 的格位 a（阅读器插件接口给出），有 u 一并带上。
 * old_char 一律取 char.json 里该格的原字（不取显示的字：阅读页有繁简切换，显示的字可能是转换后的）。
 */
import { getAid } from '@/lib/proofing';
import { getSiteT, type SiteT } from '@/i18n/translate';
import { isU, uField, uPairFields } from '@/lib/cell-u';
import type { EditItem } from '@/lib/text-edit';
import { announceAward, awardPoints } from './contrib-award';

export const CHARFIX_API = '/api/charfix';

export const CELL_RE = /^\d{1,6}:\d{1,7}:-?\d{1,4}(?:[ab]{1,2})?(?:\.[1-9])?$/; // .n 是叠格后缀（char v0.8，圈十五＝.1 十、.2 五） // 含抬头字的 -1 格
/** 与接口同口径的版本号（text_version／entity_version）；对不上就当没有 */
export const VERSION_RE = /^[A-Za-z0-9._-]{1,16}$/;
const ENTITY_ID_RE = /^e\d{1,8}$/;
const TEXT_MAX = 200;
export const NOTE_MAX = 500;
// 与 edge-functions/api/charfix.js 同口径：单字（含扩展区）或 {{组字式}}
const COMPOSED_RE = /^\{\{[^{}\s\p{Cc}\p{Cf}]{1,30}\}\}$/u;

export const BASIS_MAX = 500;

export function isSingleChar(v: unknown): v is string {
    return typeof v === 'string' && Array.from(v).length === 1 && !/[\p{Cc}\p{Cf}\p{Z}]/u.test(v);
}

export function isNewChar(v: unknown): v is string {
    return typeof v === 'string' && (isSingleChar(v) || COMPOSED_RE.test(v));
}

/** 一个专名：册内 id（entity.json 的 entities[].id，e01384 形）、anchor 起止格位、原文 */
export interface CharFixEntity {
    id: string;
    start: string;
    end: string;
    /** entity.json 的 text；缺了为空串（那条不出「专名有误」入口：接口要 text 回找） */
    text: string;
    /** 起止格的字格永久编号（entity v0.4 的 u_start／u_end）；老文件没有 */
    uStart?: number;
    uEnd?: number;
}

/** 本章的改字上下文：阅读器取对读数据时顺手记下 */
export interface CharFixCtx {
    book: string;
    /** 册（章条目的 file，如 `002`） */
    volume: string;
    /** 章（阅读器的章 key，即章条目的 file）。现有数据一章一册，与 volume 同值；专名意见必填（GUJI-592） */
    chapter: string;
    /**
     * 读者看到的文本版本（章条目的 text_version，缺则 char.json 的 version）。两处都没有时为空串：
     * 改字记录要按版本落键、下游按版本核，猜一个版本会把意见挂错，所以此时不收改字（浮条里说明），专名意见照收（它只认 entity_version）
     */
    textVersion: string;
    /** 标点线版本（章条目的 punct_version，缺则 punct.json 的 version）；没有为空串或不给。标点、分段类意见带上 */
    punctVersion?: string;
    /** 格位 → char.json 里的原字 */
    chars: Map<string, string>;
    /** 格位 → 字格永久编号 u（guji-char v0.6）；char.json 没有 u（非 v0.6）时为空或不给，提交就不带 u */
    u?: Map<string, number>;
    /** 本章专名的 anchor 区间，用来给改字附 entity_ids、出「专名有误」入口 */
    entities: CharFixEntity[];
    /** 专名层版本（章条目的 entity_version，缺则 entity.json 的 version）；空串＝本章没有可用的专名层，不出「专名有误」 */
    entityVersion: string;
}

const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** entity.json（`entities[]` 或直接数组）→ id、anchor 起止与原文；缺 anchor 的丢弃 */
export function collectEntities(raw: unknown): CharFixEntity[] {
    const list = Array.isArray(raw) ? raw : asObj(raw)?.entities;
    const out: CharFixEntity[] = [];
    for (const e of Array.isArray(list) ? list : []) {
        const o = asObj(e);
        const a = asObj(o?.anchor);
        if (typeof o?.id === 'string' && typeof a?.start === 'string' && typeof a?.end === 'string' && CELL_RE.test(a.start) && CELL_RE.test(a.end)) {
            out.push({
                id: o.id, start: a.start, end: a.end, text: typeof o.text === 'string' ? o.text.trim() : '',
                ...(isU(o.u_start) && isU(o.u_end) ? { uStart: o.u_start, uEnd: o.u_end } : {}),
            });
        }
    }
    return out;
}

/** entity.json 自带的 version（章条目没写 entity_version 时兜底）；不合法为空串 */
export function entityFileVersion(raw: unknown): string {
    const v = asObj(raw)?.version;
    return typeof v === 'string' && VERSION_RE.test(v) ? v : '';
}

/** 格位 → 说给人听的页、列、格（去掉夹注 a／b 后缀）。表格短行的 7 位列号＝块 1 位＋竖栏、横栏、格内行各 2 位（guji-format spec/12），拆开说，接在「第 N 頁」「列」之间 */
export function cellWhere(cell: string): { page: string; col: string; slot: string } {
    const [page, col, slot] = cell.replace(/[ab]{1,2}$/, '').split(':');
    const n = Number(col);
    if (!(n >= 1000000)) return { page, col, slot };
    const [strip, tier, line] = [Math.floor(n / 10000) % 100, Math.floor(n / 100) % 100, n % 100];
    return { page, col: `表格 ${strip}-${tier} 第 ${line}`, slot };
}

function parseCell(a: string): { k: [number, number, number]; sub: string } | null {
    // 与 CELL_RE 同口径：抬头字的格序是 -1（GUJI-597 放宽了 CELL_RE，这里原先没跟上，点抬头字或碰到起于抬头字的专名就抛错、整个阅读器白屏）
    const m = CELL_RE.test(a) ? /^(\d+):(\d+):(-?\d+)([ab]{0,2})(?:\.[1-9])?$/.exec(a) : null;   // 叠格与整格同位置（同 页、列、格序），比较时不分叠格
    if (!m) return null;
    return { k: [Number(m[1]), Number(m[2]), Number(m[3])], sub: m[4] };
}

const cmp = (x: number[], y: number[]) => { for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

/**
 * 这一格落在哪些专名的 anchor 区间里。按（页，列，格序）比；起止同为夹注 a／b 行时，该格也须在同一行。
 * 算不出（格位不合法）就空——规格：算不出就空。
 */
export function entitiesAt(cell: string, entities: CharFixEntity[]): CharFixEntity[] {
    const c = parseCell(cell);
    if (!c) return [];
    const hit: CharFixEntity[] = [];
    for (const e of entities) {
        const s = parseCell(e.start);
        const t = parseCell(e.end);
        if (!s || !t || cmp(c.k, s.k) < 0 || cmp(c.k, t.k) > 0) continue;
        if (s.sub && s.sub === t.sub && c.sub !== s.sub) continue;
        hit.push(e);
    }
    return hit;
}

export function entityIdsAt(cell: string, entities: CharFixEntity[]): string[] {
    return entitiesAt(cell, entities).map((e) => e.id);
}

/** 「专名有误」能提交的专名：本章有专名层版本，且该条 id、原文都合接口口径 */
export function reportableEntitiesAt(cell: string, ctx: CharFixCtx): CharFixEntity[] {
    if (!VERSION_RE.test(ctx.entityVersion)) return [];
    return entitiesAt(cell, ctx.entities).filter((e) => ENTITY_ID_RE.test(e.id) && e.text && Array.from(e.text).length <= TEXT_MAX);
}

/** 本章能不能收改字：要有合口径的 text_version */
export const canFixChar = (ctx: CharFixCtx) => VERSION_RE.test(ctx.textVersion);

export interface CharFixDraft {
    cell: string;
    newChar: string;
    basis: string;
    /** 「这是图形，不是字」（GUJI-737）：给了就不看 newChar，接口记 new_char=□ */
    figure?: boolean;
    alt?: string;
}

/** 图形说明上限，与接口、精校票同 */
export const ALT_MAX = 60;

const HANT = getSiteT('zh-Hant');

async function post(body: Record<string, unknown>, fetchImpl: typeof fetch, t: SiteT): Promise<string | null> {
    try {
        const res = await fetchImpl(CHARFIX_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        let out: { success?: boolean; error?: string; award?: unknown } | null = null;
        try { out = await res.json(); } catch { /* 非 JSON：按状态码给文案 */ }
        if (res.ok && out?.success !== false) { announceAward(awardPoints(out)); return null; }
        if (res.status === 429) return t('charfix.error.rate');
        return out?.error || t('charfix.error.failed', { status: res.status });
    } catch {
        return t('charfix.error.network');
    }
}

/** 提交一条改字；失败返回错误文案，成功返回 null。不抛 */
export async function submitCharFix(ctx: CharFixCtx, d: CharFixDraft, fetchImpl: typeof fetch = fetch, t: SiteT = HANT): Promise<string | null> {
    const oldChar = ctx.chars.get(d.cell);
    return post({
        kind: 'char',
        book_id: ctx.book,
        volume: ctx.volume,
        text_version: ctx.textVersion,
        cell_id: d.cell,
        ...uField(ctx.u?.get(d.cell)),
        ...(oldChar ? { old_char: oldChar } : {}),
        ...(d.figure ? { figure: true, new_char: '□', ...(d.alt ? { alt: d.alt } : {}) } : { new_char: d.newChar }),
        ...(d.basis ? { basis: d.basis } : {}),
        entity_ids: entityIdsAt(d.cell, ctx.entities),
        aid: getAid(),
    }, fetchImpl, t);
}

/** 提交一条专名意见（kind=entity；必填 entity_id＋册／章／锚点格号，见 GUJI-592）。失败返回错误文案，成功返回 null。不抛 */
export async function submitEntityFix(ctx: CharFixCtx, d: { entity: CharFixEntity; note: string }, fetchImpl: typeof fetch = fetch, t: SiteT = HANT): Promise<string | null> {
    return post({
        kind: 'entity',
        book_id: ctx.book,
        volume: ctx.volume,
        chapter: ctx.chapter,
        entity_id: d.entity.id,
        entity_version: ctx.entityVersion,
        anchor: { start: d.entity.start, end: d.entity.end },
        // 专名层自己带 u 就用它；没有就按本章 char 的 u 现查
        ...uPairFields(d.entity.uStart ?? ctx.u?.get(d.entity.start), d.entity.uEnd ?? ctx.u?.get(d.entity.end)),
        text: d.entity.text,
        note: d.note,
        aid: getAid(),
    }, fetchImpl, t);
}

/** 拖选一段报问题（kind=span）：类别与接口 SPAN_SUBS 同序。错字 缺字 多字 次序 标点 分段 标题 小注 专名 其他 */
export const SPAN_SUBS = ['wrong', 'missing', 'extra', 'order', 'punct', 'para', 'heading', 'note', 'entity', 'other'] as const;
export type SpanSub = (typeof SPAN_SUBS)[number];
export const SPAN_TEXT_MAX = 64;
/** 走标点线的类别（接口同口径）：带 punct_version */
const PUNCT_LINE_SUBS: readonly SpanSub[] = ['punct', 'para', 'heading'];

/** 选区落在的对读字：首末格位与这段原字（按 char.json，不取 DOM 文字）。选区里没有对读字就是 null */
export interface SpanSel {
    start: string;
    end: string;
    /** 选区里的原字，按读序连起来；超过 SPAN_TEXT_MAX 截断 */
    text: string;
    /** 选区覆盖的字数 */
    count: number;
}

/**
 * 选中的格位（阅读器按阅读顺序给）→ 首末格位。只认合法格位；同一格位只算一次。
 * 原字取 char.json（chars），不取 DOM 文字。选中里没有合法格位就是 null。
 */
export function spanOfAnchors(anchors: readonly string[], chars: Map<string, string>): SpanSel | null {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const id of anchors) {
        if (!CELL_RE.test(id) || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
    }
    if (ids.length === 0) return null;
    const text = Array.from(ids.map((id) => chars.get(id) ?? '').join('')).slice(0, SPAN_TEXT_MAX).join('');
    return { start: ids[0], end: ids[ids.length - 1], text, count: ids.length };
}

export interface SpanFixDraft {
    span: SpanSel;
    sub: SpanSub;
    newText: string;
    note: string;
}

/** 提交一条「这段有问题」（kind=span）。失败返回错误文案，成功返回 null。不抛 */
export async function submitSpanFix(ctx: CharFixCtx, d: SpanFixDraft, fetchImpl: typeof fetch = fetch, t: SiteT = HANT): Promise<string | null> {
    return post({
        kind: 'span',
        book_id: ctx.book,
        volume: ctx.volume,
        text_version: ctx.textVersion,
        start: d.span.start,
        end: d.span.end,
        ...uPairFields(ctx.u?.get(d.span.start), ctx.u?.get(d.span.end)),
        sub: d.sub,
        ...(PUNCT_LINE_SUBS.includes(d.sub) && ctx.punctVersion && VERSION_RE.test(ctx.punctVersion) ? { punct_version: ctx.punctVersion } : {}),
        ...(d.span.text ? { old_text: d.span.text } : {}),
        ...(d.newText ? { new_text: d.newText } : {}),
        ...(d.note ? { note: d.note } : {}),
        aid: getAid(),
    }, fetchImpl, t);
}

/**
 * 「编辑正文」一次交的多处（kind=edit；差异由 lib/text-edit 比出）。失败返回错误文案，成功返回 null。不抛。
 * items 里的 para（第几段）只给前端用，不交。
 */
export async function submitTextEdit(ctx: CharFixCtx, items: readonly EditItem[], note: string, fetchImpl: typeof fetch = fetch, t: SiteT = HANT): Promise<string | null> {
    return post({
        kind: 'edit',
        book_id: ctx.book,
        volume: ctx.volume,
        text_version: ctx.textVersion,
        ...(ctx.punctVersion && VERSION_RE.test(ctx.punctVersion) ? { punct_version: ctx.punctVersion } : {}),
        ...(note ? { note } : {}),
        items: items.map(({ para: _para, ...it }) => it),
        aid: getAid(),
    }, fetchImpl, t);
}
