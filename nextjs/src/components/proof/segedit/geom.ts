/**
 * 页坐标（cord canvas 像素，左上原点）↔ 画布像素的换算，以及在 2D 画布上画切分形状。卡片裁图（CellCrop）与精细对话框共用。
 */
import { polygon, type Limits, type Pt, type SegShape } from './shape';

/**
 * 一块画布显示的是页上哪一块：画布像素 = ((页坐标 × k) − s) × scale。
 * k＝实际加载的原图宽 ÷ cord canvas 宽；sx/sy＝裁图左上角（原图像素）；scale＝原图像素到画布像素；w/h＝画布像素宽高。
 */
export interface CropView { k: number; sx: number; sy: number; scale: number; w: number; h: number }

export const toView = (v: CropView, p: readonly number[]): Pt => [(p[0] * v.k - v.sx) * v.scale, (p[1] * v.k - v.sy) * v.scale];
export const fromView = (v: CropView, p: readonly number[]): Pt => [(p[0] / v.scale + v.sx) / v.k, (p[1] / v.scale + v.sy) / v.k];

/** 画布看得见的那块（页坐标）：拖动夹在里面 */
export function viewLimits(v: CropView): Limits {
    const [x0, y0] = fromView(v, [0, 0]);
    const [x1, y1] = fromView(v, [v.w, v.h]);
    return { x0, y0, x1, y1 };
}

/** 画布像素 → 页像素的比例（命中容差换算用） */
export const pagePerPx = (v: CropView) => 1 / (v.k * v.scale);

function path(g: CanvasRenderingContext2D, v: CropView, pts: Pt[], close: boolean) {
    g.beginPath();
    pts.forEach((p, i) => { const [x, y] = toView(v, p); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    if (close) g.closePath();
}

/** 形状外面盖一层淡白（眼睛落在这一格上） */
export function dimOutside(g: CanvasRenderingContext2D, v: CropView, s: SegShape, alpha: number) {
    g.save();
    g.fillStyle = `rgba(255,255,255,${alpha})`;
    g.beginPath();
    g.rect(0, 0, v.w, v.h);
    polygon(s).forEach((p, i) => { const [x, y] = toView(v, p); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.closePath();
    g.fill('evenodd');
    g.restore();
}

/** 画形状轮廓 */
export function strokeShape(g: CanvasRenderingContext2D, v: CropView, s: SegShape, color: string, width = 2, dash?: number[]) {
    g.save();
    g.strokeStyle = color;
    g.lineWidth = width;
    if (dash) g.setLineDash(dash);
    path(g, v, polygon(s), true);
    g.stroke();
    g.restore();
}

/** 机器切分的上下切缝（cord `cut`）：蓝色细线，只画两条折线、不画左右 */
export const CUT_COLOR = 'rgba(37,99,235,0.85)';
export function strokeCut(g: CanvasRenderingContext2D, v: CropView, s: SegShape, color = CUT_COLOR, width = 1.5) {
    g.save();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.setLineDash([4, 3]);
    for (const l of [s.top, s.bottom]) { path(g, v, l, false); g.stroke(); }
    g.restore();
}

/** 折点小方块（精细模式） */
export function drawPoints(g: CanvasRenderingContext2D, v: CropView, s: SegShape, active?: { line: 'top' | 'bottom'; i: number } | null) {
    g.save();
    for (const line of ['top', 'bottom'] as const) {
        s[line].forEach((p, i) => {
            const [x, y] = toView(v, p);
            const on = active && active.line === line && active.i === i;
            const r = on ? 6 : 4.5;
            g.fillStyle = on ? '#c2410c' : '#fff';
            g.strokeStyle = '#15803d';
            g.lineWidth = 1.5;
            g.fillRect(x - r, y - r, 2 * r, 2 * r);
            g.strokeRect(x - r, y - r, 2 * r, 2 * r);
        });
    }
    g.restore();
}
