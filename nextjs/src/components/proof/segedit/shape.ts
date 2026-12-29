/**
 * 「调整切分」的形状模型 seg/1（设计：docs/审阅卡切分调整-设计.md 第二节）。纯函数，不碰 React、不碰画布。
 *
 * 一格的范围＝上边一条折线 `top`＋下边一条折线 `bottom`（都从左到右、x 严格递增），左右两边是直线（连两条折线的首、尾端点）。
 * 这就是 cv row_segment 格子的形状（seam_top／seam_bottom＋直的 x0／x1），换回 cv 不丢信息。
 * 坐标同 cord：canvas 像素、左上原点。
 *
 * 校验规则（validateShape）与边缘 `edge-functions/api/seg.js`、Worker `service/segadjust.ts` 是同一套，改一处要三处一起改。
 */

export type Pt = [number, number];
export interface SegShape { top: Pt[]; bottom: Pt[] }
/** 起改的形状从哪来：cut＝cord 带的切分折线；box＝cord 墨框；cutbox＝条目自带框；est＝按邻格推算的框 */
export type SegFrom = 'cut' | 'box' | 'cutbox' | 'est';
/** simple＝卡上拖四边；fine＝对话框里精细调整过 */
export type SegMode = 'simple' | 'fine';
export type Edge = 'top' | 'bottom' | 'left' | 'right';
export type Line = 'top' | 'bottom';

/** 随票交的切分调整（票里的 `seg` 字段） */
export interface SegVote {
    v: 1;
    mode: SegMode;
    space: 'page_px@top-left';
    wh: [number, number];
    cells_sha?: string;
    from: SegFrom;
    orig: SegShape;
    top: Pt[];
    bottom: Pt[];
}

/** 一条折线最多几个点（含两端） */
export const MAX_PTS = 24;
/** 上下两条折线在任一 x 处至少隔开多少像素 */
export const MIN_GAP = 4;
/** 两条折线的首（尾）端点 x 最多差多少（左右边近似竖直） */
export const SIDE_TOL = 2;
/** 左右边至少隔开多少像素 */
export const MIN_WIDTH = 4;
/** 两个相邻点 x 至少差多少 */
export const MIN_DX = 1;

const r1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (v: number, lo: number, hi: number) => (lo > hi ? lo : Math.min(hi, Math.max(lo, v)));
const copy = (s: SegShape): SegShape => ({ top: s.top.map(p => [p[0], p[1]] as Pt), bottom: s.bottom.map(p => [p[0], p[1]] as Pt) });

/** 矩形框 [x,y,w,h] → 形状（两条折线各两点） */
export function shapeFromBox(box: readonly number[]): SegShape {
    const [x, y, w, h] = box;
    return { top: [[x, y], [x + w, y]], bottom: [[x, y + h], [x + w, y + h]] };
}

/** cord 的切分折线 `cut = {t, b}` → 形状：两条线补齐到同一左右范围（短的那条在端点处水平延长）。坏数据返回 null */
export function shapeFromCut(cut: { t: Pt[]; b: Pt[] } | undefined | null): SegShape | null {
    if (!cut || !okLine(cut.t) || !okLine(cut.b)) return null;
    const x0 = Math.min(cut.t[0][0], cut.b[0][0]);
    const x1 = Math.max(cut.t[cut.t.length - 1][0], cut.b[cut.b.length - 1][0]);
    const fit = (l: Pt[]): Pt[] => {
        const out = l.map(p => [p[0], p[1]] as Pt);
        if (out[0][0] > x0) out[0][0] = x0;
        if (out[out.length - 1][0] < x1) out[out.length - 1][0] = x1;
        return out;
    };
    const s = { top: fit(cut.t), bottom: fit(cut.b) };
    return validateShape(s) ? null : s;
}

function okLine(l: unknown): l is Pt[] {
    if (!Array.isArray(l) || l.length < 2 || l.length > MAX_PTS) return false;
    for (let i = 0; i < l.length; i++) {
        const p = l[i];
        if (!Array.isArray(p) || p.length !== 2 || !p.every(v => typeof v === 'number' && Number.isFinite(v))) return false;
        if (i > 0 && !(p[0] - (l[i - 1] as Pt)[0] >= MIN_DX)) return false;
    }
    return true;
}

/** 折线在 x 处的 y（线性插值；超出两端取端点的 y） */
export function yAt(line: readonly Pt[], x: number): number {
    if (x <= line[0][0]) return line[0][1];
    for (let i = 1; i < line.length; i++) {
        const [xa, ya] = line[i - 1], [xb, yb] = line[i];
        if (x <= xb) return xb === xa ? yb : ya + ((yb - ya) * (x - xa)) / (xb - xa);
    }
    return line[line.length - 1][1];
}

/** 两条折线所有折点处的 x（去重、排序）：上下间距的最小值一定出现在这些 x 上 */
function breakXs(s: SegShape): number[] {
    return [...new Set([...s.top, ...s.bottom].map(p => p[0]))].sort((a, b) => a - b);
}

/** 上下两条线在共同范围内的最小间距 */
export function minGap(s: SegShape): number {
    const lo = Math.max(s.top[0][0], s.bottom[0][0]), hi = Math.min(s.top[s.top.length - 1][0], s.bottom[s.bottom.length - 1][0]);
    let g = Infinity;
    for (const x of [lo, hi, ...breakXs(s)]) if (x >= lo && x <= hi) g = Math.min(g, yAt(s.bottom, x) - yAt(s.top, x));
    return g;
}

/** 形状外接框 [x,y,w,h] */
export function bounds(s: SegShape): [number, number, number, number] {
    const pts = [...s.top, ...s.bottom];
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    return [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0];
}

/** 闭合多边形的点（上线从左到右，再下线从右到左），画图、判点在不在里面用 */
export function polygon(s: SegShape): Pt[] {
    return [...s.top, ...[...s.bottom].reverse()];
}

/**
 * 校验形状，合法返回 null，否则返回原因。wh 给了就查点在页内、面积不超过整页 1/4。
 * 规则：两线各 2–MAX_PTS 点、x 严格递增（相邻差 ≥ MIN_DX）；首尾端点 x 两线差 ≤ SIDE_TOL；宽 ≥ MIN_WIDTH；上线处处在下线之上 ≥ MIN_GAP。
 */
export function validateShape(s: unknown, wh?: readonly [number, number]): string | null {
    const o = s as SegShape | null;
    if (!o || typeof o !== 'object') return '形状须为对象';
    if (!okLine(o.top)) return `上边须为 2–${MAX_PTS} 个点、从左到右`;
    if (!okLine(o.bottom)) return `下边须为 2–${MAX_PTS} 个点、从左到右`;
    const t = o.top, b = o.bottom;
    if (Math.abs(t[0][0] - b[0][0]) > SIDE_TOL || Math.abs(t[t.length - 1][0] - b[b.length - 1][0]) > SIDE_TOL) return '左右边须近似竖直（上下两线端点 x 要对齐）';
    if (Math.min(t[t.length - 1][0], b[b.length - 1][0]) - Math.max(t[0][0], b[0][0]) < MIN_WIDTH) return '太窄';
    if (minGap(o) < MIN_GAP) return '上边须在下边之上';
    if (wh) {
        const [W, H] = wh;
        if ([...t, ...b].some(([x, y]) => x < 0 || y < 0 || x > W || y > H)) return '点超出页面';
        const [, , w, h] = bounds(o);
        if (w * h > (W * H) / 4) return '范围太大（超过整页四分之一）';
    }
    return null;
}

/** 两个形状是否相同（逐点差 ≤ 0.5px） */
export function sameShape(a: SegShape, b: SegShape): boolean {
    const eq = (x: Pt[], y: Pt[]) => x.length === y.length && x.every((p, i) => Math.abs(p[0] - y[i][0]) <= 0.5 && Math.abs(p[1] - y[i][1]) <= 0.5);
    return eq(a.top, b.top) && eq(a.bottom, b.bottom);
}

/** 可拖动的范围（页坐标）：简单模式是裁图看得见的那块，精细模式是对话框的视野；缺省不限 */
export interface Limits { x0: number; y0: number; x1: number; y1: number }
const NO_LIMIT: Limits = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };

/**
 * 拖一条边：从拖动开始时的形状 `start` 起整体挪 `d`（页像素，上下边是 dy、左右边是 dx），夹在合法范围内（不弹错）。
 * 上下边：整条折线平移（保留折线形状）；左右边：两条线的端点一起挪，不能越过离它最近的内部折点。
 */
export function moveEdge(start: SegShape, edge: Edge, d: number, lim: Limits = NO_LIMIT): SegShape {
    const s = copy(start);
    if (edge === 'top' || edge === 'bottom') {
        const line = s[edge];
        // 最大可挪量：每个折点处与另一条线的间距、视野边
        let lo = -Infinity, hi = Infinity;
        for (const x of breakXs(s)) {
            const gap = yAt(s.bottom, x) - yAt(s.top, x) - MIN_GAP;
            if (edge === 'top') hi = Math.min(hi, gap); else lo = Math.max(lo, -gap);
        }
        const ys = line.map(p => p[1]);
        lo = Math.max(lo, lim.y0 - Math.min(...ys));
        hi = Math.min(hi, lim.y1 - Math.max(...ys));
        const dd = clamp(d, Math.min(lo, 0), Math.max(hi, 0));
        for (const p of line) p[1] += dd;
        return s;
    }
    const left = edge === 'left';
    const tEnd = left ? 0 : s.top.length - 1, bEnd = left ? 0 : s.bottom.length - 1;
    const cur = left ? Math.min(s.top[0][0], s.bottom[0][0]) : Math.max(s.top[tEnd][0], s.bottom[bEnd][0]);
    // 不越过内部折点；左右边之间至少 MIN_WIDTH
    const innerT = s.top.length > 2 ? s.top[left ? 1 : s.top.length - 2][0] : null;
    const innerB = s.bottom.length > 2 ? s.bottom[left ? 1 : s.bottom.length - 2][0] : null;
    const oppo = left ? Math.max(s.top[s.top.length - 1][0], s.bottom[s.bottom.length - 1][0]) : Math.min(s.top[0][0], s.bottom[0][0]);
    const inner = [innerT, innerB].filter((v): v is number => v !== null);
    let nx = cur + d;
    if (left) {
        nx = Math.min(nx, oppo - MIN_WIDTH, ...inner.map(v => v - MIN_DX));
        nx = Math.max(nx, lim.x0);
    } else {
        nx = Math.max(nx, oppo + MIN_WIDTH, ...inner.map(v => v + MIN_DX));
        nx = Math.min(nx, lim.x1);
    }
    // 端点挪到新 x，y 保持（左右边是直线，端点 y 不变）
    s.top[tEnd][0] = nx;
    s.bottom[bEnd][0] = nx;
    return s;
}

/** 拖一个折点到 p（页坐标）：两端点只能上下挪（x 跟着左右边），中间点左右夹在相邻点之间；上下夹到与另一条线隔 MIN_GAP、在视野内 */
export function movePoint(start: SegShape, line: Line, i: number, p: Pt, lim: Limits = NO_LIMIT): SegShape {
    const s = copy(start);
    const l = s[line];
    if (i < 0 || i >= l.length) return s;
    const end = i === 0 || i === l.length - 1;
    const x = end ? l[i][0] : clamp(p[0], l[i - 1][0] + MIN_DX, l[i + 1][0] - MIN_DX);
    const other = line === 'top' ? s.bottom : s.top;
    let y = clamp(p[1], lim.y0, lim.y1);
    y = line === 'top' ? Math.min(y, yAt(other, x) - MIN_GAP) : Math.max(y, yAt(other, x) + MIN_GAP);
    l[i] = [x, y];
    // 中间点挪动后，另一条线的折点处也要守住间距；守不住就把这个点退回到最近的合法高度
    if (minGap(s) < MIN_GAP) return start;
    return s;
}

/** 在折线上 x 处加一个点（落在线上，y＝插值）；不在两端之间、离已有点太近、点数已满返回 null */
export function addPoint(start: SegShape, line: Line, x: number): { shape: SegShape; index: number } | null {
    const l = start[line];
    if (l.length >= MAX_PTS) return null;
    if (!(x > l[0][0] + 2 && x < l[l.length - 1][0] - 2)) return null;
    if (l.some(p => Math.abs(p[0] - x) < 2)) return null;
    const s = copy(start);
    const index = s[line].findIndex(p => p[0] > x);
    s[line].splice(index, 0, [x, yAt(l, x)]);
    return { shape: s, index };
}

/** 删一个中间点（两端点删不掉）；删后不合法（上下线穿过）返回原形状 */
export function removePoint(start: SegShape, line: Line, i: number): SegShape {
    const l = start[line];
    if (i <= 0 || i >= l.length - 1) return start;
    const s = copy(start);
    s[line].splice(i, 1);
    return minGap(s) < MIN_GAP ? start : s;
}

/** 点到线段的距离 */
export function distToSeg(p: Pt, a: Pt, b: Pt): number {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    const t = L ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L, 0, 1) : 0;
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export type Hit = { kind: 'point'; line: Line; i: number } | { kind: 'edge'; edge: Edge } | null;

/** 指针落在哪儿（tol＝页像素）：先认折点，再认边（上、下边按折线算，左、右边是连端点的直线） */
export function hitTest(s: SegShape, p: Pt, tol: number): Hit {
    let best: Hit = null, bd = tol;
    for (const line of ['top', 'bottom'] as const) {
        s[line].forEach((q, i) => {
            const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
            if (d <= bd) { bd = d; best = { kind: 'point', line, i }; }
        });
    }
    if (best) return best;
    bd = tol;
    const edgeDist: [Edge, number][] = [
        ['top', Math.min(...s.top.slice(1).map((q, i) => distToSeg(p, s.top[i], q)))],
        ['bottom', Math.min(...s.bottom.slice(1).map((q, i) => distToSeg(p, s.bottom[i], q)))],
        ['left', distToSeg(p, s.top[0], s.bottom[0])],
        ['right', distToSeg(p, s.top[s.top.length - 1], s.bottom[s.bottom.length - 1])],
    ];
    for (const [edge, d] of edgeDist) if (d <= bd) { bd = d; best = { kind: 'edge', edge }; }
    return best;
}

/** 编辑结果 → 票里的 `seg`（坐标留一位小数）。和起改形状相同返回 undefined（没改不带） */
export function toVote(cur: SegShape, orig: SegShape, o: { mode: SegMode; wh: [number, number]; from: SegFrom; cellsSha?: string }): SegVote | undefined {
    if (sameShape(cur, orig)) return undefined;
    const rd = (l: Pt[]) => l.map(([x, y]) => [r1(x), r1(y)] as Pt);
    return {
        v: 1, mode: o.mode, space: 'page_px@top-left', wh: [o.wh[0], o.wh[1]],
        ...(o.cellsSha ? { cells_sha: o.cellsSha } : {}),
        from: o.from, orig: { top: rd(orig.top), bottom: rd(orig.bottom) }, top: rd(cur.top), bottom: rd(cur.bottom),
    };
}
