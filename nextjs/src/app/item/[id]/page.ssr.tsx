// W2-1（31 卡 §A）：条目页 /item/<id> 函数按请求服务端渲染。
//
// 文件名带 .ssr：只有全栈构建（KYG_RENDER_MODE=fullstack，测试站）才把它当页面
// （next.config.ts 的 pageExtensions）；正式站静态导出看不到它——动态路由在
// output: 'export' 下没有 generateStaticParams 会直接构建失败，且正式站产物须与改前一致。
//
// W2-1：服务端取数＋首屏摘要（书名／作者／卷数／简介）直接进 HTML，客户端详情组件照旧挂载。
// W2-2：头部按 31 卡 §A.5 字段表出（title／description／canonical／OpenGraph／JSON-LD）；
//   被并条目跳到目标页（12-21 起由页面出提示页自己跳，不再 308，见 RedirectNotice）；其余查不到的 id 真 404（noindex）。
// PH：查不到的草稿 id 查 h1 升格对照表分片，升格了就一跳 308 到正式 id；对照表确定
//   没有它就 404；查不了（旧 root、h1 故障）才照旧 307 回 /book-index 由客户端查表。/book-index?id= → /item/ 的跳转在 app/book-index/BookIndexEntry.tsx（浏览器里换算）。
// 按改动清缓存与 sitemap 归 W2-3。
import '@/lib/server/local-public-data'; // 本地联调读 public/data/（KYG_LOCAL_PUBLIC_DATA=1）；正式构建不生效
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_NAME, SITE_URL } from '@/lib/constants';
import { getItemServer, getPromotionServer, type ItemEntry } from '@/lib/server/item-data';
import { startRenderTiming, serverTimingValue } from '@/lib/server/render-timing';
import { summarizeItem, type ItemSummary } from '@/lib/server/item-summary';
import { buildItemSeo, jsonLdScript, type ItemSeo } from '@/lib/server/item-seo';
import { resolveItemRedirect } from '@/lib/server/item-redirect';
import { seedForItem } from '@/lib/server/item-seed';
import ItemDetailClient from './ItemDetailClient';
import ItemSummaryView from './ItemSummaryView';
import RedirectNotice from '@/components/common/RedirectNotice';
import { simplifyMetadata } from '@/lib/server/simplify';
import { getSiteT } from '@/i18n/translate';

// 页面缓存：CDN 按 s-maxage 缓存（EdgeOne 上 Next 自己的 ISR 缓存不持久，25 卡）。
// 12-01 起 1 天（EdgeOne 免费档云函数 11-30 用尽：每次缓存过期＝一次云函数执行，爬虫一遍十几万条目）。
// 数据发布后由 /internal/revalidate 与发布后清缓存按改动失效，不靠过期。
export const revalidate = 86400;
export const dynamicParams = true;

// 构建时一条都不预渲染（31 卡 §A.2：每页 10 个文件，全量上不了 EdgeOne）
export async function generateStaticParams(): Promise<{ id: string }[]> {
    return [];
}

type Props = { params: Promise<{ id: string }> };

type Loaded = ItemSummary & { source: 'h1' | 'current'; version: string; seo: ItemSeo; entry: ItemEntry };
/** 被并条目、已升格草稿、对照表查不了：不抛 redirect，页面出提示页自己跳（见 RedirectNotice） */
type Redirected = { redirectTo: string };

/**
 * 取条目并判断跳转。generateMetadata 与页面各调一次，取数有进程内缓存，不会重复回源。
 * 返回 null ＝ 真 404；Redirected ＝ 被并条目／已升格草稿（判断在 item-redirect.ts）。
 * 12-21 起不在中间件、也不在这里抛 redirect：中间件现查条目让命中的页面也慢近 1 秒，页面抛 redirect 在 ISR 未命中时会把 Location 写两遍
 * （见 item-redirect.ts 文件头），所以出 200 的提示页，浏览器自己跳。
 */
/** 取数耗时（毫秒）：generateMetadata 与页面各调一次 load，第一次才真正回源，所以记最大的那次，页面渲染完写进计时 */
const loadMs = new Map<string, { item: number; redirect: number }>();

async function load(id: string): Promise<Loaded | Redirected | null> {
    const t0 = Date.now();
    const hit = await getItemServer(id);
    const t1 = Date.now();
    const r = await resolveItemRedirect(id, hit, getPromotionServer);
    const prev = loadMs.get(id);
    const cur = { item: t1 - t0, redirect: Date.now() - t1 };
    if (!prev || cur.item + cur.redirect > prev.item + prev.redirect) loadMs.set(id, cur);
    if (r) return { redirectTo: r.to };
    if (!hit) return null;
    return { ...summarizeItem(hit.entry, id), source: hit.source, version: hit.version, seo: buildItemSeo(hit.entry, id, SITE_URL), entry: hit.entry };
}

const isRedirected = (s: Loaded | Redirected): s is Redirected => 'redirectTo' in s;

async function buildMetadata({ params }: Props): Promise<Metadata> {
    const { id } = await params;
    const s = await load(id);
    if (!s) return { title: getSiteT('zh-Hans')('seo.notFoundItem'), robots: { index: false, follow: false } };
    if (isRedirected(s)) return { title: '頁面已遷移', robots: { index: false, follow: true }, alternates: { canonical: s.redirectTo } };
    const { seo } = s;
    // openGraph／twitter 是整块覆盖 layout 的，不是逐字段合并：siteName、locale、图片要在这里重新带上，
    // 否则条目页的分享卡片没有站名和图，twitter 卡片还停在全站默认文案
    const ogTitle = `${seo.title} - ${SITE_NAME}`;
    // S4（overview#280）：meta／og／twitter 的 description 出简体（服务端转换，数据不动）；
    // JSON-LD 的 description 仍是原文（item-seo.ts 的 buildItemSeo）
    const description = seo.descriptionSimplified;
    return {
        title: seo.title,
        description,
        alternates: { canonical: seo.canonicalPath },
        openGraph: {
            title: ogTitle,
            description,
            url: seo.canonicalPath,
            siteName: SITE_NAME,
            locale: 'zh_CN',
            type: seo.ogType,
            images: [{ url: '/images/og-image.png', width: 1200, height: 630, alt: SITE_NAME }],
        },
        twitter: {
            card: 'summary_large_image',
            title: ogTitle,
            description,
            images: ['/images/og-image.png'],
        },
    };
}

// 服务端直出的 title／meta 一律简体：数据部分（书名、分类、回目、检索词）在这里统一转（overview#337）
export async function generateMetadata(props: Props): Promise<Metadata> {
    return simplifyMetadata(await buildMetadata(props));
}

export default async function ItemPage({ params }: Props) {
    const timing = startRenderTiming();
    const { id } = await params;
    const s = await load(id);
    // 分段计时（同阅读页 kyg-render-timing）：只记录，不改行为。ISR 缓存住的 HTML 带的是生成它的那次渲染的数，用来分清长尾未命中慢在哪一段
    const lm = loadMs.get(id);
    loadMs.delete(id);
    if (lm) timing.marks.push(['item', lm.item], ['redirect', lm.redirect]);
    if (!s) notFound();
    if (isRedirected(s)) return <RedirectNotice to={s.redirectTo} />;
    // 摘要只留那几个字段：s 里还带着 seo（JSON-LD 等），不该进 RSC 载荷。
    // 条目本身作 initialDetail 交给详情组件当首屏种子，客户端不再重取主条目（overview#458 批次 0.1）；
    // 条目太大（>48 KB）就不内嵌、回退客户端取数，原因与阈值见 item-seed.ts
    const { seo: _seo, entry, source, version, ...summary } = s; // eslint-disable-line @typescript-eslint/no-unused-vars
    return (
        <>
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(s.seo.jsonLd) }} />
            <ItemDetailClient
                id={id}
                initialDetail={seedForItem(entry)}
                fallback={<ItemSummaryView s={summary} source={source} version={version} />}
            />
            <script type="application/json" id="kyg-render-timing" dangerouslySetInnerHTML={{ __html: JSON.stringify(serverTimingValue(timing)) }} />
        </>
    );
}
