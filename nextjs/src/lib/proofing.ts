/**
 * 精校页（GUJI-551）的数据与提交逻辑：不依赖 React，页面组件只管渲染。
 *
 * 数据：
 *   - `pending.json`（册级，`guji-pending/0.1`）：只含待审格，声明在该册章条目的 `pending_file`；
 *     候选 `cand` 直接用 lib/proof.ts 的 parseProof（547），不另写解析。
 *   - 像素框：先用 pending 里的可选 `box`（[x,y,w,h]，原页图 canvas、左上原点），没有就按格号 `a` 去
 *     章条目 `cord_file` 的 `pages[].cells[].box`（同为 xywh）里查；都没有只显示字，不裁图。
 *   - 原页图：IIIF 放大档（原宽无损 WebP），地址见 lib/facsimile.ts；页序取 cord `pages[].canvas.seq`。
 * 本模块只读、不抛：缺失、坏 JSON、字段未知都返回空/null，页面照常。
 */
import type { SegVote } from '@/components/proof/segedit/shape';
import { announceAward, awardOfBatch, awardPoints } from './contrib-award';
import { parseReason, reasonSpec, type PendingReason } from './pendingReasons';
import { adaptCharCord } from 'book-index-ui';
import { parseProof, type ProofCandidate } from '@/lib/proof';
import { getAid } from '@/lib/aid';
import { DATA_ORIGIN } from '@/lib/hosts';
import { isU, uField } from '@/lib/cell-u';
import { sameChapter } from '@/lib/reader-route';

export type Box = [number, number, number, number];

/** 合审组合键 `册|格号` 与拆分；单册页的格号不含「|」，原样返回 */
export const mergedKey = (vol: string, a: string): string => `${vol}|${a}`;
export const rawA = (a: string): string => a.slice(a.indexOf('|') + 1);

/**
 * 相似字（以字找字）：cv `guji audit alt` 出待审单时算好——近似字（参校本字、上下文字、库前几名…）的异体族
 * （本仓异体表＋部件檢索＋字统网）按这格字块图的相似度排好。`s` 相似度，`p` 从哪个近似字查来，
 * `src` 哪几家（v/rt/zi/near/piv）。页面只显示，不现算（不再带字体字形图，2026-12-04）。
 */
export interface AltCand { c: string; s?: number; p?: string; src?: string }
/** 相似字缺省展开几个（用户 2026-10-19 定）；pending 里最多带 ALT_MAX 个 */
export const ALT_SHOW = 10;
export const ALT_MAX = 30;

/** AI 三层摘要（GM3 11-27）：常显一句话 s，折叠详情 d、查证日志 log、来源 refs */
export interface AiLogItem { src: string; r: '同字' | '异字' | '查无' | '取不到' | '无检索'; t: string; u?: string }
export interface AiAnalysis {
    c?: string;
    k?: 'high' | 'mid' | 'low';
    st?: 'pending' | 'released' | 'unsure';
    lv?: 'L1' | 'L2' | 'L3';
    s: string;
    /** 倾向字不在候选里：卡片提示「候选里没有这个字」 */
    oot?: boolean;
    /** 放行档位 A/B/G 与证据来源 vision/search（GM3 12-04，只放行格有；不是放行通道 ch） */
    tier?: 'A' | 'B' | 'G';
    ev?: 'vision' | 'search';
    /** AI 判这一格没有字（空白、污渍、框线、印章）；卡上给「确认：非字」一键（人点了算人裁） */
    nc?: boolean;
    d?: string;
    log?: AiLogItem[];
    refs?: { u: string; t: string }[];
}

const AI_RESULTS = ['同字', '异字', '查无', '取不到', '无检索'] as const;
const httpUrl = (v: unknown): string | undefined => (typeof v === 'string' && /^https?:\/\//.test(v) ? v : undefined);

export function parseAi(raw: unknown): AiAnalysis | undefined {
    const o = asObject(raw);
    if (!o) return undefined;
    const s = str(o.s)?.slice(0, 80);
    if (!s) return undefined;
    const out: AiAnalysis = { s };
    if (str(o.c) && [...(o.c as string)].length === 1) out.c = o.c as string;
    if (o.k === 'high' || o.k === 'mid' || o.k === 'low') out.k = o.k;
    if (o.st === 'pending' || o.st === 'released' || o.st === 'unsure') out.st = o.st;
    if (o.out_of_cands === true) out.oot = true;
    if (o.nochar === true) out.nc = true;
    if (o.tier === 'A' || o.tier === 'B' || o.tier === 'G') out.tier = o.tier;
    if (o.ev === 'vision' || o.ev === 'search') out.ev = o.ev;
    if (o.lv === 'L1' || o.lv === 'L2' || o.lv === 'L3') out.lv = o.lv;
    if (str(o.d)) out.d = (o.d as string).slice(0, 600);
    if (Array.isArray(o.log)) {
        const log = o.log.flatMap(x => {
            const l = asObject(x);
            const t = str(l?.t);
            const r = (AI_RESULTS as readonly unknown[]).includes(l?.r) ? (l?.r as AiLogItem['r']) : undefined;
            return l && t && r ? [{ src: str(l.src) ?? '', r, t: t.slice(0, 80), ...(httpUrl(l.u) ? { u: httpUrl(l.u) } : {}) }] : [];
        });
        if (log.length) out.log = log;
    }
    if (Array.isArray(o.refs)) {
        const refs = o.refs.flatMap(r => {
            const x = asObject(r);
            const u = httpUrl(x?.u);
            return u ? [{ u, t: str(x?.t) ?? u }] : [];
        }).slice(0, 5);
        if (refs.length) out.refs = refs;
    }
    return out;
}

/** guji-proof/0.2 新增字段，全部可选；0.1 的 pending.json 一个都没有 */
/** 候选字卡片字段 cands/1：list 已按名次排好（参校字在前）；p 是校准过的概率（没有校准就不带），src 记哪几路给出（a／b／c／ctx／ref） */
export interface CandsField {
    by?: string;
    top: number;
    list: { c: string; p?: number; fam?: string; src?: string[];
        /** 单字识别（glyph_ocr）给这个字的名次与把握；字形库相似度 a（src 里的分数，0–1）。只用来判断识别／字形库的首选是否与建议字不同，不显示 */
        ocr?: { rank: number; s: number }; a?: number }[];
}

/** 条目自带的框（待审条目顶层 box，Worker 带出为 cell.cutbox；GM2／CV0 12-23 约定）：框＋它是按哪一版切分取的 */
export interface CutBox {
    /** "raw_page_px@top-right"：bbox＝[x0,y0,x1,y1]，原点在页图右上角、x 从右往左量；"page_px@top-left"：bbox＝[x,y,w,h]，同 cord */
    space: string;
    bbox: [number, number, number, number];
    /** 取框时页图的宽高；和 cord 的 canvas 不等就不用这个框 */
    wh?: [number, number];
    /** 取框时这页的切分指纹；和 cord 页的 cells_sha 不等＝框可能过期 */
    cells_sha?: string;
}

export function parseCutBox(raw: unknown): CutBox | undefined {
    const o = asObject(raw);
    if (!o || typeof o.space !== 'string') return undefined;
    const nums = (a: unknown, n: number): a is number[] => Array.isArray(a) && a.length === n && a.every(v => typeof v === 'number' && Number.isFinite(v));
    if (!nums(o.bbox, 4)) return undefined;
    return {
        space: o.space,
        bbox: o.bbox as [number, number, number, number],
        ...(nums(o.wh, 2) ? { wh: o.wh as [number, number] } : {}),
        ...(typeof o.cells_sha === 'string' && o.cells_sha ? { cells_sha: o.cells_sha } : {}),
    };
}

/** CutBox → 左上原点的 [x,y,w,h]（canvas 像素）；换不出来或和页对不上返回 null */
export function cutBoxToBox(cb: CutBox | undefined, pageW: number, pageH: number): Box | null {
    if (!cb) return null;
    if (cb.wh && ((pageW > 0 && Math.abs(cb.wh[0] - pageW) > 0.5) || (pageH > 0 && Math.abs(cb.wh[1] - pageH) > 0.5))) return null;
    const [a, b, c, d] = cb.bbox;
    if (cb.space === 'page_px@top-left') return c > 0 && d > 0 ? [a, b, c, d] : null;
    if (cb.space === 'raw_page_px@top-right') {
        const W = cb.wh ? cb.wh[0] : pageW;
        if (!(W > 0) || !(c > a) || !(d > b)) return null;
        return [W - c, b, c - a, d - b];
    }
    return null;
}

export interface PendingExtras {
    /** 条目自带的框与切分指纹（见 CutBox）；没有就按 cord 取 */
    cutbox?: CutBox;
    /** AI 三层摘要；出现时优先于 ctx.why / dianNote（旧字段保留兼容） */
    ai?: AiAnalysis;
    why?: string[];
    /** 待审原因（cv `review/pending_reason.py`，sheldon 11-03 定）：英文 enum 名，认不出按 unknown；老单没有这个键 */
    pendingReason?: PendingReason;
    pendingReasonDetail?: string;
    /** 形近字组（manager#1075 grp）：id＋组内全部字，已保证出现在 alt 里（src=grp） */
    grp?: { id?: string; m: string[] };
    /** 点校 AI 判出、但不在候选里的字（manager#1075 dout） */
    dout?: string[];
    cls?: string;
    /** 类别细项（目前只有对齐改字层：grid / tail / manual） */
    clsSub?: string;
    libTop?: { c: string; s: number }[];
    /** 候选字 cands/1（cv 第三步收尾 + 4b 排序，manager `review/cands_field`）：序号即名次，前 `top` 个直接显示，其余折进「更多」；没有就按旧字段（ref／cand／libTop）显示 */
    cands?: CandsField;
    lib?: { verdict?: string; cov?: number; wmax?: number };
    ctx?: { c: string; margin?: number; src?: string; /** 点校倾向字的理由（src=punct_llm） */ why?: string };
    /** 点校查证备注（没有倾向字时） */
    dianNote?: string;
    /** 点校查证的来源链接，最多 5 条，只收 http(s) */
    refs?: { u: string; t: string }[];
    ref?: { c: string; op?: string };
    ocr?: { c: string; src?: string }[];
    /** 单字识别首位（cv FinalRec evidence.glyph_ocr rank==1，GM3 透传 glyph_ocr1，CV3 12-04）：只显示，不改候选次序、不进放行闸、不预选；s 为把握 */
    glyphOcr1?: { c: string; s: number };
    stale?: { c: string; ts?: string; state?: string };
    occ?: { c?: string; refBlank?: boolean };
    alt?: AltCand[];
    /** 复审出单（cv `republish.py prep --recheck`）写的一句说明：这格为什么又放回单上，如「旧裁 山，新票 由，请定」 */
    note?: string;
    /** 备注（截断前的完整备注）里提示「图上可能是别的字」：文意读作、图上像、看图像、原图是…（KX 12-24；note 只留前 200 字，关键词可能在 200 字之后，所以解析时先算） */
    noteFlag?: boolean;
    /** 上一条里备注指的那个字（图上像「去」→去；取不到不写） */
    noteAlt?: string;
    /** 复审出单：这格被特意重新挂出来请人再看（pending 单上的 recheck:true） */
    recheck?: boolean;
    /** 字对整簇（12-24，KX 出单写 doc.ask_char／cur_char）：图上要认的字（ask）与书文现在的字（cur），都是单字、互不相同；同一对（ask, cur）的格并成一簇一次选 */
    askChar?: string;
    curChar?: string;
    /** 只有字对、没有「书文现为」的二选一格（doc.ask_opts=[X,Y]；KX 看不准刻形时用）：askChar＝X、curChar＝Y，簇头只问「圖上是 X 還是 Y」 */
    pairOpts?: boolean;
    /** CV3 字形聚类写进 doc 的簇内次序（0＝最不像，排最前）、簇号（同字对内不同簇号才拆开）、聚类版本串（同簇混着新旧版时只信最新版的次序） */
    clusterOrd?: number;
    clusterNo?: number;
    clusterVer?: string;
    /** 这张复审卡最近一次被重新挂出的时间（毫秒；Worker 带出的 recheck_since，补框、改候选不刷新） */
    recheckSince?: number;
    /** 这格所在的、带标点专名号的句子（`sent[]` 里按 cells 找到的那句；没有就不显示） */
    sent?: PendingSent;
    /** 这格已有的人裁（复审格才有）：页面提示「这次选的会替代它」；cv 落票时按 `id` 认作有意推翻 */
    prior?: { c: string; id?: string; ts?: string };
    /** 待审条目 id（`pi_` + 12 位十六进制）与版本（待审条目化，sheldon 11-10）：带了就按条目记票，换单不丢票 */
    item?: string;
    itemVer?: number;
    /** 条目出卡时那一页的页状态戳（cv 写进待审条目 `page_sha`，12-22 CV4）：随票原样送回，不在网页端改、不用现取的补。没有就不带 */
    pageSha?: string;
    /** 这格的字格永久编号（guji-char v0.6；待审单 T2 起带）；有就随票提交 */
    u?: number;
}

/** 字外面的线框（guji-annotation v0.1 frame）；role 只配圈；span＝从本格起框几格（圈恒 1，缺省 1） */
export interface CellFmt {
    kind: 'none' | 'circle' | 'shuming' | 'square' | 'other';
    role?: 'stroke_count' | 'zeng';
    span?: number;
    note?: string;
}

export interface PendingCell extends PendingExtras {
    /** 格号；合审（跨册）时是「册|格号」组合键（册内格号不唯一），原格号用 `rawA` 取 */
    a: string;
    /** 合审时这格所属的册；单册页没有 */
    vol?: string;
    /** 机器当前读的字 */
    c?: string;
    cand?: ProofCandidate[];
    box?: Box;
}

/** 点校标出的标点、专名号（pending.json 顶层 `sent[]`，guji-manager sent_export 出）；pos＝标记前的字数，实体 [start,end) */
export type SentMark =
    | { kind: 'punct'; ch: string; pos: number }
    | { kind: 'entity'; type: string; start: number; end: number; status?: string; assumed?: boolean };
export interface PendingSent {
    t: string;
    cells: string[];
    marks: SentMark[];
    assumedCells?: string[];
}

export function parseSent(raw: unknown): PendingSent[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap(item => {
        const o = asObject(item);
        if (!o || typeof o.t !== 'string' || !Array.isArray(o.cells)) return [];
        const chars = Array.from(o.t);
        const cells = o.cells.filter((x): x is string => typeof x === 'string');
        if (!chars.length || cells.length !== chars.length) return [];   // 对不上就不显示，宁缺毋错
        const marks: SentMark[] = [];
        for (const m of Array.isArray(o.marks) ? o.marks : []) {
            const mo = asObject(m);
            if (!mo) continue;
            if (mo.kind === 'punct' && typeof mo.ch === 'string' && typeof mo.pos === 'number' && mo.pos >= 0 && mo.pos <= chars.length) {
                marks.push({ kind: 'punct', ch: mo.ch, pos: mo.pos });
            } else if (mo.kind === 'entity' && typeof mo.start === 'number' && typeof mo.end === 'number' && mo.start >= 0 && mo.end > mo.start && mo.end <= chars.length) {
                marks.push({ kind: 'entity', type: str(mo.type) ?? '', start: mo.start, end: mo.end, ...(str(mo.status) ? { status: str(mo.status) } : {}), ...(mo.assumed === true ? { assumed: true } : {}) });
            }
        }
        return [{ t: o.t, cells, marks, ...(Array.isArray(o.assumed_cells) ? { assumedCells: o.assumed_cells.filter((x): x is string => typeof x === 'string') } : {}) }];
    });
}

export interface PendingData {
    cells: PendingCell[];
    /** 已放行格的 AI 摘要（GM3 11-27：待审单顶层 released:[{u,ai}]），审阅用，不入待审 */
    released: { u: number; book?: string; ai: AiAnalysis }[];
    /** 因字格编号与书文对不上而收起、没列进 cells 的张数（holdConflicts） */
    held?: number;
}

const RE_ITEM = /^pi_[0-9a-f]{12}$/;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** 单格的 0.2 新字段。每个键独立容错：类型不对就当没有，不影响其他键 */
const CANDS_TOP_DEFAULT = 3;
/** 解析 cands/1：只收单字、去重、保持名次；认不出（版本不对、没有有效字）返回 undefined，页面回退旧候选 */
export function parseCands(raw: unknown): CandsField | undefined {
    const o = asObject(raw);
    if (!o || !Array.isArray(o.list)) return undefined;
    if (o.v !== undefined && o.v !== 'cands/1') return undefined;
    const seen = new Set<string>();
    const list: CandsField['list'] = [];
    for (const x of o.list.slice(0, 60)) {
        const e = asObject(x);
        const c = typeof e?.c === 'string' ? e.c : '';
        if (!e || [...c].length !== 1 || seen.has(c)) continue;
        seen.add(c);
        const p = num(e.p);
        const src = asObject(e.src);
        const g = asObject(src?.glyph_ocr);
        const rank = num(g?.rank), gs = num(g?.s), sa = num(src?.a);
        list.push({
            c,
            ...(p !== undefined && p >= 0 && p <= 1 ? { p } : {}),
            ...(str(e.fam) ? { fam: str(e.fam) } : {}),
            ...(src ? { src: Object.keys(src).filter(k => /^[a-z]{1,8}$/.test(k)) } : {}),
            ...(rank !== undefined && Number.isInteger(rank) && rank >= 1 && gs !== undefined && gs >= 0 && gs <= 1 ? { ocr: { rank, s: gs } } : {}),
            ...(sa !== undefined && sa >= 0 && sa <= 1 ? { a: sa } : {}),
        });
    }
    if (!list.length) return undefined;
    const top = Number.isInteger(o.top) && (o.top as number) >= 1 ? Math.min(o.top as number, list.length) : Math.min(CANDS_TOP_DEFAULT, list.length);
    return { ...(str(o.by) ? { by: (str(o.by) as string).slice(0, 120) } : {}), top, list };
}

/** 页状态戳的形状（cv page_cells_sha：切分 sha＋可选 `@alt…`＋`+`字块 sha）：可见 ASCII、≤200，不合就当没有（宁缺勿错） */
export const PAGE_SHA_RE = /^[\x21-\x7e]{1,200}$/;

export function parseExtras(raw: unknown): PendingExtras {
    const it = asObject(raw);
    const out: PendingExtras = {};
    if (!it) return out;
    const cutbox = parseCutBox(it.cutbox);
    if (cutbox) out.cutbox = cutbox;
    if (Array.isArray(it.why)) {
        const why = it.why.filter((x): x is string => typeof x === 'string' && x !== '');
        if (why.length) out.why = why;
    }
    if (it.recheck === true) out.recheck = true;
    if (Number.isInteger(it.cluster_ord) && (it.cluster_ord as number) >= 0) out.clusterOrd = it.cluster_ord as number;
    if (Number.isInteger(it.cluster_no) && (it.cluster_no as number) >= 1) out.clusterNo = it.cluster_no as number;
    if (str(it.cluster_ver)) out.clusterVer = str(it.cluster_ver);
    {   // 字对：两个都是单字且不同才收
        const one = (c: unknown): string | undefined => (typeof c === 'string' && [...c].length === 1 ? c : undefined);
        const ask = one(it.ask_char); const cur = one(it.cur_char);
        if (ask && cur && ask !== cur) { out.askChar = ask; out.curChar = cur; }
        else if (!ask && Array.isArray(it.ask_opts) && it.ask_opts.length === 2) {
            const [x, y] = [one(it.ask_opts[0]), one(it.ask_opts[1])];
            if (x && y && x !== y) { out.askChar = x; out.curChar = y; out.pairOpts = true; }
        }
    }
    if (typeof it.recheck_since === 'string' && Number.isFinite(Date.parse(it.recheck_since))) out.recheckSince = Date.parse(it.recheck_since);
    if (it.pending_reason !== undefined) out.pendingReason = parseReason(it.pending_reason);
    if (str(it.pending_reason_detail)) out.pendingReasonDetail = str(it.pending_reason_detail);
    if (typeof it.id === 'string' && RE_ITEM.test(it.id)) {
        out.item = it.id;
        if (Number.isInteger(it.ver) && (it.ver as number) > 0) out.itemVer = it.ver as number;
    }
    if (typeof it.page_sha === 'string' && PAGE_SHA_RE.test(it.page_sha)) out.pageSha = it.page_sha;
    if (isU(it.u)) out.u = it.u;
    {   // grp＝{id, m:[字…]}、dout＝[字…]：都只收单字、去重
        const one = (raw: unknown): string[] => [...new Set((Array.isArray(raw) ? raw : typeof raw === 'string' ? [...raw] : []).filter((c): c is string => typeof c === 'string' && [...c].length === 1))];
        const g = asObject(it.grp);
        const m = one(g?.m);
        if (g && m.length >= 2) out.grp = { ...(str(g.id) ? { id: str(g.id) } : {}), m };
        const d = one(it.dout);
        if (d.length) out.dout = d;
    }
    {
        const ai = parseAi(it.ai);
        if (ai) out.ai = ai;
    }
    if (str(it.cls)) out.cls = str(it.cls);
    if (str(it.cls_sub)) out.clsSub = str(it.cls_sub);
    if (Array.isArray(it.lib_top)) {
        const libTop = it.lib_top.slice(0, 5).flatMap(x => {
            const o = asObject(x);
            const s = num(o?.s);
            return o && typeof o.c === 'string' && o.c && s !== undefined ? [{ c: o.c, s }] : [];
        });
        if (libTop.length) out.libTop = libTop;
    }
    const cands = parseCands(it.cands);
    if (cands) out.cands = cands;
    const lib = asObject(it.lib);
    if (lib) out.lib = { ...(str(lib.verdict) ? { verdict: str(lib.verdict) } : {}), ...(num(lib.cov) !== undefined ? { cov: num(lib.cov) } : {}), ...(num(lib.wmax) !== undefined ? { wmax: num(lib.wmax) } : {}) };
    const ctx = asObject(it.ctx);
    if (ctx && str(ctx.c)) out.ctx = { c: ctx.c as string, ...(num(ctx.margin) !== undefined ? { margin: num(ctx.margin) } : {}), ...(str(ctx.src) ? { src: str(ctx.src) } : {}), ...(str(ctx.why) ? { why: str(ctx.why) } : {}) };
    if (str(it.dnote)) out.dianNote = str(it.dnote);
    if (Array.isArray(it.refs)) {
        const refs = it.refs.flatMap(r => {
            const o = asObject(r);
            const u = str(o?.u);
            return u && /^https?:\/\//.test(u) ? [{ u, t: str(o?.t) ?? u }] : [];
        }).slice(0, 5);
        if (refs.length) out.refs = refs;
    }
    const ref = asObject(it.ref);
    if (ref && str(ref.c)) out.ref = { c: ref.c as string, ...(str(ref.op) ? { op: str(ref.op) } : {}) };
    const g1 = asObject(it.glyph_ocr1);
    if (g1 && str(g1.c) && [...(g1.c as string)].length === 1 && typeof g1.s === 'number' && Number.isFinite(g1.s)) out.glyphOcr1 = { c: g1.c as string, s: Math.min(1, Math.max(0, g1.s)) };
    if (Array.isArray(it.ocr)) {
        const ocr = it.ocr.flatMap(x => {
            const o = asObject(x);
            return o && str(o.c) ? [{ c: o.c as string, ...(str(o.src) ? { src: str(o.src) } : {}) }] : [];
        });
        if (ocr.length) out.ocr = ocr;
    }
    const stale = asObject(it.stale);
    if (stale && str(stale.c)) out.stale = { c: stale.c as string, ...(str(stale.ts) ? { ts: str(stale.ts) } : {}), ...(str(stale.state) ? { state: str(stale.state) } : {}) };
    const note = str(it.note);
    if (note) {
        out.note = note.slice(0, 200);
        const h = noteHint(note);
        if (h.flag) { out.noteFlag = true; if (h.alt) out.noteAlt = h.alt; }
    }
    const prior = asObject(it.prior);
    if (prior && str(prior.c)) out.prior = { c: prior.c as string, ...(str(prior.id) ? { id: str(prior.id) } : {}), ...(str(prior.ts) ? { ts: str(prior.ts) } : {}) };
    const occ = asObject(it.occ);
    if (occ) out.occ = { ...(str(occ.c) ? { c: str(occ.c) } : {}), ...(typeof occ.ref_blank === 'boolean' ? { refBlank: occ.ref_blank } : {}) };
    if (Array.isArray(it.alt)) {
        const seen = new Set<string>();
        const alt = it.alt.flatMap((x): AltCand[] => {
            const o = asObject(x);
            const c = str(o?.c);
            // 只收一个码点的字，重复的只留第一个
            if (!o || !c || [...c].length !== 1 || seen.has(c)) return [];
            seen.add(c);
            return [{ c, ...(num(o.s) !== undefined ? { s: num(o.s) } : {}), ...(str(o.p) ? { p: str(o.p) } : {}),
                ...(str(o.src) ? { src: str(o.src) } : {}) }];
        }).slice(0, ALT_MAX);
        if (alt.length) out.alt = alt;
    }
    return out;
}

/**
 * `why` 机器码 → 卡片「原因：」后的短语（码表正本在 cv `review/cards.py`、控制台 `doubt.ts`）。
 * 要短、全中文，不出现术语、缩写、英文；没登记的码不露原码，显示「其他疑点」（用户 2026-10-20）。
 */
const WHY_LABELS: Record<string, string> = {
    none: '机器没把握',
    near_form: '有形近字',
    solo_confusable: '只凭字形，又有形近字',
    ctx_garble_shape: '和本书别处字形都不像',
    replace_align: '参校本此段改过字',
    replace_form: '刻本写法与参校本不同',
    variant_indirect: '可能是异体字',
    ref_lib_variant: '可能是参校本用字的异体',
    channel_off: '本书不让机器自动定',
    form_open: '字已知，写法待定',
    context_vs_ref: '前后文推断与参校本不同',
    context_verdict: '前后文推断不寻常',
    context_narrow_col: '前后文推断把握不大',
    context_narrow_slice: '前后文推断把握不大',
    context_single_stroke: '笔画太少，难以推断',
    solo_ctx_veto: '前后文不支持字形判断',
    ctx_oppose: '前后文更像另一个形近字',
    iron_vs_ref: '字形确定，但与参校本不同',
    iron_confusable_ref: '与参校本用字形近',
    iron_ex_missing: '缺少对照字样',
    iron_scale: '字的大小异常',
    context_blank_cell: '可能是空白',
    ji_yi_si_review: '己已巳难分',
    signal_conflict: '几种判断互相矛盾',
    weak_single: '只有一种判断，把握不大',
    degraded_crop: '字图不完整',
    db_inconsistent: '与本书别处认定不一致',
    approx_exemplar: '对照字样只是近似写法',
    occluded: '被印章或污渍遮住',
    seal_region: '在印章范围内',
    nonchar: '可能不是字',
    glyph_timeout: '字形比对没做完',
    rule_interpolated: '位置是推算出来的',
    lost_patch: '字图缺了一块',
    vision_flag: '看图复核认为字可能错了',
    seg_defect: '切坏了，请看书影直接写',
    symbol: '可能是符号',
};
export const UNKNOWN_WHY = '其他疑点';
export const whyLabel = (code: string): string => WHY_LABELS[code] ?? UNKNOWN_WHY;
/** 一格的原因短语：去掉 none（有别的码时）、同义的合并 */
export function whyLabels(codes: string[] | undefined): string[] {
    const real = (codes ?? []).filter(w => w !== 'none');
    return [...new Set((real.length ? real : ['none']).map(whyLabel))];
}

/** 卡片类别（cv `review/cards.py::REVIEW_CLASSES`）→ [名称, 说明]，都用大白话 */
const CLASS_LABELS: Record<string, [string, string]> = {
    occluded: ['有遮挡', '被印章或污渍遮住，一般按参校本的字'],
    ji_yi_si: ['己已巳', '己、已、巳三个字刻得一样，要按文意选'],
    form_open: ['写法待定', '知道是哪个字，但不确定本书刻的是哪种写法'],
    ref_conflict: ['和参校本不一致', '机器的判断和参校本这里的字不一样'],
    near_form: ['形近字', '有长得很像的字，要结合前后文看'],
    lib_miss: ['字形库缺这个字', '本书别处没出现过像它的字，可能是生僻字，也可能是字图被污渍或框线盖住、没认出来，或切字切坏了'],
    variant: ['异体字', '可能是异体字，要确认本书刻的是哪个'],
    replace_align: ['参校本改过字', '参校本这一段改过字，位置可能差一两格'],
    other: ['把握不足', '机器的几种判断都不够有把握'],
    seg_defect: ['切坏格', '这一格切得不完整，机器认不出字；请看书影，把字直接写进框里'],
};
export function classLabel(cls: string): { name: string; hint?: string } {
    const hit = CLASS_LABELS[cls];
    return hit ? { name: hit[0], hint: hit[1] } : { name: cls };
}

/**
 * 一格归哪一组（筛选按钮、「属于哪一类」）：有 `pending_reason` 就按它（新单），没有退回老的 `cls`。
 * 组键带前缀 `r:`，与老类别键分开，免得 `seg_defect` 这种同名键混在一起。
 */
export function reasonGroupKey(cell: { pendingReason?: PendingReason; cls?: string }): string {
    return cell.pendingReason ? `r:${cell.pendingReason}` : (cell.cls ?? 'other');
}
export function reasonGroupLabel(key: string): { name: string; hint?: string } {
    if (key.startsWith('r:')) {
        const s = reasonSpec(key.slice(2));
        return { name: s.label, hint: s.hint };
    }
    return classLabel(key);
}
/**
 * 筛选按钮的「审的动作」大类（sheldon 12-09 定 6 类）：按读者要做什么分，不按管线哪步判出来的分。
 * 新单按 `pending_reason` 的 category，老单按 `cls`；认不出的归「其他/复审」。具体原因仍显示在卡片的「原因：」里。
 */
export const ACTION_GROUPS: { key: string; name: string; hint: string }[] = [
    { key: 'seg', name: '看整页/切分', hint: '整页整列对不上、列宽异常、切坏格：先看整页或书影' },
    { key: 'glyph', name: '看图认字', hint: '库认不出、少见的字、遮挡、墨点、符号：看图写字' },
    { key: 'near', name: '选形近字', hint: '形近、极难形近（己已巳、日曰等）：按前后文选' },
    { key: 'ref', name: '对参校本', hint: '参校本缺字、没字，或与机器字不同：核对异文' },
    { key: 'variant', name: '异体写法', hint: '异体字、写法待定：选本书刻的写法' },
    { key: 'other', name: '其他/复审', hint: '复审、裁定冲突、机器改字、原因不明：逐条看' },
];
const CATEGORY_TO_ACTION: Record<string, string> = {
    segmentation: 'seg', occlusion: 'glyph', glyph_lib: 'glyph', hard_pair: 'near', group: 'near', near_form: 'near',
    reference: 'ref', mismatch: 'ref', variant: 'variant', review: 'other', anchor: 'other',
};
const CLS_TO_ACTION: Record<string, string> = {
    seg_defect: 'seg', occluded: 'glyph', lib_miss: 'glyph', ji_yi_si: 'near', near_form: 'near',
    ref_conflict: 'ref', replace_align: 'ref', variant: 'variant', form_open: 'variant', other: 'other',
};
export function actionGroupKey(cell: { pendingReason?: PendingReason; cls?: string }): string {
    if (cell.pendingReason) return CATEGORY_TO_ACTION[reasonSpec(cell.pendingReason).category] ?? 'other';
    return CLS_TO_ACTION[cell.cls ?? 'other'] ?? 'other';
}
export function actionGroupLabel(key: string): { name: string; hint: string } {
    return ACTION_GROUPS.find(g => g.key === key) ?? ACTION_GROUPS[ACTION_GROUPS.length - 1];
}

/** 切坏格：新单看 `pending_reason`，老单看 `cls` */
export const isSegDefect = (cell: { pendingReason?: PendingReason; cls?: string }): boolean =>
    cell.pendingReason === 'seg_defect' || cell.cls === 'seg_defect';

/** 参校本对位方式 */
const REF_OP_LABELS: Record<string, string> = {
    replace: '参校本这一段改过字，位置可能差一两格',
};
export const refOpLabel = (v: string): string => REF_OP_LABELS[v] ?? '';

/**
 * 要显示的候选：参校本字（`ref`）排第一（同控制台 candidates.ts，用户 09-06 定），然后 `cand`、`lib_top` 前 3；
 * 同一个字只出一次、来源合并；带库分数；超过 limit 的放「更多」（GUJI-683）。
 */
export interface ShownCand { c: string; src?: string[]; score?: number }
/** 候选按钮下面那个小词：这个字是谁给的（用户 11-27 定稿样稿：现字、参校、字形、图像、形近、上下文、AI 文意、上次人裁） */
const SRC_WORD: Record<string, string> = { ref: '参校', a: '字形', c: '图像', b: '形近', ctx: '上下文', lib: '字形', prior: '上次人裁', ai: 'AI 文意', reader: '读者' };
export function candSourceWord(cd: ShownCand, cell: PendingCell): string {
    const w: string[] = [];
    if (cell.glyphOcr1?.c === cd.c) w.push('识别①');   // 单字识别首位（只加小标，不改次序、不预选）
    if (cell.c && cd.c === cell.c) w.push('现字');
    if (cell.prior?.c === cd.c) w.push('上次人裁');
    for (const k of cd.src ?? []) { const x = SRC_WORD[k]; if (x && !w.includes(x)) w.push(x); }
    if (!w.length && cd.score !== undefined) w.push('字形');
    if (!w.length && cell.ai?.c === cd.c) w.push('AI 文意');
    return w.slice(0, 2).join('·');
}
export function shownCandidates(cell: PendingCell, limit = 3): { top: ShownCand[]; more: ShownCand[] } {
    const score = new Map((cell.libTop ?? []).map(x => [x.c, x.s]));
    if (cell.cands) {   // 新字段：序号即名次（名次就是 pick_rank），前 top 个显示，其余折进「更多」
        const all: ShownCand[] = cell.cands.list.map(x => ({
            c: x.c,
            ...(x.src?.length ? { src: [...x.src] } : {}),
            ...(score.has(x.c) ? { score: score.get(x.c) } : {}),
        }));
        return { top: all.slice(0, cell.cands.top), more: all.slice(cell.cands.top) };
    }
    const all: ShownCand[] = [];
    const add = (c: string, src?: string[]) => {
        const hit = all.find(x => x.c === c);
        if (hit) {
            for (const k of src ?? []) if (!(hit.src ?? []).includes(k)) hit.src = [...(hit.src ?? []), k];
            return;
        }
        all.push({ c, ...(src ? { src: [...src] } : {}), ...(score.has(c) ? { score: score.get(c) } : {}) });
    };
    if (cell.ref?.c && [...cell.ref.c].length === 1) add(cell.ref.c, ['ref']);
    for (const cd of cell.cand ?? []) add(cd.c, cd.src);
    for (const x of (cell.libTop ?? []).slice(0, 3)) add(x.c);
    // 条目没带任何候选（如复审条目只有说明＋AI 备注）：把 AI 倾向字补成一个可点候选，来源标「AI 文意」，仍不预选
    if (!all.length && cell.ai?.c && [...cell.ai.c].length === 1 && cell.ai.c !== cell.c) add(cell.ai.c, ['ai']);
    return { top: all.slice(0, limit), more: all.slice(limit) };
}

/**
 * 己已巳／日曰卡（待审原因 hard_pair「极难形近」）：已经认出是这一组之一，候选只给组里的字，
 * 不给库前几名、相似字、「还有 N 个」（用户 11-17）。看本格机器字、参校本字、候选、库前两名、上下文字，
 * 哪一组的票多就用哪一组；一票都没有就返回 null，照旧显示普通候选。
 */
const HARD_GROUPS = ['己已巳', '日曰'];
export function hardPairChoices(cell: PendingCell): string[] | null {
    if (cell.pendingReason !== 'hard_pair') return null;
    if (cell.grp) return cell.grp.m;
    const votes = HARD_GROUPS.map(() => 0);
    const vote = (c: string | undefined, w: number) => {
        if (!c) return;
        const i = HARD_GROUPS.findIndex(g => g.includes(c));
        if (i >= 0 && [...c].length === 1) votes[i] += w;
    };
    vote(cell.c, 3);
    vote(cell.ref?.c, 3);
    for (const cd of cell.cand ?? []) vote(cd.c, 1);
    for (const x of (cell.libTop ?? []).slice(0, 2)) vote(x.c, 1);
    vote(cell.ctx?.c, 1);
    const best = votes.indexOf(Math.max(...votes));
    return votes[best] > 0 ? [...HARD_GROUPS[best]] : null;
}

/**
 * 「文意猜测」值不值得给读者看：上下文模型的字就是字形库首选（只是回声），或送审原因说上下文不可信
 * （`ctx_garble_*`），都不显示——vol01 001-r2 有字的 38 格全是回声（GUJI-683，调研 A B4）。
 * 上下文给了「看不出」（没有字）照旧显示。
 */
/** 点校阶段 AI 读整段文意给的倾向字：只提示，不预选 */
export function isDianHint(cell: PendingCell): boolean {
    return cell.ctx?.src === 'punct_llm';
}

export function ctxWorthShowing(cell: PendingCell): boolean {
    if (!cell.ctx) return false;
    if (isDianHint(cell)) return true;   // 点校倾向字是读整段文意的结果，不是字形库的回声，一律显示
    if (!cell.ctx.c) return true;
    if (cell.why?.some(w => w.startsWith('ctx_garble'))) return false;
    return cell.ctx.c !== cell.libTop?.[0]?.c;
}

/** 预勾：`stale` 有就预勾它的字（`c`）。只是预选，仍须人确认才提交；遮挡（`occ`）不预选「图上没有字」，被遮的格子图上常常有字（用户 2026-10-22） */
export function preselect(cell: PendingCell): { choice: ReviewChoice; char?: string } | null {
    if (cell.stale?.c) return { choice: 'char', char: cell.stale.c };
    return null;
}

/**
 * 快速确认（用户 2026-10-24）：机器把握较大的格按类排成小图网格，一格一图一字，读者成批确认；
 * 拿不准的勾「存疑」，挪到下面逐格细看。每类一个入口，以后加类只在这里加一条。
 * 只收参校本有一个字的格；复审格（prior）、切坏格不收；以前判过别的字（stale 与参校本不同）也不收。
 * 用户 10-24 收紧：要靠文意区别的形近字（日曰、人入八、己已巳…）和要按刻形定码位的异体字（卷巻、跋䟦…）都不进快速确认，
 * 留给逐格细看和 cv 字组流程；「参校本与字形一致」一类撤掉（剩下的几乎全是这些字）。
 */
export interface QuickGroup { key: string; name: string; hint: string }
export const QUICK_GROUPS: QuickGroup[] = [
    { key: 'occluded', name: '有遮挡', hint: '被印章或污渍遮住，下面的小字是参校本的字' },
];
/** cv 字组登记表（open_guji_cv/groups registry，dev a2e9f8f）全部成员字：形近要文意定、异体要按刻形定，都不快速确认 */
export const GROUP_CHARS = new Set([...'㑹㕘㫖㸃䜟䟦一二于人俞傅傳入內八内冊册出刊刋删別刪别十千卜即卷卽卿厯參叅叙各名吕呂命問啓啟圓圖土士大太子宋尙尚山岀己已巳巻干彖彙彚彛彜彝彞徴徵心必愼慎戊戌戍扺抵敎敘教既旣日旨晚晩曰曾會木未末本朱歴淄淸清湽為爲玉王由甲申目禽絕絶而自舍葢蒙蓋衛衞說説論諭識變讖象跋遺還間隸靑青面顚顛點𠮓𢑱𢑴𧰼𨜊𨽾𫎇']);
export function quickPick(cell: PendingCell): { group: string; char: string } | null {
    const r = cell.ref?.c;
    if (!r || [...r].length !== 1 || cell.prior || isSegDefect(cell)) return null;
    if (cell.stale?.c && cell.stale.c !== r) return null;
    if (GROUP_CHARS.has(r)) return null;
    // 遮挡格：新单看 pending_reason（occluded_with_ref／occluded_no_ref），老单看 cls
    const occluded = cell.pendingReason === 'occluded_with_ref' || cell.pendingReason === 'occluded_no_ref' || cell.cls === 'occluded';
    if (occluded) return cell.occ?.refBlank || cell.pendingReason === 'occluded_no_ref' ? null : { group: 'occluded', char: r };
    return null;
}

/** 数据域名上的 proof 前缀（proof/index.json 在这里）；联调其他前缀用环境变量改（产物里不得写死 staging 前缀，构建闸会拒）。
 *  环境变量名沿用旧的 NEXT_PUBLIC_PROOF_SPRITE_BASE（部署配置里已有）；单字 sprite 早已不用，单字图一律从整页书影按坐标截（components/proof/CellCrop.tsx） */
const PROOF_PREFIX = process.env.NEXT_PUBLIC_PROOF_SPRITE_BASE || `${DATA_ORIGIN}/proof`;

// ---- COS 上的待审单（中心库每日发布，ai-team `team/整理/设计/待审单与公众意见走中心库.md`）----
//   proof/index.json            {books: {<书>: {<章>: {n}}}}   n＝待审格数（静态值；精校页打开时再用现算的剩余格数盖掉）
//   proof/<书>/<章>.pending.json  与 book-text 的 NNN.pending.json 同格式
// 发布前（index.json 取不到）一切照旧走 book-text。

export const PROOF_BASE = PROOF_PREFIX;

/** released：这一章在 book-text 里有没有已上站的书文（同步脚本按线上 items 判；老 index.json 没有这个字段＝不知道，按已上站对待）。false＝未上站（书文还没发，待审格先挂着） */
export interface ProofIndexEntry { n: number; released?: boolean }
export type ProofIndex = Record<string, Record<string, ProofIndexEntry>>;

export function parseProofIndex(raw: unknown): ProofIndex | null {
    const books = asRecord(asRecord(raw)?.books);
    if (!books) return null;
    const out: ProofIndex = {};
    for (const [book, chaps] of Object.entries(books)) {
        const c = asRecord(chaps);
        if (!c) continue;
        for (const [chap, e] of Object.entries(c)) {
            const r = asRecord(e);
            if (!r || typeof r.n !== 'number' || !Number.isFinite(r.n)) continue;
            (out[book] ??= {})[chap] = typeof r.released === 'boolean' ? { n: r.n, released: r.released } : { n: r.n };
        }
    }
    return out;
}

let proofIndexP: Promise<ProofIndex | null> | null = null;

/** 取 COS 上的待审单总表（同一页面只取一次）；取不到给 null */
export function loadProofIndex(fetchImpl: typeof fetch = fetch, base = PROOF_BASE): Promise<ProofIndex | null> {
    proofIndexP ??= (async () => {
        try {
            const res = await fetchImpl(`${base}/index.json`);
            return res.ok ? parseProofIndex(await res.json()) : null;
        } catch {
            return null;
        }
    })();
    return proofIndexP;
}

/** 测试用：清掉缓存 */
export function resetProofIndexCache(): void { proofIndexP = null; }

/** 某章在总表里的状态：open＝还有待审格；done＝在表里、0 格；unknown＝总表取不到或没列这一章（退回 book-text 的判断） */
export function proofState(index: ProofIndex | null, book: string, chap: string): 'open' | 'done' | 'unknown' {
    const e = index?.[book]?.[chap];
    if (!e) return 'unknown';
    return e.n > 0 ? 'open' : 'done';
}

/**
 * 阅读页要不要请读者去校对这一章（GUJI-683）：
 * - COS 总表列了这一章：n>0 请（yes），n=0 不请（no）；
 * - 总表取到了却没列这一章：这一章没有发待审单（如只标了 proofing、单子还没发），不请——点进去会是空页；
 * - 总表取不到：退回 book-text，章条目 `proofing: true` 且声明了 `pending_file` 时，交给调用方去取待审单看清没清空。
 */
export function proofInvite(index: ProofIndex | null, book: string, stem: string, chapter: unknown): 'yes' | 'no' | { pendingFile: string } {
    const state = proofState(index, book, stem);
    if (state !== 'unknown') return state === 'open' ? 'yes' : 'no';
    if (index) return 'no';
    if (!isProofingChapter(chapter)) return 'no';
    const pendingFile = asRecord(chapter)?.pending_file;
    return typeof pendingFile === 'string' ? { pendingFile } : 'no';
}

export const PENDING_INDEX_API = '/api/pending-index';

/** 现算的各章剩余格数（`/api/pending-index`，按事件现算）：取不到给 null，页面沿用发站时的静态总表 */
export async function loadLiveCounts(book: string, fetchImpl: typeof fetch = fetch, api = PENDING_INDEX_API): Promise<Record<string, number> | null> {
    if (!/^[\w-]+$/.test(book)) return null;
    try {
        const res = await fetchImpl(`${api}?book=${encodeURIComponent(book)}`);
        if (!res.ok) return null;
        const c = asRecord(asRecord(await res.json())?.counts);
        if (!c) return null;
        const out: Record<string, number> = {};
        for (const [vol, n] of Object.entries(c)) if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[vol] = n;
        return out;
    } catch {
        return null;
    }
}

/** 把现算的剩余格数盖到总表上：总表里已有的章改 n，没算到的章沿用静态数；总表没列、但现算有待审格（n>0）的章补进去
 *  （发站后新挂上来的待审格，如复核回来的 recheck，静态总表里没有这一章，不补就在目录和合审里整册看不到）。不改入参 */
export function applyLiveCounts(index: ProofIndex | null, book: string, counts: Record<string, number> | null, shipped?: ReadonlySet<string> | null): ProofIndex | null {
    if (!index || !counts) return index;
    const chaps = index[book] ?? {};
    const next: Record<string, ProofIndexEntry> = {};
    for (const [vol, e] of Object.entries(chaps)) next[vol] = vol in counts ? { ...e, n: counts[vol] } : e;
    // 总表带了 released 标记（新版同步脚本）时，没列的章＝书文还没上站（章不在 index.json 里就没有上站的依据）；老总表没有标记，不猜
    const flagged = Object.values(chaps).some(e => typeof e.released === 'boolean');
    for (const [vol, n] of Object.entries(counts)) if (!(vol in next) && n > 0) next[vol] = flagged ? { n, released: false } : { n };
    // 书文章目录（shipped＝线上已发的章）读到了就以它为准：总表只列同步当时还有待审格的册，没列不等于没上站（12-28 07、08、10、18、99 册被误标）。
    // 章目录读不到（null／没传）时不动上面按总表判的结果；读到了就不再猜（老总表没标记也照章目录判）
    if (shipped) {
        const has = (vol: string) => [...shipped].some(k => sameChapter(k, vol));
        for (const [vol, e] of Object.entries(next)) {
            if (has(vol)) { if (e.released === false) { const { released: _r, ...rest } = e; next[vol] = { ...rest, released: true }; } }
            else next[vol] = { ...e, released: false };
        }
    }
    return { ...index, [book]: next };
}

/** 总表（发站时生成）＋现算的剩余格数：精校页打开就是现算的数，不先显示一个偏大的静态数再一路往下掉。现算取不到时就是静态总表 */
export async function loadProofIndexLive(book: string, loadShipped?: () => Promise<ReadonlySet<string> | null>): Promise<ProofIndex | null> {
    const [index, counts, shipped] = await Promise.all([loadProofIndex(), loadLiveCounts(book), loadShipped ? loadShipped().catch(() => null) : null]);
    return applyLiveCounts(index, book, counts, shipped);
}

export const PENDING_API = '/api/pending';

/**
 * 取一章现行待审单：只读 `/api/pending`（由条目现拼，撤下一格、加一格当场生效）。
 * 没有或读不到给 null——不再退回 COS 的 `<章>.pending.json`（整张单已停导出，那里只剩旧数据，会把已裁定的格再显示出来）。
 * 坏参数不发请求。
 */
export async function loadPendingDoc(book: string, vol: string, fetchImpl: typeof fetch = fetch, api = PENDING_API): Promise<unknown> {
    if (!/^[\w-]+$/.test(book) || !SAFE_FILE.test(vol)) return null;
    const url = `${api}?book=${encodeURIComponent(book)}&vol=${encodeURIComponent(vol)}`;
    // 503／网络错是暂时读不到（接口不缓存它）：再取一次；404 是这章确实没有待审，不重试
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetchImpl(url);
            if (res.ok) {
                const doc = await res.json();
                if (doc && typeof doc === 'object' && Array.isArray((doc as { cells?: unknown }).cells)) return doc;
                return null;
            }
            if (res.status < 500) return null;
        } catch { /* 网络错：重试一次 */ }
        if (attempt === 0) await new Promise(r => setTimeout(r, 400));
    }
    return null;
}

const isBox = (v: unknown): v is Box =>
    Array.isArray(v) && v.length === 4 && v.every(n => typeof n === 'number' && Number.isFinite(n)) && v[2] > 0 && v[3] > 0;

const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * 待审单 → 待审格列表。Worker 只给「开着且没落定」的格（落定与关掉的在 Worker 就不给了），所以这里不再按 `review` 删格：
 * 重开／补候选字／AI 放行重核的条目，doc 里还留着早先的 `review: 'human'`（12-24 实测 17 格），按它删会把该用户点的格藏起来、
 * 而 Worker 的剩余格数还在算它们。坏数据不抛 */
export function parsePending(raw: unknown): PendingData {
    const o = asObject(raw);
    const rawList = Array.isArray(raw) ? raw : o?.cells;
    // 规范（book-text#148）格号键叫 `cell`；mock 与旧样张叫 `a`，两种都收
    const list = (Array.isArray(rawList) ? rawList : []).map(item => {
        const it = asObject(item);
        return it && typeof it.a !== 'string' && typeof it.cell === 'string' ? { ...it, a: it.cell } : item;
    });
    const boxes = new Map<string, Box>();
    const extras = new Map<string, unknown>();
    for (const item of list) {
        const it = asObject(item);
        if (it && typeof it.a === 'string' && isBox(it.box)) boxes.set(it.a, it.box);
        if (it && typeof it.a === 'string') extras.set(it.a, it);
    }
    const cells: PendingCell[] = [];
    for (const cell of parseProof(list).cells.values()) {
        const box = boxes.get(cell.a);
        cells.push({ a: cell.a, ...(cell.c ? { c: cell.c } : {}), ...(cell.cand ? { cand: cell.cand } : {}), ...(box ? { box } : {}), ...parseExtras(extras.get(cell.a)) });
    }
    const sentByCell = new Map<string, PendingSent>();
    for (const sn of parseSent(o?.sent)) for (const a of sn.cells) if (!sentByCell.has(a)) sentByCell.set(a, sn);
    if (sentByCell.size) for (const c of cells) { const sn = sentByCell.get(c.a); if (sn) c.sent = sn; }
    const released = (Array.isArray(o?.released) ? (o!.released as unknown[]) : []).flatMap(x => {
        const r = asObject(x);
        const ai = parseAi(r?.ai);
        return r && isU(r.u) && ai ? [{ u: r.u as number, ...(str(r.book) ? { book: str(r.book) } : {}), ai }] : [];
    });
    return { cells, released };
}

/**
 * 框几何（cord 页 `frames[]` 表＋`cells[].fr` 下标，旧版直接写对象；canvas 坐标、左上原点；cv `frame_detect` 找到的框）：
 * `s`＝书名框的八角轮廓（8 个点 x,y 依次排开，共 16 个数）；`c`＝圈 [圆心 x, 圆心 y, 半径]。校对页裁图时据此抹掉框线。
 */
export interface FrameGeom { k: 's' | 'c'; p: number[] }

export function parseFrame(raw: unknown): FrameGeom | null {
    const o = asObject(raw);
    if (!o || !Array.isArray(o.p)) return null;
    const p = o.p as unknown[];
    const nums = p.every(v => typeof v === 'number' && Number.isFinite(v));
    if (o.k === 's' && p.length === 16 && nums) return { k: 's', p: p as number[] };
    if (o.k === 'c' && p.length === 3 && nums && (p[2] as number) > 0) return { k: 'c', p: p as number[] };
    return null;
}

/** 一格切分的上、下边（cord v0.5 `cells[].cut`）：两条折线，从左到右，canvas 坐标、左上原点；左右边是连端点的直线 */
export interface CutLines { t: [number, number][]; b: [number, number][] }

/** cord 的 `cut` → CutLines；坏数据（点数不对、x 不递增）返回 null */
export function parseCutLines(raw: unknown): CutLines | null {
    const o = asObject(raw);
    const line = (l: unknown): [number, number][] | null => {
        if (!Array.isArray(l) || l.length < 2 || l.length > 64) return null;
        const out: [number, number][] = [];
        for (const p of l) {
            if (!Array.isArray(p) || p.length !== 2 || !p.every(v => typeof v === 'number' && Number.isFinite(v))) return null;
            if (out.length && !(p[0] > out[out.length - 1][0])) return null;
            out.push([p[0], p[1]]);
        }
        return out;
    };
    const t = line(o?.t), b = line(o?.b);
    return t && b ? { t, b } : null;
}

export interface CordIndex {
    boxes: Map<string, Box>;
    /** 字格永久编号 u → 框（册内唯一；cord 的格带 `u` 才有）。格号会随主切分／alt-view 错开 1–2 格，有 u 先按 u 取框（12-23，脉经 1 册 11、14 页） */
    byU?: Map<number, { a: string; box: Box }>;
    /** 页序 → 该页现行切分指纹（cord 页的 cells_sha；带 @alt 表示该页有两套切分）。旧 cord 没有＝不知道 */
    pageSha?: Map<number, string>;
    /** 格位 → 框几何（只有 cv 认出在框里的格才有） */
    frames?: Map<string, FrameGeom>;
    /** 格位 → 切分的上下切缝（cord v0.5 `cells[].cut`，只有上或下边是折线的格才有；canvas 坐标、左上原点） */
    cuts?: Map<string, CutLines>;
    /** 页序 → IIIF 页序与 canvas 宽高（坐标系的宽高，用来换算原图缩放、在整页上画框） */
    pages: Map<number, { seq: string; width: number; height: number }>;
    /** IIIF 册目录（canvas id `…/iiif/<书>/canvas/<册>/<页序>` 里的册，如 '01'）；URL 上的 vol01 不是它，取不到就是 null */
    iiifVol: string | null;
}

/** cord.json（guji-cord）→ 格位到框、页到 IIIF 页序。坏数据不抛 */
export function parseCord(raw: unknown): CordIndex {
    const out: CordIndex = { boxes: new Map(), byU: new Map(), pageSha: new Map(), frames: new Map(), cuts: new Map(), pages: new Map(), iiifVol: null };
    const pages = asObject(raw)?.pages;
    for (const p of Array.isArray(pages) ? pages : []) {
        const po = asObject(p);
        if (!po) continue;
        const page = Number(po.page);
        const canvas = asObject(po.canvas);
        const seq = canvas?.seq;
        if (out.iiifVol === null && typeof canvas?.id === 'string') {
            out.iiifVol = /\/iiif\/[^/]+\/canvas\/([^/]+)\/[^/]+$/.exec(canvas.id)?.[1] ?? null;
        }
        if (Number.isInteger(page) && (typeof seq === 'string' || typeof seq === 'number') && String(seq) !== '') {
            const width = Number(canvas?.width ?? asObject(po.image)?.width);
            const height = Number(canvas?.height ?? asObject(po.image)?.height);
            const pos = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
            out.pages.set(page, { seq: String(seq), width: pos(width), height: pos(height) });
        }
        if (Number.isInteger(page) && typeof po.cells_sha === 'string' && po.cells_sha) out.pageSha!.set(page, po.cells_sha);
        const table = Array.isArray(po.frames) ? po.frames : [];    // 页内框几何表；格的 fr 写下标（旧写法是整份对象，两种都认）
        for (const c of Array.isArray(po.cells) ? po.cells : []) {
            const co = asObject(c);
            if (co && typeof co.a === 'string' && isBox(co.box)) out.boxes.set(co.a, co.box);
            if (co && typeof co.a === 'string' && Number.isInteger(co.u) && (co.u as number) >= 0 && isBox(co.box) && !out.byU!.has(co.u as number)) out.byU!.set(co.u as number, { a: co.a as string, box: co.box });
            const raw = co ? (typeof co.fr === 'number' ? table[co.fr] : co.fr) : null;
            const fr = co && typeof co.a === 'string' ? parseFrame(raw) : null;
            if (co && fr) out.frames!.set(co.a as string, fr);
            const cut = co && typeof co.a === 'string' && co.cut ? parseCutLines(co.cut) : null;
            if (co && cut) out.cuts!.set(co.a as string, cut);
        }
    }
    return out;
}

/**
 * 书影页对到 cord 的页序。cord 的 canvas.seq 与 manifest 的 canvas 编号通常相同；
 * 但有的书（史记）manifest 用半叶编号（0006a、0006c…），cord 用扫描顺序号（0001…），seq 一个也对不上。
 * 此时若两边页数相同，按顺序对位（第 N 个 canvas ＝ cord 第 N 页），并要求 canvas 宽高与 cord 一致（有就核）。
 * 返回 cord seq → 书影页；对不上的页不返回。
 */
export function alignFacsToCord<F extends { seq?: string; width?: number; height?: number }>(facs: F[], cord: CordIndex | null): Map<string, F> {
    const out = new Map<string, F>();
    const bySeq = new Map<string, F>();
    for (const f of facs) if (f.seq) bySeq.set(f.seq, f);
    const entries = cord ? [...cord.pages.entries()].sort((a, b) => a[0] - b[0]) : [];
    // 只有每一页的 seq 都对得上才原样：半叶编号的书第 1 页（封面）常是 0001，与 cord 巧合相同，
    // 只对上几页就当成对得上，后面的页全部取不到书影（康熙字典 12-21）
    const allDirect = entries.every(([, p]) => bySeq.has(p.seq));
    if (!cord || allDirect || entries.length !== facs.length) {
        for (const f of facs) if (f.seq) out.set(f.seq, f);   // 原样：seq 相同，或没法按顺序对位
        return out;
    }
    entries.forEach(([, p], i) => {
        const f = facs[i];
        const sizeOk = !(p.width > 0 && p.height > 0 && f.width && f.height) || (Math.abs(f.width - p.width) <= 2 && Math.abs(f.height - p.height) <= 2);
        const hit = sizeOk ? f : bySeq.get(p.seq);   // 尺寸对不上的页只认 seq 相同的
        if (hit) out.set(p.seq, hit);
    });
    return out;
}

export interface CellCrop {
    box: Box;
    /** IIIF 页序，用来在册的书影里找原页图 */
    seq: string;
    /** box 所在坐标系的页宽（canvas 宽）；0＝不知道，按原图宽与 canvas 同比例 */
    canvasWidth: number;
    /** canvas 高；0＝不知道（整页画框时按图的宽高比推） */
    canvasHeight?: number;
    /** true＝box 不是实测的，是按同列相邻字推算的（排除格 crop_defect 没有自己的坐标）；页面上只当位置参考 */
    estimated?: boolean;
    /** 这一格在 cv 认出的框（书名框、圈）里：裁图时把框线抹掉（用户 12-20 定：显示字图要把八角框切掉） */
    frame?: FrameGeom;
    /** 框可能已过期（条目带的框与 cord 页的切分指纹不等；或该页有两套切分、框是按格号取的）：卡上提示，不挡操作 */
    stale?: boolean;
    /** 框从哪来：item＝条目旧型 box；cutbox＝条目带的框；cord＝发布的 cord（按 u 或格号）；est＝推算 */
    boxFrom?: 'item' | 'cutbox' | 'cord' | 'est';
    /** 这一格切分的上下切缝（cord v0.5 `cut`；只在框取自 cord 且不过期时带） */
    cut?: CutLines;
    /** cord 这页现行的切分指纹（`cells_sha`）；调整切分的票带上，下游判是否已重切 */
    pageSha?: string;
}

/** 这一页在 cord 里的 IIIF 页序与 canvas 尺寸；没有框也能整页看图 */
export function resolvePage(cell: { a: string }, cord: CordIndex | null): { seq: string; width: number; height: number } | null {
    return cord?.pages.get(Number(rawA(cell.a).split(':')[0])) ?? null;
}

const median = (xs: number[]): number => {
    const s = [...xs].sort((p, q) => p - q);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * 没有自己坐标的格（排除格）：用 cord 里同页同列、有框的邻格推算——x、宽、高取同列中位数，竖向按格序线性内插（只有一侧邻格就按平均格距外推）。
 * 同列一个框都没有返回 null（调用方退回整页显示）。夹注半格（4a／4b）用所在序号。
 */
export function estimateBox(a: string, cord: CordIndex): Box | null {
    const m = /^(\d+):(\d+):(-?\d+)[a-z]?(?:\.[1-9])?$/.exec(rawA(a));   // 叠格 .n 与整格同位置：估框时同看作该格号
    if (!m) return null;
    const [, pg, col, nStr] = m;
    const n = Number(nStr);
    const peers: { n: number; box: Box }[] = [];
    for (const [k, box] of cord.boxes) {
        const mk = /^(\d+):(\d+):(\d+)$/.exec(k);   // 只用整格做参照
        if (mk && mk[1] === pg && mk[2] === col) peers.push({ n: Number(mk[3]), box });
    }
    if (!peers.length) return null;
    peers.sort((p, q) => p.n - q.n);
    const cx = median(peers.map(p => p.box[0] + p.box[2] / 2));
    const w = median(peers.map(p => p.box[2]));
    const h = median(peers.map(p => p.box[3]));
    const cy = (p: { n: number; box: Box }) => p.box[1] + p.box[3] / 2;
    const lo = [...peers].reverse().find(p => p.n < n);
    const hi = peers.find(p => p.n > n);
    let y: number;
    if (lo && hi) y = cy(lo) + ((cy(hi) - cy(lo)) * (n - lo.n)) / (hi.n - lo.n);
    else {
        const step = peers.length > 1 ? (cy(peers[peers.length - 1]) - cy(peers[0])) / (peers[peers.length - 1].n - peers[0].n) : h;
        const ref = lo ?? hi!;
        y = cy(ref) + step * (n - ref.n);
    }
    return [Math.round(cx - w / 2), Math.round(y - h / 2), Math.round(w), Math.round(h)];
}

/** 这一格能不能裁图：条目自带 box 优先；其次 cord 里按 u 找（有 u 且 cord 的格带 u）；再按格号；页序只能来自 cord，缺了就不裁 */
export function resolveCrop(cell: PendingCell, cord: CordIndex | null): CellCrop | null {
    if (!cord) return null;
    const ra = rawA(cell.a);
    const page = cord.pages.get(Number(ra.split(':')[0]));
    if (!page) return null;
    const pageNo = Number(ra.split(':')[0]);
    const sha = cord.pageSha?.get(pageNo);
    const byU = typeof cell.u === 'number' && Number.isInteger(cell.u) ? cord.byU?.get(cell.u) : undefined;
    const cut = cell.box ? null : cutBoxToBox(cell.cutbox, page.width, page.height);
    const box = cell.box ?? cut ?? byU?.box ?? cord.boxes.get(ra);
    if (box) {
        const frame = cut ? undefined : cord.frames?.get(cell.box ? ra : byU?.a ?? ra);
        // 过期提示（只在「知道」时才提示：旧 cord 没有 cells_sha 一律不提示）：
        //   条目带的框：取框时的切分指纹≠cord 页现行的；没带框、按格号取的：该页有两套切分（cells_sha 带 @alt），格号可能对着另一套
        const stale = cell.box ? false
            : cut ? !!cell.cutbox?.cells_sha && !!sha && cell.cutbox.cells_sha !== sha
                : !byU && !!sha && sha.includes('@alt');
        const boxFrom = cell.box ? 'item' as const : cut ? 'cutbox' as const : 'cord' as const;
        const cutLines = boxFrom === 'cord' && !stale ? cord.cuts?.get(byU?.a ?? ra) : undefined;
        return { box, seq: page.seq, canvasWidth: page.width, canvasHeight: page.height, ...(frame ? { frame } : {}), ...(stale ? { stale: true } : {}),
            boxFrom, ...(cutLines ? { cut: cutLines } : {}), ...(sha ? { pageSha: sha } : {}) };
    }
    // 格号不带 a/b 后缀、cord 只有 a／b 两个半格框（并排小字、备选列）：取两框外接，不要退回整列估位
    const pa = cord.boxes.get(`${ra}a`), pb = cord.boxes.get(`${ra}b`);
    if (pa || pb) {
        const bs = [pa, pb].filter((b): b is Box => !!b);
        const x0 = Math.min(...bs.map(b => b[0])), y0 = Math.min(...bs.map(b => b[1]));
        const x1 = Math.max(...bs.map(b => b[0] + b[2])), y1 = Math.max(...bs.map(b => b[1] + b[3]));
        return { box: [x0, y0, x1 - x0, y1 - y0], seq: page.seq, canvasWidth: page.width, canvasHeight: page.height, boxFrom: 'cord', ...(sha ? { pageSha: sha } : {}) };
    }
    const est = estimateBox(ra, cord);
    return est ? { box: est, seq: page.seq, canvasWidth: page.width, canvasHeight: page.height, estimated: true, boxFrom: 'est', ...(sha ? { pageSha: sha } : {}) } : null;
}

/** 同页其他格的框与切缝（精细调整对话框里淡灰显示做参照）；不含本格 */
export function pageNeighbors(cell: { a: string }, cord: CordIndex | null): { a: string; box: Box; cut?: CutLines }[] {
    if (!cord) return [];
    const ra = rawA(cell.a);
    const pg = ra.split(':')[0];
    const out: { a: string; box: Box; cut?: CutLines }[] = [];
    for (const [a, box] of cord.boxes) {
        if (a === ra || a.split(':')[0] !== pg) continue;
        const cut = cord.cuts?.get(a);
        out.push({ a, box, ...(cut ? { cut } : {}) });
    }
    return out;
}

/** 裁剪源矩形（原图像素）。natW 是实际加载到的原页图宽；四周留 pad 比例的边，夹在图内 */
export function cropRect(crop: CellCrop, natW: number, natH: number, pad = 0.35): [number, number, number, number] {
    const k = crop.canvasWidth > 0 ? natW / crop.canvasWidth : 1;
    const [x, y, w, h] = crop.box.map(n => n * k) as Box;
    const px = w * pad;
    const py = h * pad;
    const x0 = Math.max(0, x - px);
    const y0 = Math.max(0, y - py);
    const x1 = Math.min(natW, x + w + px);
    const y1 = Math.min(natH, y + h + py);
    return [x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)];
}

/** 这一格本身在 cropRect 裁出的图里的位置（裁图像素，未缩放）：卡片在带四周的裁图上框出实际识别范围 */
export function boxInCrop(crop: CellCrop, natW: number, natH: number, pad = 0.35): [number, number, number, number] {
    const k = crop.canvasWidth > 0 ? natW / crop.canvasWidth : 1;
    const [x, y, w, h] = crop.box.map(n => n * k) as Box;
    const [sx, sy] = cropRect(crop, natW, natH, pad);
    return [x - sx, y - sy, w, h];
}

// ---- 找到该册的待审章 ----

const asRecord = (v: unknown): Record<string, unknown> | null => asObject(v);

/** 章条目是否开着精校：只认 `chapters[].proofing === true`（book-text#148，不从版本号推）。阅读页横幅也走这里 */
export const isProofingChapter = (ch: unknown): boolean => asRecord(ch)?.proofing === true;

/** 章：`proofing: true` 且声明了 `pending_file` 的里，按 vol／key／id／文件名主干对上 `vol`；只有一个时就是它 */
export function pickProofingChapter(index: unknown, vol: string): Record<string, unknown> | null {
    const chapters = asRecord(index)?.chapters;
    const cands = (Array.isArray(chapters) ? chapters : [])
        .map(asRecord)
        .filter((c): c is Record<string, unknown> => !!c && isProofingChapter(c) && typeof c.pending_file === 'string');
    const stem = (v: unknown) => (typeof v === 'string' ? v.replace(/\.[^.]+$/, '') : '');
    const hit = cands.find(c => c.vol === vol || c.key === vol || c.id === vol || stem(c.file) === vol || stem(c.pending_file) === vol)
        // 册号位数不同（/1、/01、/001）也认成同一章（用户 11-27 册号位数统一）
        ?? cands.find(c => sameChapter(stem(c.file), vol) || sameChapter(stem(c.pending_file), vol));
    return hit ?? (cands.length === 1 ? cands[0] : null);
}

/** 文件名去扩展名后等于 vol 的章（不看 proofing 标记）：COS 上有待审单时用 */
export function pickChapterByStem(index: unknown, vol: string): Record<string, unknown> | null {
    const chapters = asRecord(index)?.chapters;
    const stem = (v: unknown) => (typeof v === 'string' ? v.replace(/\.[^.]+$/, '') : '');
    const list = (Array.isArray(chapters) ? chapters : []).map(asRecord);
    return list.find((c): c is Record<string, unknown> => !!c && stem(c.file) === vol)
        ?? list.find((c): c is Record<string, unknown> => !!c && sameChapter(stem(c.file), vol)) ?? null;
}

/**
 * 地址里的册号换成总表里的写法：总表有这一章就原样；没有且是纯数字，就找数值相同的那一章（`/1`、`/01` → `001`）。
 * 找不到（或总表取不到）原样返回。合审 `_all` 不动。用户 11-27 定册号位数按全书册数统一，迁移前后的链接都要能打开。
 */
export function canonicalProofVol(index: ProofIndex | null, book: string, vol: string): string {
    const chaps = index?.[book];
    if (!chaps || vol in chaps || isAllVol(vol)) return vol;
    return Object.keys(chaps).find(k => sameChapter(k, vol)) ?? vol;
}

/** 版本顺序：original 在前，其余照 manifest 的顺序 */
export function versionKeys(manifest: unknown): string[] {
    const versions = asRecord(manifest)?.versions;
    const keys = (Array.isArray(versions) ? versions : []).map(asRecord).flatMap(v => (v && typeof v.key === 'string' ? [v.key] : []));
    return [...keys.filter(k => k === 'original'), ...keys.filter(k => k !== 'original')];
}

/** 字 id（页:列:格）→ 机器读字，取自 char_file（经 adaptCharCord）。坏数据返回空表，不抛 */
export function charMapOf(charRaw: unknown, cordRaw: unknown): Map<string, string> {
    const out = new Map<string, string>();
    try {
        for (const pg of adaptCharCord(charRaw, cordRaw)) {
            for (const col of pg.columns) for (const ch of col.chars) if (ch.id && ch.char) out.set(ch.id, ch.char);
        }
    } catch { /* 当没有 */ }
    return out;
}

// ---- 上下文 ----

/** char_file 里没定字的格写的占位符 */
export const LACUNA = '□';
/** 整理本占位：〓（换字占位）、▣（以图代字）。文本层在机器没定字的格里留着它们，不是机器读到的字（ZM 11-18） */
export const PLACEHOLDERS: ReadonlySet<string> = new Set([LACUNA, '〓', '▣']);
/** 这一格的文本是不是「没有字」：空、缺字□、整理本占位〓▣ */
export const isPlaceholder = (c: string | undefined | null): boolean => !c || PLACEHOLDERS.has(c);

/** 一个字位：格号与这一格现在的字（char_file 里的字；待审格就是机器读的字） */
export interface ReadSlot { a: string; c: string; /** char 文件里这格的字格永久编号（和 cord 框同一次切分） */ u?: number; /** 点校标在这字前、后的标点（punct_file；没标点就没有） */ pre?: string; post?: string }

/** 格号「页:列:格[a|b]」（格可为 -1：抬头格，框外上方）→ [页, 列]；不合式返回 null */
export function pageColOf(a: string): [number, number] | null {
    const m = /^(\d+):(\d+):-?\d+[a-z]?(?:\.[1-9])?$/.exec(rawA(a));
    return m ? [Number(m[1]), Number(m[2])] : null;
}

/** char_file → 全册阅读顺序（页升序、列升序即从右到左、列内照文件顺序；有表格的页列也照文件顺序）。坏数据返回空表，不抛 */
export function readingOrder(charRaw: unknown): ReadSlot[] {
    const out: ReadSlot[] = [];
    const pages = asObject(charRaw)?.pages;
    const list = (Array.isArray(pages) ? pages : []).map(asObject).filter((p): p is Record<string, unknown> => !!p);
    const sorted = [...list].sort((x, y) => (Number(x.page) || 0) - (Number(y.page) || 0));
    for (const p of sorted) {
        const cols = (Array.isArray(p.columns) ? p.columns : []).map(asObject).filter((c): c is Record<string, unknown> => !!c);
        // 有表格短行的页照文件的先后：表格的列号另成一套（7 位），按列号排会把表后面的正文排到表前面
        const ordered = cols.some((c) => c.kind === 'table') ? cols : [...cols].sort((x, y) => (Number(x.col) || 0) - (Number(y.col) || 0));
        for (const col of ordered) {
            for (const cell of Array.isArray(col.cells) ? col.cells : []) {
                const co = asObject(cell);
                if (co && typeof co.a === 'string' && pageColOf(co.a)) out.push({ a: co.a, c: typeof co.c === 'string' ? co.c : '', ...(isU(co.u) ? { u: co.u } : {}) });
            }
        }
    }
    return out;
}

export interface CellContext {
    before: ReadSlot[];
    after: ReadSlot[];
    /** 本位自己（带它前后的标点） */
    self?: ReadSlot;
}

/** 本位前后各 n 个字，跨列、跨页补够（同控制台审阅卡的口径）。本位不在阅读顺序里返回 null */
export function contextAround(order: ReadSlot[], pos: Map<string, number>, a: string, n = 10): CellContext | null {
    const i = pos.get(a);
    if (i === undefined) return null;
    return { before: order.slice(Math.max(0, i - n), i), after: order.slice(i + 1, i + 1 + n), self: order[i] };
}

/**
 * 把这一章已有的标点（book-text 的 punct_file，guji-punct）挂到阅读顺序的字位上：句读、引号、书名号等 kind=point 的，
 * pos=before 挂在字前、after 挂在字后；分段（break）、标题（heading）不挂。锚点有 u 且 char 有 u 按 u 找格（同 manager layer_u.punct_cell），
 * 否则按 anchor 格号。坏数据、找不到的格跳过，不抛；返回新数组，不改原来的。
 */
export function attachPunct(order: ReadSlot[], punctRaw: unknown, charRaw: unknown): ReadSlot[] {
    const list = asObject(punctRaw)?.punctuations;
    if (!Array.isArray(list) || !list.length || !order.length) return order;
    const uToA = new Map<number, string>();
    for (const p of (asObject(charRaw)?.pages as unknown[] | undefined) ?? []) {
        for (const col of (asObject(p)?.columns as unknown[] | undefined) ?? []) {
            for (const cell of (asObject(col)?.cells as unknown[] | undefined) ?? []) {
                const co = asObject(cell);
                if (co && typeof co.a === 'string' && Number.isInteger(co.u)) uToA.set(co.u as number, co.a);
            }
        }
    }
    const pre = new Map<string, string>();
    const post = new Map<string, string>();
    for (const x of list) {
        const m = asObject(x);
        if (!m || m.kind !== 'point' || typeof m.mark !== 'string' || !m.mark.trim()) continue;
        const a = uToA.size && Number.isInteger(m.u) ? uToA.get(m.u as number) : typeof m.anchor === 'string' ? m.anchor : undefined;
        if (!a) continue;
        const into = m.pos === 'before' ? pre : post;
        into.set(a, (into.get(a) ?? '') + m.mark);
    }
    if (!pre.size && !post.size) return order;
    return order.map(s => (pre.has(s.a) || post.has(s.a) ? { ...s, ...(pre.has(s.a) ? { pre: pre.get(s.a) } : {}), ...(post.has(s.a) ? { post: post.get(s.a) } : {}) } : s));
}

/**
 * 票里的字格编号 u 与框是否同源。u 来自待审条目，框默认按格号 `a` 去 cord 里查；
 * cord 与 char 是同一次切分的产物，所以 char 里 `a` 这一格的 u 必须等于条目的 u。
 * 对不上（有 alt 列的页换过切分：条目的 u 取自新 char，框却是旧主切框）就是冲突：这张票不能交，交了会按 u 绑错框。
 * 条目自带框（cell.box）时 u 与框同出一源，不查；没有 char 或条目没有 u 时查不了，当不冲突。
 * 返回 conflict 与 uBox（框所在切分里这一格的 u，提交时随票带上，服务端再核一次）。
 */
export function cutConflict(cell: { a: string; u?: number; box?: Box }, order: ReadSlot[], pos: Map<string, number>): { conflict: boolean; uBox?: number } {
    if (cell.box || !isU(cell.u) || !order.length) return { conflict: false };
    const i = pos.get(rawA(cell.a));
    const slot = i === undefined ? undefined : order[i];
    if (slot) return isU(slot.u) ? { conflict: slot.u !== cell.u, uBox: slot.u } : { conflict: false };
    // 夹注整格后来拆成半格（a／b）：卡还是旧的整格号（如 225:1:2），char 里同一个 u 在 225:1:2a／2b 上。
    // 格身份 u 没变、框也是同一次切分里的那半格，不算冲突（殿本 21 册 225:1:2、30 册 140:1:2 「卷」卡交不上，12-28）
    const ra = rawA(cell.a);
    const half = order.find(s => s.u === cell.u && (rawA(s.a) === `${ra}a` || rawA(s.a) === `${ra}b`));
    if (half) return { conflict: false, uBox: half.u };
    // char 里没有这个格号：条目的 u 若在别的格号上，也是两次切分对不上
    const elsewhere = order.some(s => s.u === cell.u);
    return { conflict: elsewhere };
}

export function positionIndex(order: ReadSlot[]): Map<string, number> {
    return new Map(order.map((s, i) => [s.a, i]));
}

export interface ProofingDeps {
    getManifest: (id: string) => Promise<unknown>;
    getIndex: (id: string, key: string) => Promise<unknown>;
    getFile: (id: string, key: string, file: string) => Promise<unknown>;
    /** 中心库发到 COS 的待审单（`proof/<书>/<章>.pending.json`）；取不到给 null（页面回 none）；不再按 book-text 章条目的 pending_file 读旧单 */
    getCosPending?: (book: string, vol: string) => Promise<unknown>;
}

export type ProofingLoad =
    | { status: 'ok'; pending: PendingData; cord: CordIndex | null; versionKey: string; pendingFile: string; order: ReadSlot[]; chapterTitle?: string }
    | { status: 'none' | 'error' };

const SAFE_FILE = /^[\w.-]+$/;

/** 文件名里的章号写法互认（001／01／1）：数据站上的章目录写 001.char.json、文件实际是 01.char.json 时不至于取不到（史記 11-27 起）。先取原名，404/出错再试别的写法 */
export function chapterFileVariants(file: string): string[] {
    const m = /^(\d{1,3})(\..+)$/.exec(file);
    if (!m) return [file];
    const n = String(Number(m[1]));
    const all = [file, ...[n, n.padStart(2, '0'), n.padStart(3, '0')].map(x => x + m[2])];
    return [...new Set(all)];
}

async function getChapterFile(deps: ProofingDeps, book: string, key: string, file: string): Promise<unknown> {
    for (const f of chapterFileVariants(file)) {
        const raw = await deps.getFile(book, key, f).catch(() => null);
        if (raw) return raw;
    }
    return null;
}

/**
 * 一章 cord 的候选文件，先瘦身的阅读副本（reader_cord_file，约全本的六成、CDN 上常驻），再全本 cord_file。
 * 全本 1.6MB 冷取时 data 站会 522 超时，取不到 cord 整页图和裁图全没有（12-17 第 3 册「这格没有页图」）；两份的页序与格框一致。
 */
function cordFilesOf(chapter: Record<string, unknown>): string[] {
    const ok = (k: string) => (typeof chapter[k] === 'string' && SAFE_FILE.test(chapter[k] as string) ? (chapter[k] as string) : null);
    return [...new Set([ok('reader_cord_file'), ok('cord_file')].filter((f): f is string => !!f))];
}

/** 按顺序取，第一个取到的就用；都取不到给 null */
async function getFirstChapterFile(deps: ProofingDeps, book: string, key: string, files: string[]): Promise<unknown> {
    for (const f of files) {
        const raw = await getChapterFile(deps, book, key, f);
        if (raw) return raw;
    }
    return null;
}

/** 只取一册的 cord（格坐标与页序），给不读待审单的页（形近字簇页）按坐标截字用；取不到给 null，不抛 */
export async function loadCord(deps: Omit<ProofingDeps, 'getCosPending'>, book: string, vol: string): Promise<CordIndex | null> {
    try {
        const manifest = await deps.getManifest(book).catch(() => null);
        for (const versionKey of versionKeys(manifest)) {
            const index = await deps.getIndex(book, versionKey).catch(() => null);
            const chapter = pickChapterByStem(index, vol);
            const files = chapter ? cordFilesOf(chapter) : [];
            if (!files.length) continue;
            const raw = await getFirstChapterFile(deps as ProofingDeps, book, versionKey, files);
            if (raw) return parseCord(raw);
        }
    } catch { /* 取不到就没有 */ }
    return null;
}

/** 取待审单与（若有）cord、char。没有该册、没声明、取不到都不抛，回 status */
export async function loadProofing(deps: ProofingDeps, book: string, vol: string): Promise<ProofingLoad> {
    try {
        // 待审单只读现拼的 /api/pending（getCosPending）；没有就是没有，不再按 book-text 章条目的 pending_file 退回旧整张单
        const cosRaw = deps.getCosPending && SAFE_FILE.test(vol) ? await deps.getCosPending(book, vol).catch(() => null) : null;
        if (!cosRaw) return { status: 'none' };
        const manifest = await deps.getManifest(book).catch(() => null);
        for (const versionKey of versionKeys(manifest)) {
            // 某一版本的目录取不到不挡其他版本
            const index = await deps.getIndex(book, versionKey).catch(() => null);
            const chapter = pickChapterByStem(index, vol);
            const pendingFile = `${vol}.pending.json`;
            if (!chapter || !SAFE_FILE.test(pendingFile)) continue;
            const named = (k: string) => (typeof chapter[k] === 'string' && SAFE_FILE.test(chapter[k] as string) ? (chapter[k] as string) : null);
            const cordFiles = cordFilesOf(chapter);
            const charFile = named('char_file');
            // 已标点的章：上下文带上标点（阅读器瘦身副本小一些、读过的人浏览器里也可能已有，优先用它）
            const punctFile = named('reader_punct_file') ?? named('punct_file');
            const [pendingRaw, cordRaw, charRaw, punctRaw] = await Promise.all([
                cosRaw,
                cordFiles.length ? getFirstChapterFile(deps, book, versionKey, cordFiles) : null,
                charFile ? getChapterFile(deps, book, versionKey, charFile) : null,
                charFile && punctFile ? getChapterFile(deps, book, versionKey, punctFile) : null,
            ]);
            const pending = parsePending(pendingRaw);
            // 规范的 pending 先不带 c／cand：机器读字从 char_file 补
            if (charRaw && pending.cells.some(c => !c.c)) {
                const chars = charMapOf(charRaw, null);
                // 缺字占位「□」（lacuna）和整理本占位〓▣都不算机器读到的字
                pending.cells = pending.cells.map(c => (c.c || isPlaceholder(chars.get(c.a)) ? c : { ...c, c: chars.get(c.a) }));
            }
            const chapterTitle = typeof chapter.title === 'string' && chapter.title.trim() ? chapter.title.trim() : undefined;
            const order = charRaw ? attachPunct(readingOrder(charRaw), punctRaw, charRaw) : [];
            return { status: 'ok', pending: holdConflicts(pending, order), cord: cordRaw ? parseCord(cordRaw) : null, versionKey, pendingFile, order, chapterTitle };
        }
        // COS 上有待审单、文本目录里却找不到这一章：照样给待审单，只是没有整页框和前后文
        return { status: 'ok', pending: parsePending(cosRaw), cord: null, versionKey: 'default', pendingFile: `${vol}.pending.json`, order: [] };
    } catch {
        return { status: 'error' };
    }
}

/**
 * 提交时一定会被 cutConflict 挡下的卡先收起、不给读者（GM 12-28：三史约 430 张卡所在页的书文还没跟着身份账换包，用户点了交不上）。
 * 只是不显示：中心库的卡照样开着，书文换好后自动回来。收起几张记在 `held`。
 */
export function holdConflicts(pending: PendingData, order: ReadSlot[]): PendingData {
    const pos = positionIndex(order);
    const cells = pending.cells.filter(c => !cutConflict(c, order, pos).conflict);
    const held = pending.cells.length - cells.length;
    return held ? { ...pending, cells, held } : pending;
}

// ---- 提交 ----

export const CELLREVIEW_API = '/api/cellreview';

/** figure：是图形，不是字（char v0.3 图片格，GUJI-742）：不带字，可带 alt（图形说明） */
/** unrec：认不出的字（char v0.5 `unk`，2026-11-13）：图上是个字、认不出、Unicode 没有；不带字，可带 unk（部件描述，如「左王右旦」） */
/** damaged：破损、阙字（2026-10-25）：录成阙字方框 □，可带一个字作「最像的字」 */
export type ReviewChoice = 'char' | 'none' | 'unsure' | 'cut' | 'jiazhu' | 'figure' | 'unrec' | 'damaged' | 'ai_confirm_none' | 'released_unsure';

/**
 * 选的字是从哪儿点来的（cv doc/research/人审找字-以字找字与异体族按图排序.md §5.3）：
 * cand 候选按钮、alt 相似字、machine 机器读字按钮、custom 自己写、preselect 确认预勾。
 * （symbol 是 10-20 版每卡常驻的特殊符号行留下的旧值，端点照收；10-21 撤掉了那一行，特殊符号改由 cv 作为候选给出。）
 * 只用来量「相似字有没有用」，不影响落裁决。
 */
export type PickSrc = 'cand' | 'alt' | 'machine' | 'custom' | 'preselect';
export interface Pick {
    src: PickSrc;
    /** 在那一排里排第几（从 1 起）；custom／preselect／symbol 没有 */
    rank?: number;
    /** 相似字从哪个近似字查来（alt 的 `p`） */
    pivot?: string;
}

/** Pick → 提交字段（与控制台 confirm payload 同名：pick_src／pick_rank／pivot） */
export function pickFields(pick?: Pick, candsBy?: string, shown?: boolean): { pick_src?: PickSrc; pick_rank?: number; pivot?: string; cands_by?: string; pick_shown?: boolean } {
    if (!pick) return {};
    return {
        pick_src: pick.src,
        ...(pick.rank !== undefined && Number.isInteger(pick.rank) && pick.rank > 0 ? { pick_rank: pick.rank } : {}),
        ...(pick.pivot && [...pick.pivot].length === 1 ? { pivot: pick.pivot } : {}),
        // 点的是 cands 候选按钮时，记下这张卡的候选表由谁出（pick_rank 即在 cands.list 里的名次）
        ...(pick.src === 'cand' && candsBy ? { cands_by: candsBy } : {}),
        // 点的候选按钮当时是否外显在卡上（名次 ≤ 外显个数；折在「更多」里的为 false）；只对 cands 候选有意义
        ...(pick.src === 'cand' && typeof shown === 'boolean' ? { pick_shown: shown } : {}),
    };
}

export interface ReviewDraft {
    book: string;
    vol: string;
    a: string;
    /** 待审条目 id 与版本（端点按条目记票，没有批号；缺 item 端点会拒） */
    /** 放行错判登记（已放行格没有条目，不带 item，要 a＋u；服务端把 note 写成 released_wrong） */
    kind?: 'released_wrong' | 'unk_desc';
    item?: string;
    ver?: number;
    /** 条目出卡时的页状态戳（单上有就原样带；见 PendingExtras.pageSha） */
    page_sha?: string;
    /** 字格永久编号（单上有就带；键不变，只进值） */
    u?: number;
    choice: ReviewChoice;
    char?: string;
    /** choice=figure 时的图形说明（可空；空时导出写「图形符号」） */
    alt?: string;
    /** choice=unrec 时的部件描述（可空；空时导出写「无法识别」） */
    unk?: string;
    note?: string;
    /** 「磨损、污渍」勾选：字认得出、照常定字，但这张图不入字形库、不当训练样本（沿用 manager／cv 的 no_glyph_lib 标记）；没勾不带 */
    no_glyph_lib?: boolean;
    /** 「异体字形」勾选：字认得出，但这个字形 Unicode 未收，所选的是最相近的字；字照写进正文，另标近似（沿用 manager 的 approx 标记，不当所选字的标准字形）；没勾不带 */
    approx?: boolean;
    /** 格式（判字的第二部分，独立于 choice）：字外面的线框。none＝人认为没有框（撤 cv 误检）；没标不带 */
    fmt?: CellFmt;
    /** 调整切分（seg/1，独立于 choice；docs/审阅卡切分调整-设计.md）：读者改过的这一格范围；没改不带 */
    seg?: SegVote;
    /** 提交时页面显示的机器读字 */
    shown?: string;
    /** 字从哪儿点来（见 Pick）；带了字（char）才带 */
    pick_src?: PickSrc;
    pick_rank?: number;
    pivot?: string;
    /** 点 cands 候选时，该卡 cands.by（候选表由哪套算法出） */
    cands_by?: string;
    /** 框所在切分里这格的 u（char 的 `a`→u）；与 u 不等服务端拒收，见 cutConflict */
    u_box?: number;
    /** 读者点下去那一刻（毫秒时间戳，浏览器本机钟）。排队重发、失败重试都沿用同一个值；服务端把比它自己收到时刻晚的压回收到时刻（12-22，以时间最新的人裁为准） */
    t?: number;
    /** 提交时卡上外显的候选字（按卡上顺序拼成串，≤8 字；折进「更多」的不算）；用来知道「都不是」排除了哪些候选 */
    cands_shown?: string;
    /** 网站构建号（NEXT_PUBLIC_WEB_COMMIT 前 40 位）；页面模板改版后可追口径，submitReview 自动补 */
    web_ver?: string;
    /** 这票是怎么交的：group＝「同字归并」卡上整组确认（读者看过每格裁图、剔除不对的格后一次交）；单格卡点的不带 */
    via?: 'group' | 'pair' | 'pair_undo';
    /** via=pair：字对簇的键（建议字＋书文字，如「蘇蓆」）、提交时簇里展示的格数、展示的格（格号，逗号分隔）；只作记录 */
    grp?: string;
    grp_n?: number;
    grp_shown?: string;
}

/** 卡上外显的候选字拼成串（最多 8 字），没有候选返回 undefined */
export function candsShownOf(chars: readonly string[]): string | undefined {
    const out = chars.filter(c => [...c].length === 1).slice(0, 8).join('');
    return out || undefined;
}

const WEB_VER = (process.env.NEXT_PUBLIC_WEB_COMMIT || '').slice(0, 40);

/** 提交一条意见；失败返回错误文案，成功返回 null。不抛 */
/** 单上这格的条目字段 → 提交字段（没有条目就空） */
export function itemFields(cell: { item?: string; itemVer?: number; pageSha?: string; u?: number }): { item?: string; ver?: number; page_sha?: string; u?: number } {
    return { ...(cell.item ? { item: cell.item, ...(cell.itemVer ? { ver: cell.itemVer } : {}), ...(cell.pageSha ? { page_sha: cell.pageSha } : {}) } : {}), ...uField(cell.u) };
}

export async function submitReview(draft: ReviewDraft, aid: string, fetchImpl: typeof fetch = fetch, retryDelayMs = 1500, timeoutMs?: number): Promise<string | null> {
    // 点选时刻：调用方（排队提交）点下去时就带了；没带的这里取现在。重试沿用同一个值
    const payload = { ...draft, t: draft.t ?? Date.now(), ...(draft.web_ver || !WEB_VER ? {} : { web_ver: WEB_VER }), aid };
    // 给了 timeoutMs（网页端 3 秒）：单次请求超时／断网即算失败，不重试，由界面右下角提示；
    // 但服务端明确回了 5xx（如 12-28 实测的 EdgeOne 545 边缘函数执行异常）说明请求已很快返回，重发一次便宜，同票同键幂等
    const once = async (): Promise<{ err: string | null; retry: boolean }> => {
        const ctl = timeoutMs ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
        try {
            const res = await fetchImpl(CELLREVIEW_API, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                ...(ctl ? { signal: ctl.signal } : {}),
            });
            let body: { success?: boolean; error?: string; award?: unknown } | null = null;
            try { body = await res.json(); } catch { /* 非 JSON：按状态码给文案 */ }
            if (res.ok && body?.success !== false) { announceAward(awardPoints(body)); return { err: null, retry: false }; }
            if (res.status === 429) return { err: '提交太频繁，请稍后再试', retry: false };
            return { err: body?.error || `提交失败（${res.status}）`, retry: res.status >= 500 };
        } catch {
            return { err: ctl?.signal.aborted ? '超时（3 秒没回应）' : '网络出错，请稍后再试', retry: !timeoutMs };
        } finally {
            if (timer) clearTimeout(timer);
        }
    };
    // 服务端 5xx／断网最多再试两次（隔 1.5、3 秒，别立刻重打同一个 KV 键）：同格同人覆盖旧票，重发不会多出一票。
    // 10-26 实测存票偶发 KvStore Put 超时（net_exception_timeout），一次重试不够，放宽到两次
    let r = await once();
    for (let i = 1; r.retry && i <= (timeoutMs ? 1 : 2); i++) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * i));
        r = await once();
    }
    return r.err;
}

/** 一次批量提交最多几票：页面按这个分块、一块一块顺序发（边缘函数 BATCH_MAX＝8；12-24 实测一个请求写超过 8 票会 524、后面的票丢） */
export const REVIEW_BATCH_MAX = 6;

/**
 * 批量提交（同字归并确认用）：一个请求交多票，边缘函数一次函数调用、一次验身份，逐票写库并逐票回结果。
 * 返回与 drafts 等长的错误文案数组（null＝这票交成了）；整批没发出去（超时、断网、限速、5xx）时每票都是同一条错误。
 * 每票各带自己的点选时刻 t（边缘函数用它定票 id，重发＝同一个 id，不会多出行）；重发时沿用原 t。不抛。
 */
export async function submitReviewBatch(drafts: ReviewDraft[], aid: string, fetchImpl: typeof fetch = fetch, timeoutMs = 20000, retryDelayMs = 1500): Promise<(string | null)[]> {
    if (!drafts.length) return [];
    const all = (e: string) => drafts.map(() => e);
    if (drafts.length > REVIEW_BATCH_MAX) return all(`一次最多交 ${REVIEW_BATCH_MAX} 格`);
    const now = Date.now();
    const body = JSON.stringify({ aid, votes: drafts.map(d => ({ ...d, t: d.t ?? now, ...(d.web_ver || !WEB_VER ? {} : { web_ver: WEB_VER }) })) });
    const once = async (): Promise<{ errs: (string | null)[]; retry: boolean }> => {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        try {
            const res = await fetchImpl(CELLREVIEW_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: ctl.signal });
            let j: { error?: string; results?: { ok?: boolean; error?: string; award?: number }[] } | null = null;
            try { j = await res.json(); } catch { /* 非 JSON：按状态码给文案 */ }
            if (res.status === 429) return { errs: all('提交太频繁，请稍后再试'), retry: false };
            if (Array.isArray(j?.results) && j!.results!.length === drafts.length) { announceAward(awardOfBatch(j!.results)); return { errs: j!.results!.map(r => (r?.ok ? null : r?.error || '提交失败')), retry: false }; }
            return { errs: all(j?.error || `提交失败（${res.status}）`), retry: res.status >= 500 };
        } catch {
            return { errs: all(ctl.signal.aborted ? '超时（没有回应）' : '网络出错，请稍后再试'), retry: true };
        } finally {
            clearTimeout(timer);
        }
    };
    // 整批没发成（5xx、断网、超时）再试一次：同票同键覆盖，重发不会多出票
    let r = await once();
    if (r.retry) { await new Promise((resolve) => setTimeout(resolve, retryDelayMs)); r = await once(); }
    return r.errs;
}

// ---- 同字归并（Sheldon 12-22：待审页加批量确认）----
// 同一个字的格排成一组，读者看每格裁图、剔除不对的，一次确认；确认后拆成每格一张普通票（choice=char、带各格自己的候选名次与 item／u／page_sha），后端不用懂「组」。

/** 参校本（整理本）给这一格的字：`ref.c`，没有取候选里带 ref 来源的那个字；只收单字。与候选先后无关 */
export function refCharOf(cell: PendingCell): string | null {
    const one = (c?: string): string | null => (c && [...c].length === 1 ? c : null);
    return one(cell.ref?.c) ?? one(cell.cands?.list.find(x => x.src?.includes('ref'))?.c) ?? null;
}

/** 这一格的候选带不带单字识别（glyph_ocr）名次：带了才说明识别那一路参与过 */
export function hasOcr(cell: PendingCell): boolean {
    return !!cell.cands?.list.some(x => x.ocr);
}

/**
 * 一格「建议的字」：有参校本字就取参校本字（不看候选先后，12-23 manager 要调候选顺序、识别首选可能排到第一，不能让建议字跟着变）；
 * 没有参校本字取候选名次第一的字，再没有取机器读字（都只收单字）
 */
export function proposedChar(cell: PendingCell): string | null {
    const one = (c?: string): string | null => (c && [...c].length === 1 ? c : null);
    return refCharOf(cell) ?? one(cell.cands?.list[0]?.c) ?? one(cell.c) ?? null;
}

/**
 * 补充字表（主要靠 evidenceDisputed）：建议字在这张表里的格整个不进同字归并，仍逐格看。
 * 從：图上刻「从」还是「從」，康熙书文照刻形录（GM4 12-23 查：03 册 从 99／從 9，04 册 从 96／從 36），建议字是「從」的格几乎都刻作「从」；
 * 建议字是「从」的组照常进组。
 */
export const GROUP_EXCLUDED_CHARS: ReadonlySet<string> = new Set(['從']);

/**
 * 混用字：刻形分不清、只能按上下文判，整组看裁图确认没有意义，整个不进同字归并，仍逐格带上下文看（Sheldon 12-23：己已巳、日曰和其他混用字不要放进聚类判字）。
 * 来源：cv config/near_groups/wenyi.json 混用字组登记表（己已巳、日曰、未末、千干、戍戌、汨汩、冑胄）＋用户 12-08 定走文意的 天夭、睢雎、予子。
 * 新增混用字组时在这里补（登记表是真源；12-25 cv 新增 士土）。
 */
export const MIXED_USE_CHARS: ReadonlySet<string> = new Set([...'己已巳日曰未末千干戍戌汨汩冑胄天夭睢雎予子士土']);

/** 这一格能不能进同字归并：要有条目、有建议的字（不是〓□之类占位、不在字表、机器证据不与建议字打架）；复审格（再看一次／已有判断）、以前判过又切动了的格（stale）、切坏格都要读者逐格看，不收 */
export function groupable(cell: PendingCell): boolean {
    const c = proposedChar(cell);
    return !!cell.item && !cell.prior && !cell.note && !cell.stale && !isSegDefect(cell) && c !== null && !isPlaceholder(c) && !GROUP_EXCLUDED_CHARS.has(c) && !MIXED_USE_CHARS.has(c) && !ocrUnbacked(cell) && !evidenceDisputed(cell) && !ctxOpposed(cell);
}

/** 语料上下文模型强烈反对机器放行的字、两字字形又打平而退回的格（cv 疑问码 ctx_oppose）：要逐格对着前后文看，不进同字归并、逐图确认组和字对整簇 */
export const ctxOpposed = (cell: PendingCell): boolean => !!cell.why?.includes('ctx_oppose');

export interface SameCharGroup { char: string; items: PendingCell[] }

/** 识别（glyph_ocr）首选与建议字不同、且把握不低于此值：这格不进归并 */
export const GROUP_OCR_MIN = 0.95;
/** 字形库相似度 a 最高的字与建议字不同、a 不低于此值、且比建议字自己的 a 高出 GROUP_LIB_GAP：这格不进归并 */
export const GROUP_LIB_MIN = 0.99;
export const GROUP_LIB_GAP = 0.02;

/**
 * 机器证据与建议字不一致：建议字来自整理本／参校本（如「從」），而单字识别或字形库的首选另是一个字、把握很高（如「从」0.998），
 * 说明图上刻的多半是后者；整组确认会把这类格误并成建议字，所以不进归并、仍逐格看（12-23，GM4／KX 查康熙「从／從」）。
 * 比简繁字表可靠（为／為、德／徳 同理）；只认 cands/1 里带分数的候选，旧单没有分数就不挡。
 */
export function evidenceDisputed(cell: PendingCell): boolean {
    const list = cell.cands?.list;
    const p = proposedChar(cell);
    if (!list || !p) return false;
    // 有参校本字时，识别首选（rank 1，不论把握多少）必须就是它：不同就逐格看（从／從 这类即使识别排第一、参校本排别处，也不整组确认）
    if (refCharOf(cell) && hasOcr(cell) && list.find(x => x.c === p)?.ocr?.rank !== 1) return true;
    if (list.some(x => x.c !== p && x.ocr?.rank === 1 && x.ocr.s >= GROUP_OCR_MIN)) return true;
    const mine = list.find(x => x.c === p)?.a;
    return list.some(x => x.c !== p && x.a !== undefined && x.a >= GROUP_LIB_MIN && (mine === undefined || mine < x.a - GROUP_LIB_GAP));
}

/**
 * 有识别（glyph_ocr）名次、却没有参校本字：建议字只剩候选首位，而候选首位会被调成识别首选，整组就等于「全按识别确认」，没有第二路证据，不进归并。
 * 没有识别名次的书（汉书等）照旧按候选首位。
 */
export function ocrUnbacked(cell: PendingCell): boolean {
    return hasOcr(cell) && !refCharOf(cell);
}

/**
 * 把能进归并的格按建议的字分组：只留 ≥2 格的组（一格的组没有「归并」可言），格数多的在前、同数按先出现的字排；组内保持原顺序。
 * skip 决定哪些格不参与（已回应、已挪去细看、已在快速确认里的）。
 */
export function sameCharGroups(cells: PendingCell[], skip: (cell: PendingCell) => boolean): SameCharGroup[] {
    const m = new Map<string, PendingCell[]>();
    for (const cell of cells) {
        if (skip(cell) || !groupable(cell)) continue;
        const c = proposedChar(cell)!;
        const arr = m.get(c);
        if (arr) arr.push(cell); else m.set(c, [cell]);
    }
    return [...m.entries()].filter(([, items]) => items.length >= 2).map(([char, items]) => ({ char, items })).sort((a, b) => b.items.length - a.items.length);
}

/** 备注提示图上可能是别的字的措辞（KX 12-24：太组多半是「大」；逐图确认组里这些格默认剔除） */
const FLAGGED_NOTE = /文意读作|文意讀作|图上像|圖上像|看图像|看圖像|看图读法|看圖讀法|原图是|原圖是|不符|疑错|疑錯/;
/** 备注里指的那个字，按措辞优先级取第一个：图上像X、看图像X、原图是「X」、看图读法：X、文意读作X */
const ALT_PATTERNS: RegExp[] = [
    /(?:图上像|圖上像|看图像|看圖像)[「『“"]?([^\s，,。；;、/「」『』（）()：:])/u,
    /(?:原图是|原圖是)[「『“"]?([^\s，,。；;、/「」『』（）()：:])/u,
    /(?:看图读法|看圖讀法)[：:]\s*[「『“"]?([^\s，,。；;、/「」『』（）()：:])/u,
    /(?:文意读作|文意讀作)[「『“"]?([^\s，,。；;、/「」『』（）()：:])/u,
];
export function noteHint(note?: string): { flag: boolean; alt?: string } {
    if (!note || !FLAGGED_NOTE.test(note)) return { flag: false };
    for (const re of ALT_PATTERNS) { const m = re.exec(note); if (m) return { flag: true, alt: m[1] }; }
    return { flag: true };
}
/** 一格的备注提示（解析时按完整备注算好的优先；没有就按现有备注算，供测试和旧数据） */
export function cellNoteHint(cell: { note?: string; noteFlag?: boolean; noteAlt?: string }): { flag: boolean; alt?: string } {
    if (cell.noteFlag !== undefined) return { flag: cell.noteFlag, ...(cell.noteAlt ? { alt: cell.noteAlt } : {}) };
    return noteHint(cell.note);
}

// ---- 同字逐图确认组（KX 12-24：康熙待审里现字＝识别首位、却被同字归并挡掉的格）----

/** 同册同一现字的一组：与 SameCharGroup 同形，另带册号和组键（同一个字不同册分开） */
export interface ViewGroup extends SameCharGroup { key: string; vol: string }

/**
 * 能进「同字逐图确认组」的格：现字（cell.c，单字）就是候选首位，不是混用字／占位，有条目，不是复审格、过期格、切坏格。
 * 同字归并挡掉的理由（有备注、识别无参校、机器证据有争议）这里都不挡——这些格本来就是请人对着图一张张看，
 * 所以这一组不能当「一键全收」：备注摆在每张图下，每张可单独剔除，沿用没图的格不进组。
 */
export function viewGroupable(cell: PendingCell): boolean {
    const c = cell.c;
    const first = cell.cands?.list[0]?.c;
    return !!cell.item && !cell.prior && !cell.stale && !isSegDefect(cell) && !!c && [...c].length === 1 && first === c
        && !isPlaceholder(c) && !MIXED_USE_CHARS.has(c) && !ctxOpposed(cell);
}

/** 同册同现字、≥2 格成组；格多的在前。skip＝已回应／已在别的组里／没图的格不参与 */
export function viewGroups(cells: PendingCell[], skip: (cell: PendingCell) => boolean, volOf: (cell: PendingCell) => string): ViewGroup[] {
    const m = new Map<string, ViewGroup>();
    for (const cell of cells) {
        if (skip(cell) || !viewGroupable(cell)) continue;
        const vol = volOf(cell);
        const key = `${vol}|${cell.c}`;
        const g = m.get(key);
        if (g) g.items.push(cell); else m.set(key, { key, vol, char: cell.c!, items: [cell] });
    }
    return [...m.values()].filter(g => g.items.length >= 2).sort((a, b) => b.items.length - a.items.length);
}

// ---- 字对整簇（Sheldon 12-24 两次提出：审字时要能一下把整簇都选了）----

/** 一簇：同一对（ask, cur）的格，如「图上是蘇还是蓆」 */
export interface PairGroup { key: string; ask: string; cur: string; /** 二选一簇（没有「书文现为」） */ opts?: boolean; /** 聚类簇号（同字对被 CV3 拆成几簇时才有） */ no?: number; items: PendingCell[] }

/**
 * 这一格能不能进字对簇：有条目、有字对；不是切分缺陷、不是过期格、字对里没有混用字（只能按上下文判）；
 * 已有人裁的复审格（prior）不进，免得整簇点选推翻人裁。不看识别证据：本来就是「两个字选哪个」的题，两个字都是答案。
 */
export function pairable(cell: PendingCell): boolean {
    const { askChar: a, curChar: c } = cell;
    return !!cell.item && !cell.prior && !cell.stale && !isSegDefect(cell) && !!a && !!c && a !== c
        && !isPlaceholder(a) && !isPlaceholder(c) && !MIXED_USE_CHARS.has(a) && !MIXED_USE_CHARS.has(c) && !ctxOpposed(cell);
}

/**
 * 按字对分簇：只留 ≥2 格的簇，格多的在前。skip 同 sameCharGroups。
 * 同字对尽量一簇（KX 12-24）；只有 CV3 写了不同的 cluster_no 才拆开。簇内排序：有 cluster_ord 的按它升序（0＝最不像排最前），
 * 没写次序的格（聚不进的、旧聚类版本的）排在最前，同序保持页序；一簇里混着几个 cluster_ver 时只信最新版（字符串最大）的次序。
 */
export function pairGroups(cells: PendingCell[], skip: (cell: PendingCell) => boolean): PairGroup[] {
    const m = new Map<string, PairGroup>();
    for (const cell of cells) {
        if (skip(cell) || !pairable(cell)) continue;
        // 簇键按排序后的字对算（[X,Y] 与 [Y,X]、ask_char 簇与 ask_opts 簇是同一对字，并成一簇；KX 12-24）
        const key = [cell.askChar!, cell.curChar!].sort().join('');
        const mk = `${key}${cell.clusterNo ? `#${cell.clusterNo}` : ''}`;   // 不同聚类簇号分开
        const g = m.get(mk);
        if (g) g.items.push(cell); else m.set(mk, { key, ask: cell.askChar!, cur: cell.curChar!, ...(cell.clusterNo ? { no: cell.clusterNo } : {}), items: [cell] });
    }
    for (const g of m.values()) {
        // 簇里有二选一的格、或各格「图上字／书文现字」朝向不一致时，不写「書文現為」（对哪些格都不成立）
        if (g.items.some(c => c.pairOpts || c.askChar !== g.ask)) g.opts = true;
        const newest = g.items.reduce((v, c) => (c.clusterVer && c.clusterVer > v ? c.clusterVer : v), '');
        const ord = (c: PendingCell) => (c.clusterOrd !== undefined && c.clusterVer === newest && newest ? c.clusterOrd : -1);
        g.items = g.items.map((c, i) => ({ c, i })).sort((x, y) => ord(x.c) - ord(y.c) || x.i - y.i).map(x => x.c);
    }
    return [...m.values()].filter(g => g.items.length >= 2).sort((a, b) => b.items.length - a.items.length);
}

/** 整组确认时某格的选字来源：字在这格卡上的候选里排第几（与点候选按钮同口径，己已巳卡取组内字），不在候选里的看是不是机器读字 */
export function groupPick(cell: PendingCell, char: string): Pick {
    const list = hardPairChoices(cell) ?? (() => { const { top, more } = shownCandidates(cell); return [...top, ...more].map(x => x.c); })();
    const i = list.indexOf(char);
    if (i >= 0) return { src: 'cand', rank: i + 1 };
    return cell.c === char ? { src: 'machine' } : { src: 'custom' };
}

// ---- 本地记录（localStorage，读写都包 try/catch，没有也能用）----

// 本机状态按条目存（每册一份：{条目 id: 回应}），不随待审单换版丢失
const DONE_KEY = (book: string, vol: string) => `kyg-cr-done:i:${book}:${vol}`;

// 客户端随机 id 挪到 lib/aid.ts（整册意见页也用，不必拖上本文件的 book-index-ui）
export { getAid };

export type DoneMap = Record<string, string>;

/**
 * 旧版「非字」票（choice=none）的本机记法：「非字」「图上没有字」，或「字」＋它们。
 * 2026-12-12 起下游收到 none 就丢弃、条目仍是待审，所以这类记录不算「已回应」，读出时直接丢掉，让这格重新出现。
 * 现在的「非字」发 ai_confirm_none，本机记作 `ai_confirm_none`（不是「非字」），两者不会混。
 */
const RETIRED_NONE_DONE = /^(?:「.」＋)?(?:非字|图上没有字)$/u;
export const isRetiredNoneDone = (v: unknown): boolean => typeof v === 'string' && RETIRED_NONE_DONE.test(v);

export function readDone(book: string, vol: string): DoneMap {
    try {
        const raw = localStorage.getItem(DONE_KEY(book, vol));
        const o = raw ? JSON.parse(raw) : null;
        if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
        return Object.fromEntries(Object.entries(o as DoneMap).filter(([, v]) => !isRetiredNoneDone(v)));
    } catch {
        return {};
    }
}

/**
 * 一格「已回应」在本机还算不算数（GM4 12-23，ZM 殿本 11 张卡、脉经、康熙复审卡）：
 * 本机只存条目 id→回应，格后来被重新挂出或改了候选，条目 id 不变，不处理就会一直藏着、不能改投。
 *  ①只记了「认不出的字」、这格现在已有候选 → 不算；
 *  ②这格是特意重新挂出来请人再看的（recheck:true）：回应时记了点选时刻，recheck_since 比它晚 → 不算；老记录（没记时刻）只有「没选字」的回应才不算。
 * 投票按（条目＋投票人）覆盖，旧记录在库里保留。没重挂的（没有 recheck）照旧隐藏，已答的不会全冒出来。
 */
export function isStaleDone(done: unknown, cell: { cands?: { list: unknown[] }; recheck?: boolean; recheckSince?: number }, answeredAt?: number): boolean {
    if (done === '认不出的字' && (cell.cands?.list?.length ?? 0) > 0) return true;
    if (cell.recheck === true) {
        // 回应时记了点选时刻：卡在那之后又被重新挂出（recheck_since 更晚）才重新出现；补框、改候选不算
        if (answeredAt !== undefined && cell.recheckSince !== undefined) return cell.recheckSince > answeredAt;
        // 老记录（没记点选时刻）收紧：只有「没选字」的回应（切分、认不出、其他、符号…）才放出，选了字的仍算已回应，免得已答的一次冒出来
        return typeof done === 'string' && !/^「.」/u.test(done);
    }
    return false;
}

/** 回应的点选时刻（本机，条目 id→毫秒） */
const DONE_AT_KEY = (book: string, vol: string) => `kyg-cr-doneat:i:${book}:${vol}`;
export function readDoneAt(book: string, vol: string): Record<string, number> {
    try {
        const o = JSON.parse(localStorage.getItem(DONE_AT_KEY(book, vol)) || 'null');
        return o && typeof o === 'object' && !Array.isArray(o) ? o as Record<string, number> : {};
    } catch { return {}; }
}
export function writeDoneAt(book: string, vol: string, item: string, at: number): void {
    try { localStorage.setItem(DONE_AT_KEY(book, vol), JSON.stringify({ ...readDoneAt(book, vol), [item]: at })); } catch { /* 存不了就算了 */ }
}

export function writeDone(book: string, vol: string, done: DoneMap): void {
    try { localStorage.setItem(DONE_KEY(book, vol), JSON.stringify(done)); } catch { /* 存不了就算了 */ }
}

/** 快速确认里勾了「存疑」、挪去逐格细看的格（只存本机，换设备就回到快速确认里） */
const DEFER_KEY = (book: string, vol: string) => `kyg-cr-defer:i:${book}:${vol}`;

export function readDefer(book: string, vol: string): string[] {
    try {
        const o = JSON.parse(localStorage.getItem(DEFER_KEY(book, vol)) ?? '[]');
        return Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

export function writeDefer(book: string, vol: string, list: string[]): void {
    try { localStorage.setItem(DEFER_KEY(book, vol), JSON.stringify(list)); } catch { /* 存不了就算了 */ }
}

// ---- 目录与合审（跨册） ----

/** 合审的特殊册名：`/proofing/<书>/_all`（下划线开头，不会与册号相撞） */
export const ALL_VOL = '_all';
export const isAllVol = (vol: string): boolean => vol === ALL_VOL;

/** released=false＝书文未上站的册（目录标出来，合审默认不并入）；没标记＝已上站 */
export interface TocEntry { vol: string; title: string; n: number; released?: boolean }

/** 总表里这本书的各册（册号升序）。标题取 titles（章目录），没有就「册 <号>」 */
/** 目录/审阅卡标题：册序号＋章名，如「014 紀事本末類（卷四十九）」；没有章名退回「册 014」 */
export function volTitle(vol: string, title?: string): string {
    if (!title) return `册 ${vol}`;
    return /^\d+$/.test(vol) ? `${vol} ${title}` : title;
}

export function buildToc(index: ProofIndex | null, book: string, titles?: ReadonlyMap<string, string>): TocEntry[] {
    const chaps = index?.[book];
    if (!chaps) return [];
    return Object.entries(chaps)
        .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
        .map(([vol, e]) => ({ vol, n: e.n, title: volTitle(vol, titles?.get(vol)), ...(e.released === false ? { released: false } : {}) }));
}

/** 书文章目录里各章的文件名主干（册号）；一章都没有给 null（当作读不到，不据此判未上站） */
export function chapterStems(index: unknown): Set<string> | null {
    const chapters = asRecord(index)?.chapters;
    const out = new Set<string>();
    for (const raw of Array.isArray(chapters) ? chapters : []) {
        const c = asRecord(raw);
        const f = c && (typeof c.file === 'string' ? c.file : typeof c.char_file === 'string' ? c.char_file : '');
        if (f) out.add(f.replace(/\.[^.]+$/, '').replace(/\.char$/, ''));
    }
    return out.size ? out : null;
}

/** 章目录里 文件名主干（即册号）→ 标题；取不到给空表，目录退回册号 */
export function chapterTitles(index: unknown): Map<string, string> {
    const out = new Map<string, string>();
    const chapters = asRecord(index)?.chapters;
    for (const raw of Array.isArray(chapters) ? chapters : []) {
        const c = asRecord(raw);
        if (!c || typeof c.file !== 'string' || typeof c.title !== 'string' || !c.title.trim()) continue;
        out.set(c.file.replace(/\.[^.]+$/, ''), c.title.trim());
    }
    return out;
}


/** AI 放行档位分组（GM2 12-04：released[] 是 AI 放行格，按 ai.tier／ai.ev 分层抽检；A/B/G 档，ev＝看图／检索） */
export function releasedGroup(ai?: { tier?: string; ev?: string }): string {
    if (!ai?.tier) return '未标档';
    return `${ai.tier}档${ai.ev === 'vision' ? '·看图' : ai.ev === 'search' ? '·检索' : ''}`;
}
