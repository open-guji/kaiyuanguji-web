'use client';
/**
 * 校对页的单字图：一律取整页书影（Commons 或 COS 整页，摆正成本站页图坐标），按格的坐标在浏览器里截取。
 * 不再读预切的单字小图／sprite（用户 12-08 定：只有 Commons、COS 两种整页图，左边显示整页，右边卡片按坐标截）。
 */
import { useEffect, useRef, useState } from 'react';
import { commonsResolver } from '@/lib/commons-warp';
import { boxInCrop, cropRect, type FrameGeom } from '@/lib/proofing';
import { eraseThinLines, frameBand, keepBox } from '@/lib/frame-erase';
import { dimOutside, strokeCut, strokeShape, type CropView } from './segedit/geom';
import type { SegShape } from './segedit/shape';

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

/** 取整页书影：`#bimwarp=` 地址（Commons／COS 整页）先按矩阵摆正成页图坐标，裁图和框才对得上；失败不缓存 */
export function loadPageImage(url: string): Promise<HTMLImageElement | null> {
    let p = imageCache.get(url);
    if (!p) {
        // 本站图：原宽档（放大档）多数书已删，取不到就退阅读档（1200 宽，按比例截，框照样对得上）
        const read = readingTierOf(url);
        const once = () => commonsResolver(url) ?? plain(url).then(img => img ?? (read ? plain(read) : null));
        // 整簇一屏几十格、几十页同时开（12-24 测试站 Commons 对康熙 04 册大批 429、字图成灰块）：同时最多 LOAD_MAX 页在取，取不到隔一会儿再试一次
        p = gate(async () => (await once()) ?? (await new Promise(r => setTimeout(r, RETRY_MS)), await once()));
        imageCache.set(url, p);
        p.then(img => { if (!img) imageCache.delete(url); });
    }
    return p;
}

const LOAD_MAX = 4;
const RETRY_MS = 1500;
let running = 0;
const waiting: (() => void)[] = [];
async function gate<T>(job: () => Promise<T>): Promise<T> {
    if (running >= LOAD_MAX) await new Promise<void>(r => waiting.push(r));
    running++;
    try { return await job(); } finally { running--; waiting.shift()?.(); }
}

function plain(url: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });
}

/** 本站 IIIF 原宽档地址 → 同页阅读档（`/full/<宽>,/` 换成 1200）；已是阅读档或不是这种地址返回 null */
export function readingTierOf(url: string): string | null {
    const m = /\/full\/(\d+),\//.exec(url);
    if (!m || m[1] === '1200' || url.includes('#bimwarp=')) return null;
    return url.replace(/\/full\/\d+,\//, '/full/1200,/');
}

/**
 * 抹框线：在刚画好的裁图上就地擦（`lib/frame-erase`）。像素读不回来（跨域图画布被污染）就不擦，照常显示——校对不受影响。
 * `k`＝原图宽÷canvas 宽，`sx/sy`＝裁图左上角（原图像素），`scale`＝裁图到画布的缩放。
 */
function eraseFrame(g: CanvasRenderingContext2D, w: number, h: number, fr: FrameGeom, k: number, sx: number, sy: number, scale: number, own: [number, number, number, number]) {
    try {
        const id = g.getImageData(0, 0, w, h);
        const toCrop = (x: number, y: number): [number, number] => [(x * k - sx) * scale, (y * k - sy) * scale];
        const hw = Math.max(1.5, 5 * k * scale);
        const mask = frameBand(w, h, fr, toCrop, hw);
        keepBox(mask, w, h, own[0], own[1], own[0] + own[2], own[1] + own[3]);   // 本格字块不擦：假框会抹掉字的细横画（内→丙形）
        if (eraseThinLines(id, mask, Math.max(1, Math.ceil(3 * k * scale)))) g.putImageData(id, 0, 0);
    } catch { /* 跨域图读不回像素：保留框线 */ }
}

/** 大卡（size ≥ 120）：裁图四周多留一点（0.35→0.5），框外盖淡白；小缩略图不变 */
export const BIG_CARD = 120;
export const PAD_SMALL = 0.35;
export const PAD_BIG = 0.5;
export const OUTSIDE_DIM = 0.3;
/** 读者调整过的切分范围画绿色 */
export const EDIT_COLOR = 'rgba(21,128,61,0.95)';

/** 只负责把整页图的一块画出来，不读回像素。裁图带四周方便认字，红框标出这一格实际识别的范围（用户 2026-10-20） */
export default function CellCrop({ src, crop, estimated, size = 160, onResult, cut, edit, onView }: {
    /** 画好了（true）或图没取到（false）时通知一次；整簇确认靠它把没图的格挡在外面 */ onResult?: (ok: boolean) => void;
    src: string; crop: { box: [number, number, number, number]; canvasWidth: number; frame?: FrameGeom }; estimated?: boolean; size?: number;
    /** 机器切分的上下切缝（cord `cut`，页坐标）：在红框之外画蓝色虚线 */
    cut?: SegShape | null;
    /** 读者正在调整的切分形状（页坐标）：给了就画绿色轮廓代替红框，框外淡白按它盖 */
    edit?: SegShape | null;
    /** 画好后告诉调用方画布显示的是页上哪一块（叠在上面的拖动层用它换算坐标） */
    onView?: (v: CropView) => void;
}) {
    const [bx, by, bw, bh] = crop.box;
    const cw = crop.canvasWidth;
    const ref = useRef<HTMLCanvasElement>(null);
    const [failed, setFailed] = useState(false);
    const report = useRef(onResult);
    report.current = onResult;
    const viewCb = useRef(onView);
    viewCb.current = onView;
    // 形状按内容比较（每次渲染新建的数组不触发重画）
    const cutKey = cut ? JSON.stringify(cut) : '';
    const editKey = edit ? JSON.stringify(edit) : '';
    const big = size >= BIG_CARD;                       // 小缩略图（64）保持原样
    const pad = big ? PAD_BIG : PAD_SMALL;
    useEffect(() => {
        let cancelled = false;
        loadPageImage(src).then(img => {
            const cv = ref.current;
            if (cancelled || !cv) return;
            if (!img) { report.current?.(false); return setFailed(true); }
            const c = { box: [bx, by, bw, bh] as [number, number, number, number], seq: '', canvasWidth: cw };
            const [sx, sy, sw, sh] = cropRect(c, img.naturalWidth, img.naturalHeight, pad);
            const scale = Math.min(2, size / Math.max(sw, sh));
            cv.width = Math.max(1, Math.round(sw * scale));
            cv.height = Math.max(1, Math.round(sh * scale));
            const g = cv.getContext('2d');
            if (!g) { report.current?.(true); return; }   // 没有画布环境（测试）：不挡
            g.drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
            const [ix, iy, iw, ih] = boxInCrop(c, img.naturalWidth, img.naturalHeight, pad).map(n => n * scale);
            if (crop.frame) eraseFrame(g, cv.width, cv.height, crop.frame, (img.naturalWidth / (cw > 0 ? cw : img.naturalWidth)), sx, sy, scale, [ix, iy, iw, ih]);
            const view: CropView = { k: img.naturalWidth / (cw > 0 ? cw : img.naturalWidth), sx, sy, scale, w: cv.width, h: cv.height };
            const editShape: SegShape | null = editKey ? JSON.parse(editKey) : null;
            const cutShape: SegShape | null = cutKey ? JSON.parse(cutKey) : null;
            // 大卡（≥120）把框外盖一层淡白：眼睛落在要判的这一格上，框外的邻字、八角书名框的外沿退到背景里（12-22，康熙「框线看着像切坏」）
            if (big && !estimated) {
                if (editShape) dimOutside(g, view, editShape, OUTSIDE_DIM);
                else {
                    g.save();
                    g.fillStyle = `rgba(255,255,255,${OUTSIDE_DIM})`;
                    g.beginPath(); g.rect(0, 0, cv.width, cv.height); g.rect(ix, iy, iw, ih); g.fill('evenodd');
                    g.restore();
                }
            }
            if (cutShape) strokeCut(g, view, cutShape);   // 机器切分的上下切缝（折线）：蓝色虚线
            if (editShape) strokeShape(g, view, editShape, EDIT_COLOR, 2);   // 读者调整过的范围：绿色实线代替红框
            else {
                g.strokeStyle = estimated ? 'rgba(230,140,0,0.95)' : 'rgba(221,51,51,0.9)';
                if (estimated) g.setLineDash([5, 4]);   // 推算的位置画虚线，别当成实测框
                g.lineWidth = 2;
                g.strokeRect(ix - 1, iy - 1, iw + 2, ih + 2);
            }
            viewCb.current?.(view);
            report.current?.(true);
        });
        return () => { cancelled = true; };
    }, [src, bx, by, bw, bh, cw, estimated, size, crop.frame, big, pad, cutKey, editKey]);
    if (failed) return <div style={{ color: '#999', fontSize: 12 }}>原图加载失败</div>;
    return <canvas ref={ref} aria-label="原页裁图（红框是这一格）" style={{ maxWidth: size, maxHeight: size, background: '#eee' }} />;
}
