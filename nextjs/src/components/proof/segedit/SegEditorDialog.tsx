'use client';
/**
 * 精细模式：模态对话框，大图上仔细调整一格的切分（设计第四节）。
 * - 拖边：整条边挪（上下边保留折线形状）；在上、下边上单击（不拖）：加一个折线点；拖点：挪点；双击点或选中后按 Delete：删点（两端点删不掉）。
 * - 放大 1–4 倍，画面超出时在框里滚动；同页邻格的框与切缝淡灰显示，机器切分的切缝蓝色虚线，起改形状红色虚线。
 * - 撤销／重做（Ctrl+Z／Ctrl+Shift+Z），「还原」回到起改形状；「完成」把形状交回卡片，「取消」或 Esc 不变。
 * 本组件由 SegControls 懒加载（不进首屏包）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { EDIT_COLOR, loadPageImage } from '../CellCrop';
import { addPoint, bounds, hitTest, movePoint, moveEdge, removePoint, sameShape, shapeFromBox, shapeFromCut, type Hit, type Line, type Pt, type SegShape } from './shape';
import { drawPoints, fromView, pagePerPx, strokeCut, strokeShape, viewLimits, type CropView } from './geom';

export interface Neighbor { box: [number, number, number, number]; cut?: { t: Pt[]; b: Pt[] } }

const ZOOMS = [1, 1.5, 2, 3, 4];
const HIT_CSS = 9;

export default function SegEditorDialog({ src, canvasWidth, canvasHeight, orig, initial, machineCut, neighbors, onDone, onCancel }: {
    src: string;
    canvasWidth: number;
    canvasHeight: number;
    /** 起改形状（还原回它） */
    orig: SegShape;
    /** 打开时的形状（卡上可能已经拖过） */
    initial: SegShape;
    machineCut?: SegShape | null;
    neighbors?: Neighbor[];
    onDone: (s: SegShape) => void;
    onCancel: () => void;
}) {
    const [img, setImg] = useState<HTMLImageElement | null | undefined>(undefined);
    const [shape, setShape] = useState<SegShape>(initial);
    const [past, setPast] = useState<SegShape[]>([]);
    const [future, setFuture] = useState<SegShape[]>([]);
    const [zi, setZi] = useState(1);
    const [sel, setSel] = useState<{ line: Line; i: number } | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const box = useRef<HTMLDivElement>(null);
    const drag = useRef<{ hit: Exclude<Hit, null>; start: SegShape; p0: Pt; moved: boolean } | null>(null);
    const viewRef = useRef<CropView | null>(null);

    useEffect(() => { let off = false; loadPageImage(src).then(i => { if (!off) setImg(i); }); return () => { off = true; }; }, [src]);
    useEffect(() => { box.current?.focus(); }, []);

    // 视野（页坐标）：起改与当前形状的外接框，左右各放宽 0.8 倍宽、上下各 1.2 倍高（看得到上下邻字），夹在页内
    const region = useMemo(() => {
        const [x, y, w, h] = bounds({ top: [...orig.top, ...initial.top], bottom: [...orig.bottom, ...initial.bottom] });
        const x0 = Math.max(0, x - 0.8 * w), y0 = Math.max(0, y - 1.2 * h);
        const x1 = Math.min(canvasWidth || Infinity, x + w + 0.8 * w), y1 = Math.min(canvasHeight || Infinity, y + h + 1.2 * h);
        return { x0, y0, w: x1 - x0, h: y1 - y0 };
    }, [orig, initial, canvasWidth, canvasHeight]);

    const commit = useCallback((s: SegShape) => {
        setShape(prev => {
            if (sameShape(prev, s)) return prev;
            setPast(p => [...p.slice(-99), prev]);
            setFuture([]);
            return s;
        });
    }, []);
    const undo = () => { if (!past.length) return; setFuture(f => [shape, ...f]); setShape(past[past.length - 1]); setPast(p => p.slice(0, -1)); setSel(null); };
    const redo = () => { if (!future.length) return; setPast(p => [...p, shape]); setShape(future[0]); setFuture(f => f.slice(1)); setSel(null); };

    // 画图
    useEffect(() => {
        const cv = canvas.current;
        if (!cv || !img) return;
        const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
        const maxW = Math.min(760, (typeof window !== 'undefined' ? window.innerWidth : 800) - 64);
        const maxH = Math.min(720, (typeof window !== 'undefined' ? window.innerHeight : 800) - 240);
        const fit = Math.max(0.05, Math.min(maxW / region.w, maxH / region.h));   // 页像素 → CSS 像素（放大 1 倍时）
        const css = fit * ZOOMS[zi];
        const k = img.naturalWidth / (canvasWidth > 0 ? canvasWidth : img.naturalWidth);
        const view: CropView = { k, sx: region.x0 * k, sy: region.y0 * k, scale: (css * dpr) / k, w: Math.round(region.w * css * dpr), h: Math.round(region.h * css * dpr) };
        viewRef.current = view;
        cv.width = view.w; cv.height = view.h;
        cv.style.width = `${view.w / dpr}px`; cv.style.height = `${view.h / dpr}px`;
        const g = cv.getContext('2d');
        if (!g) return;
        g.drawImage(img, view.sx, view.sy, region.w * k, region.h * k, 0, 0, view.w, view.h);
        for (const n of neighbors ?? []) {
            const ns = (n.cut && shapeFromCut(n.cut)) || null;
            strokeShape(g, view, shapeFromBox(n.box), 'rgba(120,113,108,0.55)', 1);
            if (ns) strokeCut(g, view, ns, 'rgba(120,113,108,0.7)', 1);
        }
        if (machineCut) strokeCut(g, view, machineCut);
        strokeShape(g, view, orig, 'rgba(221,51,51,0.75)', 1.5, [6, 4]);
        strokeShape(g, view, shape, EDIT_COLOR, 2);
        drawPoints(g, view, shape, sel);
    }, [img, region, zi, shape, sel, orig, machineCut, neighbors, canvasWidth]);

    const toPage = (ev: { clientX: number; clientY: number }): Pt | null => {
        const cv = canvas.current, v = viewRef.current;
        if (!cv || !v) return null;
        const r = cv.getBoundingClientRect();
        return fromView(v, [(ev.clientX - r.left) * (cv.width / r.width), (ev.clientY - r.top) * (cv.height / r.height)]);
    };
    const tol = () => {
        const cv = canvas.current, v = viewRef.current;
        if (!cv || !v) return 0;
        return HIT_CSS * (cv.width / cv.getBoundingClientRect().width) * pagePerPx(v);
    };
    const onDown = (ev: PointerEvent<HTMLCanvasElement>) => {
        const p = toPage(ev);
        if (!p) return;
        const hit = hitTest(shape, p, tol());
        if (!hit) { setSel(null); return; }
        ev.preventDefault();
        ev.currentTarget.setPointerCapture?.(ev.pointerId);
        drag.current = { hit, start: shape, p0: p, moved: false };
        if (hit.kind === 'point') setSel({ line: hit.line, i: hit.i });
    };
    const onMove = (ev: PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current, v = viewRef.current;
        if (!d || !v) return;
        const p = toPage(ev);
        if (!p) return;
        if (!d.moved && Math.hypot(p[0] - d.p0[0], p[1] - d.p0[1]) < tol() / 3) return;
        d.moved = true;
        const lim = viewLimits(v);
        if (d.hit.kind === 'point') setShape(movePoint(d.start, d.hit.line, d.hit.i, p, lim));
        else setShape(moveEdge(d.start, d.hit.edge, d.hit.edge === 'top' || d.hit.edge === 'bottom' ? p[1] - d.p0[1] : p[0] - d.p0[0], lim));
    };
    const onUp = (ev: PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current;
        drag.current = null;
        ev.currentTarget.releasePointerCapture?.(ev.pointerId);
        if (!d) return;
        if (d.moved) {   // 拖完记一步撤销
            const end = shape;
            setShape(d.start);
            commit(end);
            return;
        }
        // 单击上、下边：加点
        if (d.hit.kind === 'edge' && (d.hit.edge === 'top' || d.hit.edge === 'bottom')) {
            const r = addPoint(shape, d.hit.edge, d.p0[0]);
            if (r) { commit(r.shape); setSel({ line: d.hit.edge, i: r.index }); }
        }
    };
    const onDbl = (ev: { clientX: number; clientY: number }) => {
        const p = toPage(ev);
        if (!p) return;
        const hit = hitTest(shape, p, tol());
        if (hit?.kind === 'point') { commit(removePoint(shape, hit.line, hit.i)); setSel(null); }
    };
    const onKey = (ev: KeyboardEvent<HTMLDivElement>) => {
        const mod = ev.ctrlKey || ev.metaKey;
        if (ev.key === 'Escape') { ev.preventDefault(); onCancel(); return; }
        if (mod && (ev.key === 'z' || ev.key === 'Z')) { ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return; }
        if (mod && (ev.key === 'y' || ev.key === 'Y')) { ev.preventDefault(); redo(); return; }
        if (!sel) return;
        if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); commit(removePoint(shape, sel.line, sel.i)); setSel(null); return; }
        const step = ev.shiftKey ? 10 : 1;
        const d: Pt = ev.key === 'ArrowUp' ? [0, -step] : ev.key === 'ArrowDown' ? [0, step] : ev.key === 'ArrowLeft' ? [-step, 0] : ev.key === 'ArrowRight' ? [step, 0] : [0, 0];
        if (!d[0] && !d[1]) return;
        ev.preventDefault();
        const p = shape[sel.line][sel.i];
        commit(movePoint(shape, sel.line, sel.i, [p[0] + d[0], p[1] + d[1]], viewRef.current ? viewLimits(viewRef.current) : undefined));
    };

    const nPts = shape.top.length + shape.bottom.length - 4;
    const btn = 'px-3 py-1 rounded-full border border-stone-300 text-sm disabled:opacity-40';
    return (
        <div role="dialog" aria-modal="true" aria-label="精细调整切分" data-testid="seg-dialog"
            onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
            style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(28,25,23,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div ref={box} tabIndex={-1} onKeyDown={onKey}
                style={{ background: '#fffdf8', borderRadius: 12, padding: 16, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100vh - 24px)', display: 'flex', flexDirection: 'column', gap: 10, outline: 'none' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <b style={{ fontSize: 15 }}>精细调整切分</b>
                    <span style={{ fontSize: 12, color: '#78716c' }}>拖边整体挪；在上、下边上单击加折线点；拖点调整；双击点或选中后按 Delete 删点</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button type="button" className={btn} disabled={zi === 0} onClick={() => setZi(z => Math.max(0, z - 1))} aria-label="缩小">－</button>
                    <span style={{ fontSize: 12, minWidth: 36, textAlign: 'center' }} data-testid="seg-zoom">{ZOOMS[zi]}×</span>
                    <button type="button" className={btn} disabled={zi === ZOOMS.length - 1} onClick={() => setZi(z => Math.min(ZOOMS.length - 1, z + 1))} aria-label="放大">＋</button>
                    <button type="button" className={btn} disabled={!past.length} onClick={undo}>撤销</button>
                    <button type="button" className={btn} disabled={!future.length} onClick={redo}>重做</button>
                    <button type="button" className={btn} disabled={sameShape(shape, orig)} onClick={() => { commit(orig); setSel(null); }} data-testid="seg-dialog-reset">还原</button>
                    <span style={{ fontSize: 12, color: '#78716c' }} data-testid="seg-npts">{nPts ? `已加 ${nPts} 个折线点` : '没有折线点'}</span>
                </div>
                <div style={{ overflow: 'auto', maxWidth: 'calc(100vw - 56px)', maxHeight: 'calc(100vh - 200px)', background: '#eee', borderRadius: 6 }}>
                    {img === null ? <div style={{ padding: 24, color: '#999' }}>原图加载失败</div>
                        : <canvas ref={canvas} data-testid="seg-canvas" style={{ display: 'block', touchAction: 'none', cursor: 'crosshair' }}
                            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={onDbl} />}
                </div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', fontSize: 12, color: '#78716c' }}>
                    <span style={{ marginRight: 'auto' }}>
                        <span style={{ color: '#15803d' }}>━</span> 调整后　<span style={{ color: '#dd3333' }}>┅</span> 原框　<span style={{ color: '#2563eb' }}>┅</span> 机器切缝　<span style={{ color: '#a8a29e' }}>━</span> 邻格
                    </span>
                    <button type="button" className={btn} onClick={onCancel}>取消</button>
                    <button type="button" className="px-4 py-1 rounded-full text-sm text-white" style={{ background: '#15803d' }} data-testid="seg-dialog-done" onClick={() => onDone(shape)}>完成</button>
                </div>
            </div>
        </div>
    );
}
