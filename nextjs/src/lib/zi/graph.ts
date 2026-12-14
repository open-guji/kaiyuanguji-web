/**
 * 漢字字典右欄：以本字爲中心的關係網（兩層）。
 *   - 第一層：本字的全部關係（同中欄各組；部件對應、形近按開關）。
 *   - 第二層：只順着「異體、繁簡」往外走一步（通假、部件對應、形近是不同的字或只是形似，再往外走就散了）。
 *   - 兩個字之間有幾種關係時，線按最要緊的一種畫（異體 > 繁簡 > 通假 > 人定不是 > 部件對應 > 形近），提示裏列全。
 * 純函數，不取數；取數在組件裏（第二層要讀第一層各字所在的分片）。
 */
import type { ZiRecord } from './data';
import { GROUPS, partners, type GroupKey, type Options } from './relations';

/** 畫線的優先次序，也是第一層排序的次序 */
export const EDGE_ORDER: GroupKey[] = ['var', 'simp', 'borrow', 'dist', 'rel', 'near'];

/** 第二層順着走的關係 */
export const EXPAND_KINDS: GroupKey[] = ['var', 'simp'];

export interface GraphOptions extends Options {
    /** 部件對應（同中欄「顯示部件對應」） */
    showRelated: boolean;
    /** 形近 */
    showNear: boolean;
    /** 第一層最多幾個字 */
    max1: number;
    /** 第二層最多幾個字 */
    max2: number;
    /** 第一層裏只是形近的字最多幾個（形近對很多，別把關係擠掉） */
    maxNear: number;
}

export const DEFAULT_GRAPH_OPTIONS: GraphOptions = { showLink: false, showRelated: true, showNear: true, max1: 20, max2: 24, maxNear: 8 };

export interface GraphNode {
    ch: string;
    hop: 0 | 1 | 2;
    /** 第一層：跟本字最要緊的關係；第二層：經由的第一層字最要緊的關係 */
    kind: GroupKey | null;
    /** 第二層：經由哪個第一層字（排位置用） */
    via?: string;
}

export interface GraphEdge {
    a: string;
    b: string;
    /** 畫線用的關係 */
    kind: GroupKey;
    /** 這對字之間出現的全部關係 */
    kinds: GroupKey[];
    /** 異體線：確證 */
    confirmed: boolean;
}

export interface RelGraph {
    nodes: GraphNode[];
    edges: GraphEdge[];
    /** 截掉沒畫的字數 */
    dropped: { hop1: number; hop2: number };
}

type Nbr = { kinds: Set<GroupKey>; confirmed: boolean; weight: number };

function rank(k: GroupKey): number {
    return EDGE_ORDER.indexOf(k);
}

function topKind(kinds: Iterable<GroupKey>): GroupKey {
    return [...kinds].sort((a, b) => rank(a) - rank(b))[0];
}

/** 一個字的全部鄰居：對方 → 關係種類、異體確證、來源數 */
export function neighbors(rec: ZiRecord, opt: GraphOptions): Map<string, Nbr> {
    const m = new Map<string, Nbr>();
    for (const g of GROUPS) {
        if (g.key === 'rel' && !opt.showRelated) continue;
        if (g.key === 'near' && !opt.showNear) continue;
        for (const p of partners(rec, g, opt)) {
            let n = m.get(p.ch);
            if (!n) { n = { kinds: new Set(), confirmed: false, weight: 0 }; m.set(p.ch, n); }
            n.kinds.add(g.key);
            if (g.key === 'var' && p.confirmed) n.confirmed = true;
            n.weight += p.sources.length;
        }
    }
    return m;
}

/** 第一層哪些字要讀記錄、往外走 */
export function expandable(center: ZiRecord, opt: GraphOptions): string[] {
    return [...neighbors(center, opt).entries()]
        .filter(([, n]) => EXPAND_KINDS.some((k) => n.kinds.has(k)))
        .map(([ch]) => ch);
}

/**
 * 建關係網。lookup 給出已經讀到的記錄（本字和第一層裏要往外走的字）；
 * 沒讀到的字只畫它和已讀字之間的線。
 */
export function buildGraph(center: string, lookup: (ch: string) => ZiRecord | null | undefined, opt: GraphOptions = DEFAULT_GRAPH_OPTIONS): RelGraph {
    const rec0 = lookup(center);
    const empty: RelGraph = { nodes: [{ ch: center, hop: 0, kind: null }], edges: [], dropped: { hop1: 0, hop2: 0 } };
    if (!rec0) return empty;

    const n0 = neighbors(rec0, opt);
    n0.delete(center);
    const hop1All = [...n0.entries()].sort(([a, x], [b, y]) =>
        rank(topKind(x.kinds)) - rank(topKind(y.kinds)) || Number(y.confirmed) - Number(x.confirmed)
        || y.weight - x.weight || a.codePointAt(0)! - b.codePointAt(0)!);
    let nearLeft = opt.maxNear;
    const hop1 = hop1All.filter(([, n]) => topKind(n.kinds) !== 'near' || nearLeft-- > 0).slice(0, opt.max1);
    const in1 = new Set(hop1.map(([ch]) => ch));

    // 第二層：第一層裏異體、繁簡鄰居的異體、繁簡鄰居
    const cand = new Map<string, { via: string; viaIdx: number; links: number; weight: number }>();
    const nbrCache = new Map<string, Map<string, Nbr>>([[center, n0]]);
    hop1.forEach(([ch, n], i) => {
        if (!EXPAND_KINDS.some((k) => n.kinds.has(k))) return;
        const r = lookup(ch);
        if (!r) return;
        const nn = neighbors(r, opt);
        nbrCache.set(ch, nn);
        for (const [o, x] of nn) {
            if (o === center || in1.has(o) || !EXPAND_KINDS.some((k) => x.kinds.has(k))) continue;
            const c = cand.get(o);
            if (c) { c.links += 1; c.weight += x.weight; }
            else cand.set(o, { via: ch, viaIdx: i, links: 1, weight: x.weight });
        }
    });
    const hop2All = [...cand.entries()].sort(([a, x], [b, y]) =>
        y.links - x.links || y.weight - x.weight || a.codePointAt(0)! - b.codePointAt(0)!);
    const hop2 = hop2All.slice(0, opt.max2).sort(([a, x], [b, y]) => x.viaIdx - y.viaIdx || a.codePointAt(0)! - b.codePointAt(0)!);

    const nodes: GraphNode[] = [
        { ch: center, hop: 0, kind: null },
        ...hop1.map(([ch, n]) => ({ ch, hop: 1 as const, kind: topKind(n.kinds) })),
        ...hop2.map(([ch, c]) => ({ ch, hop: 2 as const, kind: topKind(nbrCache.get(c.via)!.get(ch)!.kinds), via: c.via })),
    ];
    const inGraph = new Set(nodes.map((x) => x.ch));

    // 線：已讀的字（本字、往外走過的第一層字）連到圖裏所有字；兩頭都讀過時合併
    const edges = new Map<string, { a: string; b: string; kinds: Set<GroupKey>; confirmed: boolean }>();
    for (const [from, nn] of nbrCache) {
        for (const [to, x] of nn) {
            if (to === from || !inGraph.has(to)) continue;
            const [a, b] = from < to ? [from, to] : [to, from];
            const key = `${a}\u0000${b}`;
            let e = edges.get(key);
            if (!e) { e = { a, b, kinds: new Set(), confirmed: false }; edges.set(key, e); }
            x.kinds.forEach((k) => e!.kinds.add(k));
            if (x.confirmed) e.confirmed = true;
        }
    }
    return {
        nodes,
        edges: [...edges.values()].map((e) => {
            const kinds = [...e.kinds].sort((p, q) => rank(p) - rank(q));
            return { a: e.a, b: e.b, kind: kinds[0], kinds, confirmed: e.confirmed };
        }),
        dropped: { hop1: hop1All.length - hop1.length, hop2: hop2All.length - hop2.length },
    };
}

export interface Placed extends GraphNode {
    x: number;
    y: number;
    r: number;
}

/**
 * 同心圓佈局：本字居中，第一層一圈（同種關係挨着），第二層外圈（挨着經由的字）。
 * 返回座標（以中心爲原點）和外框半徑。
 */
export function layoutGraph(g: RelGraph): { nodes: Placed[]; size: number } {
    const n1 = g.nodes.filter((x) => x.hop === 1);
    const n2 = g.nodes.filter((x) => x.hop === 2);
    const r1Node = n1.length > 16 ? 12 : 15;
    const r2Node = 11;
    const gap = 6;
    const R1 = Math.max(72, (n1.length * (2 * r1Node + gap)) / (2 * Math.PI));
    const R2 = n2.length ? Math.max(R1 + 2 * r1Node + 22, (n2.length * (2 * r2Node + gap)) / (2 * Math.PI)) : 0;
    const start = -Math.PI / 2;
    const ang1 = new Map<string, number>();
    const placed: Placed[] = [{ ...g.nodes[0], x: 0, y: 0, r: 24 }];
    n1.forEach((nd, i) => {
        const a = start + (2 * Math.PI * i) / n1.length;
        ang1.set(nd.ch, a);
        placed.push({ ...nd, x: R1 * Math.cos(a), y: R1 * Math.sin(a), r: r1Node });
    });
    if (n2.length) {
        // 外圈：各字放在經由的字正外面，擠了就往後讓，最後整體挪回中間
        const minGap = (2 * r2Node + gap) / R2;
        const want = n2.map((nd) => ang1.get(nd.via!) ?? start);
        const at: number[] = [];
        want.forEach((w, i) => { at.push(i ? Math.max(w, at[i - 1] + minGap) : w); });
        // 一圈放不下（首尾要撞上）就退回等分
        if (at[at.length - 1] - at[0] > 2 * Math.PI - minGap) at.forEach((_, i) => { at[i] = want[0] + (2 * Math.PI * i) / n2.length; });
        const shift = want.reduce((t, w, i) => t + (w - at[i]), 0) / n2.length;
        n2.forEach((nd, i) => {
            const a = at[i] + shift;
            placed.push({ ...nd, x: R2 * Math.cos(a), y: R2 * Math.sin(a), r: r2Node });
        });
    }
    const outer = (R2 ? R2 + r2Node : R1 + r1Node) + 8;
    return { nodes: placed, size: Math.max(outer, 110) };
}
