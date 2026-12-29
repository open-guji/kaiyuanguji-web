'use client';
/** 一张卡的切分编辑状态：起改形状、当前形状、模式；对外只给形状、改形状、还原，和算好的票字段 `vote` */
import { useCallback, useMemo, useState } from 'react';
import { sameShape, toVote, type SegFrom, type SegMode, type SegShape, type SegVote } from './shape';

export interface SegEditInit { orig: SegShape; from: SegFrom; wh: [number, number]; cellsSha?: string }

export function useSegEdit(init: SegEditInit | null) {
    const key = init ? JSON.stringify([init.orig, init.from, init.wh, init.cellsSha ?? '']) : '';
    // 起改形状换了（换了格、cord 刷新）就丢掉旧的编辑
    const [state, setState] = useState<{ key: string; shape: SegShape | null; mode: SegMode }>({ key, shape: null, mode: 'simple' });
    const cur = state.key === key ? state : { key, shape: null, mode: 'simple' as SegMode };
    const shape = cur.shape ?? init?.orig ?? null;
    const changed = !!(init && cur.shape && !sameShape(cur.shape, init.orig));
    const setShape = useCallback((s: SegShape, mode?: SegMode) => setState(p => ({ key, shape: s, mode: mode ?? (p.key === key ? p.mode : 'simple') })), [key]);
    const reset = useCallback(() => setState({ key, shape: null, mode: 'simple' }), [key]);
    const vote: SegVote | undefined = useMemo(
        () => (init && cur.shape ? toVote(cur.shape, init.orig, { mode: cur.mode, wh: init.wh, from: init.from, cellsSha: init.cellsSha }) : undefined),
        [init, cur.shape, cur.mode],
    );
    return { shape, orig: init?.orig ?? null, mode: cur.mode, changed, setShape, reset, vote };
}
