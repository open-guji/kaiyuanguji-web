'use client';

/**
 * 浏览器端读全站统计 site-stats.json（正式站不少页面是静态导出，只能在浏览器里取）：
 * - cos：`${COS_BASE}/current/site-stats.json?v=<版本键>`（与 meta-home 同口径）
 * - bundle：同站 `/data/site-stats.json`
 * - github／local：没有构建期产物，返回 null
 * 取不到一律 null，调用处不显示这项数字。同一数据源只请求一次，多个组件共用。
 */
import { useEffect, useState } from 'react';
import type { DataSource } from '@/lib/constants';
import { COS_BASE, resolveCosVersion } from '@/lib/cos-storage';
import { normalizeSiteStats } from './normalize';
import type { SiteStats } from './types';

export const SITE_STATS_PATH = 'site-stats.json';

export async function siteStatsUrl(source: DataSource): Promise<string | null> {
    if (source === 'cos') {
        if (!COS_BASE) return null;
        const v = await resolveCosVersion();
        return `${COS_BASE}/current/${SITE_STATS_PATH}?v=${encodeURIComponent(v)}`;
    }
    if (source === 'bundle') return `/data/${SITE_STATS_PATH}`;
    return null;
}

export async function fetchSiteStats(source: DataSource, fetchImpl: typeof fetch = fetch): Promise<SiteStats | null> {
    try {
        const url = await siteStatsUrl(source);
        if (!url) return null;
        const res = await fetchImpl(url);
        if (!res.ok) return null;
        return normalizeSiteStats(await res.json());
    } catch {
        return null;
    }
}

const inflight = new Map<DataSource, Promise<SiteStats | null>>();

/** 同一时刻多个组件同时要，只发一次请求（完成后不留缓存，浏览器 HTTP 缓存负责之后的重复读） */
export function loadSiteStats(source: DataSource): Promise<SiteStats | null> {
    let p = inflight.get(source);
    if (!p) {
        p = fetchSiteStats(source).finally(() => inflight.delete(source));
        inflight.set(source, p);
    }
    return p;
}

/** 取到之前与取不到时为 null */
export function useSiteStats(source: DataSource): SiteStats | null {
    const [stats, setStats] = useState<SiteStats | null>(null);
    useEffect(() => {
        let cancelled = false;
        loadSiteStats(source).then((s) => { if (!cancelled) setStats(s); });
        return () => { cancelled = true; };
    }, [source]);
    return stats;
}
