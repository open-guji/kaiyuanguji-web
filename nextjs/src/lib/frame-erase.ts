/**
 * 校对页裁图时抹掉框线（书名框八角轮廓、圈）。cv 只在列图上抹过字块，校对页却是裁整页书影，框线一直留着。
 * cord `cells[].fr` 给框的几何（canvas 坐标），这里在已画好的裁图上沿框线带做「细线擦除」：
 * 带内的暗像素若周围 r 像素内有明显更亮的纸色，就换成那个纸色——框线细（约 4px），字的笔画粗，笔画中心留得住；
 * 带外的像素一律不动。纯像素运算，不碰 canvas，便于测试；读不到像素（跨域图）由调用方放弃擦除。
 */
import type { FrameGeom } from './proofing';

export interface Px { data: Uint8ClampedArray | Uint8Array; width: number; height: number }

/** 线段到点的距离平方 */
function seg2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay;
    const L = dx * dx + dy * dy;
    const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
    const qx = ax + t * dx, qy = ay + t * dy;
    return (px - qx) ** 2 + (py - qy) ** 2;
}

/**
 * 框线带掩膜（1＝在带内）。`toCrop` 把 canvas 坐标换成本图像素；`hw` 带的半宽（像素）。
 * 只算外接矩形内的像素，框一般只占裁图的一小块。
 */
export function frameBand(w: number, h: number, fr: FrameGeom, toCrop: (x: number, y: number) => [number, number], hw: number): Uint8Array {
    const m = new Uint8Array(w * h);
    if (fr.k === 's') {
        const pts: [number, number][] = [];
        for (let i = 0; i < 8; i++) pts.push(toCrop(fr.p[2 * i], fr.p[2 * i + 1]));
        const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
        const x0 = Math.max(0, Math.floor(Math.min(...xs) - hw - 1)), x1 = Math.min(w - 1, Math.ceil(Math.max(...xs) + hw + 1));
        const y0 = Math.max(0, Math.floor(Math.min(...ys) - hw - 1)), y1 = Math.min(h - 1, Math.ceil(Math.max(...ys) + hw + 1));
        const h2 = hw * hw;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                let best = Infinity;
                for (let i = 0; i < 8; i++) {
                    const a = pts[i], b = pts[(i + 1) % 8];
                    const d = seg2(x, y, a[0], a[1], b[0], b[1]);
                    if (d < best) best = d;
                }
                if (best <= h2) m[y * w + x] = 1;
            }
        }
    } else {
        const [cx, cy] = toCrop(fr.p[0], fr.p[1]);
        const [ex] = toCrop(fr.p[0] + fr.p[2], fr.p[1]);
        const r = Math.abs(ex - cx);
        for (let y = Math.max(0, Math.floor(cy - r - hw - 1)); y <= Math.min(h - 1, Math.ceil(cy + r + hw + 1)); y++) {
            for (let x = Math.max(0, Math.floor(cx - r - hw - 1)); x <= Math.min(w - 1, Math.ceil(cx + r + hw + 1)); x++) {
                if (Math.abs(Math.hypot(x - cx, y - cy) - r) <= hw) m[y * w + x] = 1;
            }
        }
    }
    return m;
}

const lum = (d: Uint8ClampedArray | Uint8Array, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** 掩膜内的暗像素：取半径 r 内最亮的像素（纸色）顶替；比周围亮不过 `gain` 的（本来就是纸，或粗笔画的中心）不动。返回改了几个像素 */
export function eraseThinLines(img: Px, mask: Uint8Array, r: number, gain = 18): number {
    const { data, width: w, height: h } = img;
    const src = new Uint8ClampedArray(data.length);
    src.set(data as ArrayLike<number>);
    let n = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!mask[y * w + x]) continue;
            const i = (y * w + x) * 4;
            const me = lum(src, i);
            let best = me, bi = i;
            for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) {
                for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
                    const j = (yy * w + xx) * 4;
                    const v = lum(src, j);
                    if (v > best) { best = v; bi = j; }
                }
            }
            if (best - me >= gain) {
                data[i] = src[bi]; data[i + 1] = src[bi + 1]; data[i + 2] = src[bi + 2];
                n++;
            }
        }
    }
    return n;
}
