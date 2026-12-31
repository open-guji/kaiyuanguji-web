import type React from 'react';

// 校对面板与讨论区共用的按钮样式
/** 按钮外观：都有边框和底色，一眼看得出能点；选中的绿框绿底 */
export type BtnKind = 'cand' | 'act' | 'primary' | 'small';
export function btnStyle(kind: BtnKind, on = false, disabled = false): React.CSSProperties {
    const base: React.CSSProperties = {
        border: '1px solid #b8ad9a', borderRadius: 6, background: '#fff', color: '#333', cursor: disabled ? 'default' : 'pointer',
        padding: '3px 10px', fontSize: 14, lineHeight: 1.4, boxShadow: '0 1px 0 rgba(0,0,0,0.06)', opacity: disabled ? 0.45 : 1,
    };
    if (kind === 'cand') Object.assign(base, { fontSize: 22, padding: '2px 10px', minWidth: 52, background: '#fffdf7' });
    if (kind === 'primary') Object.assign(base, { background: '#7a3b1d', borderColor: '#7a3b1d', color: '#fff' });
    if (kind === 'small') Object.assign(base, { fontSize: 12, padding: '1px 8px' });
    if (on) Object.assign(base, { border: '2px solid #2a7', background: '#e6f5ec', color: '#1b6b44' });
    return base;
}
export const BTN_CLASS = 'hover:brightness-95 active:brightness-90 disabled:hover:brightness-100';
