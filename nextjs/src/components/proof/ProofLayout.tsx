'use client';

// 判字（ProofingPanel）与文本讨论（TextDiscussion）共用的页面骨架：目录｜整页图｜卡片列表。
// 两处只是卡片内容不同：判字卡是候选字，文本讨论卡是读者意见与自由讨论。
import React, { useCallback, useEffect, useState } from 'react';
import { BTN_CLASS, btnStyle } from '@/components/proof/proofStyle';

/** 整页图开关（桌面也可关：不看原图的快速模式）；记在本机，下次进来沿用 */
export function usePagePanelOpen(): [boolean, (f: (v: boolean) => boolean) => void] {
    const [open, setOpenRaw] = useState(true);
    useEffect(() => { try { if (localStorage.getItem('kyg-proof-nopage') === '1') setOpenRaw(false); } catch { /* 无存储就默认开 */ } }, []);
    const setOpen = useCallback((f: (v: boolean) => boolean) => {
        setOpenRaw((v) => { const n = f(v); try { localStorage.setItem('kyg-proof-nopage', n ? '0' : '1'); } catch { /* 存不了就算了 */ } return n; });
    }, []);
    return [open, setOpen];
}

/** 外框：左边目录（`toc`，窄屏自己折成顶部一条），右边是内容 */
export function ProofFrame({ toc, children }: { toc: React.ReactNode; children: React.ReactNode }) {
    return (
        <div className="mx-auto max-w-[1400px] px-4 py-6">
            <div className="xl:flex xl:items-start xl:gap-5">
                {toc}
                <div className="min-w-0 flex-1">{children}</div>
            </div>
        </div>
    );
}

/** 内容区：左边粘在视口里的整页图（`page`），右边是卡片列表（`children`） */
export function ProofSplit({ page, open, setOpen, children }: { page: React.ReactNode; open: boolean; setOpen: (f: (v: boolean) => boolean) => void; children: React.ReactNode }) {
    return (
        <div className="lg:flex lg:items-start lg:gap-6">
            <aside className={`sticky top-[var(--nav-h)] z-10 mb-4 bg-[var(--color-paper)] py-2 [--proof-page-h:38vh] lg:top-[calc(var(--nav-h)+1rem)] lg:[--proof-page-h:calc(100vh-var(--nav-h)-6rem)] lg:mb-0 ${open ? 'lg:w-[46%]' : 'lg:w-auto'} lg:shrink-0 lg:py-0`}>
                <button type="button" className={BTN_CLASS} data-testid="toggle-page-panel" onClick={() => setOpen(v => !v)} aria-expanded={open} style={{ ...btnStyle('small'), marginBottom: 4 }}>
                    {open ? '不看原图（快速）' : '显示整页图'}
                </button>
                <div className={open ? '' : 'hidden'}>{page}</div>
            </aside>
            <div className="min-w-0 lg:flex-1">{children}</div>
        </div>
    );
}
