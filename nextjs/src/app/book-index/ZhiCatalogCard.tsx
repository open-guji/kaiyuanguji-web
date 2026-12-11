'use client';

/**
 * 「历代史志」标题栏右侧的「四部分类目录」入口卡（12-11 Sheldon 定：顶栏「目录」「元数据」合并后，
 * 原 /catalog 从这里进）。数字读全站统计 site-stats（lib/site-stats，catalogSummary）：
 *   作品数 ＝ 各部的书数之和 ＋ 未分类的书（只数书，不含文、诗词等单篇）；部 ＝ 四部条数；类 ＝ 各部二级类目之和。
 * book-index-ui 的 MetaHomeView 没有给该行留插槽，这里把卡片 portal 进 #zhi 分区的第一个子元素（标题栏，flex 行，卡片靠右；
 * 样式契约不许写 .bim-* 选择器，所以按 id＋结构位置取，不按类名）；
 * 找不到该行（没有史志数据、分区整块隐藏）或没有分类数据就不出卡。
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { META_HOME_SECTION_IDS } from 'book-index-ui';
import { CATALOG_PATH } from '@/app/catalog/catalog-route';
import { useSiteT } from '@/i18n/use-site-t';
import { catalogSummary } from '@/lib/site-stats/normalize';
import type { SiteStats } from '@/lib/site-stats/types';

const CSS = `
.og-zhi-card { margin-left: auto; align-self: center; display: block; padding: 8px 14px; min-width: 200px;
  border: 1px solid var(--bim-rule-dashed); background: var(--bim-card-bg); color: var(--bim-ink); text-decoration: none; line-height: 1.5; }
.og-zhi-card:hover { border-color: var(--bim-accent); }
.og-zhi-card b { display: block; font-size: 15px; font-weight: 600; letter-spacing: 0.08em; }
.og-zhi-card small { display: block; font-size: 12.5px; color: var(--bim-meta-fg); }
@media (max-width: 720px) { .og-zhi-card { margin-left: 0; align-self: stretch; } }
`;

/** ready：分区数据已渲染（#zhi 行出现后才找得到挂载点） */
export default function ZhiCatalogCard({ stats: siteStats, ready }: { stats: SiteStats | null; ready: boolean }) {
    const t = useSiteT();
    const [host, setHost] = useState<Element | null>(null);
    const stats = catalogSummary(siteStats);
    useEffect(() => {
        setHost(stats ? document.getElementById(META_HOME_SECTION_IDS.zhi)?.firstElementChild ?? null : null);
    }, [stats, ready]);
    if (!stats || !host) return null;
    return createPortal(
        <>
            <style>{CSS}</style>
            <a className="og-zhi-card" href={CATALOG_PATH} data-zhi-catalog-card>
                <b>{t('bookIndex.catalogCard.title')}</b>
                <small>{t('bookIndex.catalogCard.summary', { works: stats.works.toLocaleString('en-US'), bu: String(stats.bu), classes: String(stats.classes) })}</small>
            </a>
        </>,
        host,
    );
}
