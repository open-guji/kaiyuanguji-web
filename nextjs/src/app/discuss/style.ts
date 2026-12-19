import type React from 'react';

// 讨论区几个组件共用的两个小样式
export const line = { borderColor: 'var(--color-tint-2)' };
export const chip = (on: boolean): React.CSSProperties => ({
    border: '1px solid var(--color-tint-2)', borderRadius: 999, padding: '2px 10px', fontSize: 13, cursor: 'pointer',
    background: on ? 'var(--color-ink)' : 'transparent', color: on ? 'var(--color-paper)' : 'var(--color-ink)',
});
