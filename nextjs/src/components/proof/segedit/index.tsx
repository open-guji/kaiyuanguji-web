'use client';
/**
 * 审阅卡「调整切分」对外唯一出口（设计：docs/审阅卡切分调整-设计.md）。
 * <SegControls> ＝ 卡片裁图（CellCrop，画机器切缝）＋ 简单模式拖动层 ＋ 按钮 ＋ 精细对话框入口；改过就经 onChange 交出票字段 `seg`。
 * ProofingPanel 只引这一个组件；形状规则在 shape.ts，坐标与画图在 geom.ts。
 */
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CellCrop from '../CellCrop';
import type { CellCrop as CropInfo } from '@/lib/proofing';
import SegOverlay from './SegOverlay';
import { shapeFromBox, shapeFromCut, type SegFrom, type SegShape, type SegVote } from './shape';
import type { CropView } from './geom';
import type { Neighbor } from './SegEditorDialog';
import { useSegEdit } from './useSegEdit';

export type { SegVote } from './shape';
export { validateShape } from './shape';

const SegEditorDialog = dynamic(() => import('./SegEditorDialog'), { ssr: false });

/** 卡片的框 → 起改形状、来源；页尺寸不知道（canvas 高为 0）就不能改，返回 null */
export function segInit(crop: CropInfo): { orig: SegShape; machineCut: SegShape | null; from: SegFrom; wh: [number, number]; cellsSha?: string } | null {
    const W = crop.canvasWidth, H = crop.canvasHeight ?? 0;
    if (!(W > 0 && H > 0)) return null;
    const machineCut = crop.cut ? shapeFromCut(crop.cut) : null;
    const from: SegFrom = machineCut ? 'cut' : crop.estimated || crop.boxFrom === 'est' ? 'est' : crop.boxFrom === 'item' || crop.boxFrom === 'cutbox' ? 'cutbox' : 'box';
    return { orig: machineCut ?? shapeFromBox(crop.box), machineCut, from, wh: [W, H], ...(crop.pageSha ? { cellsSha: crop.pageSha } : {}) };
}

const PILL: React.CSSProperties = { fontSize: 12, padding: '2px 10px', borderRadius: 999, border: '1px solid #d6cbb8', background: '#fff', color: '#6b5a48', cursor: 'pointer' };

export function SegControls({ src, crop, size = 160, disabled, neighbors, onChange }: {
    src: string;
    crop: CropInfo;
    size?: number;
    disabled?: boolean;
    /** 同页邻格（精细对话框里做参照）；打开对话框时才取 */
    neighbors?: () => Neighbor[];
    /** 切分改过（或还原）时通知；undefined＝没改 */
    onChange: (v: SegVote | undefined) => void;
}) {
    const init = useMemo(() => segInit(crop), [crop]);
    const ed = useSegEdit(init);
    const [editing, setEditing] = useState(false);
    const [dialog, setDialog] = useState<Neighbor[] | null>(null);
    const [view, setView] = useState<CropView | null>(null);
    const [cssScale, setCssScale] = useState(1);
    const wrap = useRef<HTMLDivElement>(null);
    const onView = useCallback((v: CropView) => {
        setView(v);
        requestAnimationFrame(() => { const w = wrap.current?.getBoundingClientRect().width; if (w && v.w) setCssScale(w / v.w); });
    }, []);
    const voteKey = ed.vote ? JSON.stringify(ed.vote) : '';
    const cb = useRef(onChange);
    cb.current = onChange;
    useEffect(() => { cb.current(voteKey ? JSON.parse(voteKey) : undefined); }, [voteKey]);

    const showEdit = editing || ed.changed;
    return (
        <div data-testid="seg-controls">
            <div ref={wrap} style={{ position: 'relative', display: 'inline-block', lineHeight: 0 }}>
                <CellCrop src={src} crop={crop} estimated={crop.estimated && !showEdit} size={size} cut={init?.machineCut} edit={showEdit ? ed.shape : null} onView={onView} />
                {editing && view && ed.shape && <SegOverlay shape={ed.shape} view={view} cssScale={cssScale} disabled={disabled} onChange={s => ed.setShape(s)} />}
            </div>
            {init && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', marginTop: 4, maxWidth: Math.max(size, 160) }}>
                    {ed.changed && <span data-testid="seg-changed" style={{ fontSize: 12, color: '#15803d' }}>已调整切分</span>}
                    {!editing
                        ? <button type="button" data-testid="seg-start" disabled={disabled} style={PILL} title="拖动绿框四边调整这一格的切分范围；提交这张卡时一起交" onClick={() => setEditing(true)}>{ed.changed ? '再调整' : '调整切分'}</button>
                        : <button type="button" data-testid="seg-finish" style={{ ...PILL, borderColor: '#15803d', color: '#15803d' }} onClick={() => setEditing(false)}>完成</button>}
                    {editing && <button type="button" data-testid="seg-fine" disabled={disabled} style={PILL} title="打开大图，仔细拖动、添加折线点" onClick={() => setDialog(neighbors?.() ?? [])}>精细调整…</button>}
                    {ed.changed && <button type="button" data-testid="seg-reset" disabled={disabled} style={PILL} onClick={() => { ed.reset(); setEditing(false); }}>还原</button>}
                </div>
            )}
            {dialog && init && ed.shape && (
                <SegEditorDialog src={src} canvasWidth={init.wh[0]} canvasHeight={init.wh[1]} orig={init.orig} initial={ed.shape} machineCut={init.machineCut} neighbors={dialog}
                    onCancel={() => setDialog(null)}
                    onDone={s => { ed.setShape(s, 'fine'); setDialog(null); }} />
            )}
        </div>
    );
}
