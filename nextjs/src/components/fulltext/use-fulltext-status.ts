'use client';

import { useEffect, useState } from 'react';
import { fetchFulltextStatus } from '@/lib/fulltext/fulltext-client';

/**
 * 正文搜索是否开放：只看运行时开关（/api/fulltext?op=status，边缘函数读 COS 开关文件、且配了搜索机地址才开）。
 * 返回 null＝还在查。同一页面只查一次。
 * 构建期 NEXT_PUBLIC_FULLTEXT_TAB=0 是兜底的硬关（不查开关、入口一律不出），默认不设＝交给运行时开关。
 */
export function isFulltextBuildEnabled(): boolean {
    return process.env.NEXT_PUBLIC_FULLTEXT_TAB !== '0';
}

let cached: Promise<boolean> | null = null;

/** 测试用：清掉模块内缓存 */
export function resetFulltextStatusCache(): void { cached = null; }

export function useFulltextStatus(fetchImpl?: typeof fetch): boolean | null {
    const build = isFulltextBuildEnabled();
    const [live, setLive] = useState<boolean | null>(build ? null : false);
    useEffect(() => {
        if (!build) return;
        let cancelled = false;
        if (!cached || fetchImpl) cached = fetchFulltextStatus({ fetchImpl }).then((s) => s.enabled);
        void cached.then((v) => { if (!cancelled) setLive(v); });
        return () => { cancelled = true; };
    }, [build, fetchImpl]);
    return live;
}
