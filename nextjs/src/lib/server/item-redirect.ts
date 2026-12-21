/**
 * /item/<id> 该不该跳、跳去哪（FX1）。条目页与阅读页（page.ssr.tsx）共用这一套判断。
 *
 * 12-21 起页面不抛 redirect，也不再由中间件现查：Next 的 ISR 页面在缓存未命中那次渲染里抛 redirect／permanentRedirect，
 * 会把 Location 写两遍（vercel/next.js#82117），EdgeOne 拼成「/item/x, /item/x」并缓存，浏览器跟随后 404；
 * 原先让中间件先出 308，但中间件跑在 CDN 缓存之前，现查条目使每个请求（含缓存命中）首字节多约 0.9 秒。
 * 现在页面按这里的结果出 200 的提示页（components/common/RedirectNotice），浏览器自己跳。
 */
import { parseItemId } from '../item-id';
import type { ItemFetchResult, PromotionLookup } from './item-data';
import { mergedTarget } from './item-seo';

export interface ItemRedirect {
    /** 站内路径 */
    to: string;
    /** true＝被并条目、已升格草稿（确定的永久搬家）；false＝升格对照表查不了，回 /book-index 由客户端查 */
    permanent: boolean;
}

/**
 * 给定取数结果，算出跳转；null ＝ 不跳（hit 为 null 时就是 404）。
 * 只有「查不到的草稿 id」才会去查升格对照表（getPromotion）。
 */
export async function resolveItemRedirect(
    id: string,
    hit: ItemFetchResult | null,
    getPromotion: (id: string) => Promise<PromotionLookup>,
): Promise<ItemRedirect | null> {
    if (hit) {
        const target = mergedTarget(hit.entry, id);
        return target ? { to: `/item/${target}`, permanent: true } : null;
    }
    // 草稿 id 多半已升格：查 h1 里对应的一片对照表（31 卡 §A.6 第 5 条）
    if (parseItemId(id)?.status !== 'draft') return null;
    const p = await getPromotion(id);
    if (p.status === 'promoted') return { to: `/item/${p.to}`, permanent: true };
    // 查不了：跳回 /book-index，由客户端查表（这一页会随 ISR 缓存，多走一步客户端查表，结果仍对）；中间件不改写草稿 id，不会绕回来
    if (p.status === 'unknown') return { to: `/book-index?id=${id}`, permanent: false };
    return null;
}
