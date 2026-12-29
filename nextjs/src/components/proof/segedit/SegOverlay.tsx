'use client';
/**
 * 简单模式：叠在卡片裁图画布上的透明层，四条边各一个拖动把手（上下边拖 y，左右边拖 x）。鼠标、触屏都能拖；
 * 把手可聚焦，方向键每次挪 1 页像素（Shift 10）。拖动夹在裁图看得见的范围里，不合法的位置直接夹住、不弹错。
 */
import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { moveEdge, yAt, type Edge, type SegShape } from './shape';
import { pagePerPx, toView, viewLimits, type CropView } from './geom';

const EDGE_LABEL: Record<Edge, string> = { top: '上边', bottom: '下边', left: '左边', right: '右边' };

/** 一条边的把手中点（页坐标） */
export function edgeMid(s: SegShape, e: Edge): [number, number] {
    if (e === 'top' || e === 'bottom') {
        const l = s[e];
        const x = (l[0][0] + l[l.length - 1][0]) / 2;
        return [x, yAt(l, x)];
    }
    const t = e === 'left' ? s.top[0] : s.top[s.top.length - 1];
    const b = e === 'left' ? s.bottom[0] : s.bottom[s.bottom.length - 1];
    return [(t[0] + b[0]) / 2, (t[1] + b[1]) / 2];
}

export default function SegOverlay({ shape, view, cssScale, onChange, disabled }: {
    shape: SegShape;
    view: CropView;
    /** 画布 CSS 像素 ÷ 画布像素（画布被 maxWidth 缩小时 < 1） */
    cssScale: number;
    onChange: (s: SegShape) => void;
    disabled?: boolean;
}) {
    const drag = useRef<{ edge: Edge; start: SegShape; x: number; y: number } | null>(null);
    const perCss = pagePerPx(view) / (cssScale || 1);   // 一个 CSS 像素是几页像素
    const lim = viewLimits(view);
    const down = (edge: Edge) => (ev: PointerEvent<HTMLButtonElement>) => {
        if (disabled) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.currentTarget.setPointerCapture?.(ev.pointerId);
        drag.current = { edge, start: shape, x: ev.clientX, y: ev.clientY };
    };
    const move = (ev: PointerEvent<HTMLButtonElement>) => {
        const d = drag.current;
        if (!d) return;
        ev.preventDefault();
        const dd = (d.edge === 'top' || d.edge === 'bottom' ? ev.clientY - d.y : ev.clientX - d.x) * perCss;
        onChange(moveEdge(d.start, d.edge, dd, lim));
    };
    const up = (ev: PointerEvent<HTMLButtonElement>) => {
        drag.current = null;
        ev.currentTarget.releasePointerCapture?.(ev.pointerId);
    };
    const key = (edge: Edge) => (ev: KeyboardEvent<HTMLButtonElement>) => {
        const step = ev.shiftKey ? 10 : 1;
        const vertical = edge === 'top' || edge === 'bottom';
        const d = vertical ? (ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0) : (ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0);
        if (!d || disabled) return;
        ev.preventDefault();
        ev.stopPropagation();
        onChange(moveEdge(shape, edge, d, lim));
    };
    return (
        <div data-testid="seg-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            {(['top', 'bottom', 'left', 'right'] as const).map(edge => {
                const [vx, vy] = toView(view, edgeMid(shape, edge));
                const vertical = edge === 'top' || edge === 'bottom';
                const st: CSSProperties = {
                    position: 'absolute', left: vx * cssScale, top: vy * cssScale, transform: 'translate(-50%, -50%)',
                    width: vertical ? 26 : 10, height: vertical ? 10 : 26, padding: 0, borderRadius: 4,
                    background: '#15803d', border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,0.25)',
                    cursor: vertical ? 'ns-resize' : 'ew-resize', pointerEvents: disabled ? 'none' : 'auto', touchAction: 'none',
                };
                return <button key={edge} type="button" data-testid={`seg-handle-${edge}`} aria-label={`拖动${EDGE_LABEL[edge]}（方向键微调）`} title={`拖动${EDGE_LABEL[edge]}`}
                    style={st} onPointerDown={down(edge)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key(edge)} />;
            })}
        </div>
    );
}
