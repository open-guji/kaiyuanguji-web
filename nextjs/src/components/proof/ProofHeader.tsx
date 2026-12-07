'use client';

import Link from 'next/link';

export interface ProofBookInfo { title: string; author?: string }

/**
 * 校对页与反馈页共用的页头：左边书名＋状态标＋一行作者、册名，右边一个「返回阅读」按钮（朱砂描边的药丸，不再是浏览器默认样的小方块）。
 * 窄屏按钮落到标题下面。
 */
export default function ProofHeader({ back, info, sub, badge }: { back: string; info: ProofBookInfo | null; sub?: string; badge: string }) {
    const line = [info?.author, sub].filter(Boolean).join(' · ');
    return (
        <header data-testid="proofing-header" style={{ borderBottom: '1px solid var(--color-tint-2)', backgroundColor: 'var(--color-raise)' }}>
            <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <h1 className="m-0 text-[22px] font-semibold leading-tight sm:text-[26px]" style={{ fontFamily: 'var(--font-serif)', color: 'var(--color-ink)' }}>
                            {info?.title ?? badge}
                        </h1>
                        <span className="rounded px-2 py-0.5 text-[13px] font-medium" style={{ backgroundColor: 'var(--color-zhu)', color: '#fff' }}>{badge}</span>
                    </div>
                    {line && <p className="m-0 mt-0.5 text-[14px]" style={{ color: 'var(--color-ink-2)' }}>{line}</p>}
                </div>
                <Link href={back} className="og-ph-back">
                    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    返回阅读
                </Link>
            </div>
        </header>
    );
}
