/**
 * 汉字字典右栏：以本字为中心的关系网（两层）。
 *   - 第一层：本字的全部关系（同中栏各组；部件对应、形近按开关）。
 *   - 第二层：只顺着「异体、繁简」往外走一步（通假、部件对应、形近是不同的字或只是形似，再往外走就散了）。
 *   - 两个字之间有几种关系时，线按最要紧的一种画（异体 > 繁简 > 通假 > 人定不是 > 部件对应 > 形近），提示里列全。
 * 纯函数，不取数；取数在组件里（第二层要读第一层各字所在的分片）。
 */
import type { ZiRecord } from './data';
import { GROUPS, partners, type GroupKey, type Options } from './relations';

/** 画线的优先次序，也是第一层排序的次序 */
export const EDGE_ORDER: GroupKey[] = ['var', 'simp', 'borrow', 'dist', 'rel', 'near'];

/** 第二层顺着走的关系 */
export const EXPAND_KINDS: GroupKey[] = ['var', 'simp'];

export interface GraphOptions extends Options {
    /** 部件对应（同中栏「显示部件对应」） */
    showRelated: boolean;
    /** 形近 */
    showNear: boolean;
    /** 第一层最多几个字 */
    max1: number;
    /** 第二层最多几个字 */
    max2: number;
    /** 第一层里只是形近的字最多几个（形近对很多，别把关系挤掉） */
    maxNear: number;
}

export const DEFAULT_GRAPH_OPTIONS: GraphOptions = { showLink: false, showRelated: true, showNear: true, max1: 20, max2: 24, maxNear: 8 };

export interface GraphNode {
    ch: string;
    hop: 0 | 1 | 2;
    /** 第一层：跟本字最要紧的关系；第二层：经由的第一层字最要紧的关系 */
    kind: GroupKey | null;
    /** 第二层：经由哪个第一层字（排位置用） */
    via?: string;
}

export interface GraphEdge {
    a: string;
    b: string;
    /** 画线用的关系 */
    kind: GroupKey;
    /** 这对字之间出现的全部关系 */
    kinds: GroupKey[];
    /** 异体线：确证 */
    confirmed: boolean;
}

export interface RelGraph {
    nodes: GraphNode[];
    edges: GraphEdge[];
    /** 截掉没画的字数 */
    dropped: { hop1: number; hop2: number };
}

type Nbr = { kinds: Set<GroupKey>; confirmed: boolean; weight: number };

function rank(k: GroupKey): number {
    return EDGE_ORDER.indexOf(k);
}

function topKind(kinds: Iterable<GroupKey>): GroupKey {
    return [...kinds].sort((a, b) => rank(a) - rank(b))[0];
}

/** 一个字的全部邻居：对方 → 关系种类、异体确证、来源数 */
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

/** 第一层哪些字要读记录、往外走 */
export function expandable(center: ZiRecord, opt: GraphOptions): string[] {
    return [...neighbors(center, opt).entries()]
        .filter(([, n]) => EXPAND_KINDS.some((k) => n.kinds.has(k)))
        .map(([ch]) => ch);
}

/**
 * 建关系网。lookup 给出已经读到的记录（本字和第一层里要往外走的字）；
 * 没读到的字只画它和已读字之间的线。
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

    // 第二层：第一层里异体、繁简邻居的异体、繁简邻居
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

    // 线：已读的字（本字、往外走过的第一层字）连到图里所有字；两头都读过时合并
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
 * 同心圆布局：本字居中，第一层一圈（同种关系挨着），第二层外圈（挨着经由的字）。
 * 返回坐标（以中心为原点）和外框半径。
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
        // 外圈：各字放在经由的字正外面，挤了就往后让，最后整体挪回中间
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
