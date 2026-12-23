/**
 * 旧地址 /book-index 的「页面自己跳」换算（纯函数，不依赖 React／Next）。
 *
 * 以前由中间件 308（每个请求一次边缘函数调用）；12-23 起中间件整个退出（Sheldon：大批量浏览不经过边缘函数），
 * 改由页面在浏览器里读 location.search 换算后整页 replace，规则与原中间件一致：
 *   · 没有 id：旧的元数据首页／检索页 → /index，查询串原样带过去（站内外一样）；
 *   · 有 id：旧详情地址。只在「站外进来的整页加载」时跳到 /item/<id>——站内点击与预取是详情组件自己的导航
 *     （UI 冻结，它仍往 /book-index?id= 推），跳了只会多一跳、改掉地址栏；
 *     草稿 id 可能已升格（要客户端查升格表）、有 q 等白名单外参数的是列表页用法，一律不跳。
 *   · tab=fulltext／collated 的旧页签地址（站内站外都跳，原中间件的 N5b）：由 BookIndexEntry 在浏览器里读该条目的
 *     manifest，按 lib/legacy-reader.ts 的规则一步换算到 /read/<id>/…（条目没有文本就到 /item/<id>，不跳只会 404 的阅读页）。
 *     这里只认出 ref（legacyTabRef），不取数。
 */
import { ITEM_QUERY_WHITELIST } from './item-query';
import { parseItemId } from './item-id';
import { parseLegacyTab, type LegacyReaderRef } from './legacy-reader';

export const META_HOME_PATH = '/index';

export interface BookIndexRedirectInput {
    /** location.search（带或不带 ?） */
    search: string;
    /** 是否站外来的整页加载（不是站内客户端导航、Referer 也不是本站） */
    externalLoad: boolean;
}

/** 旧页签地址（?id=<id>&tab=fulltext|collated[&juan=…]）认出的旧阅读引用；不是返回 null */
export function legacyTabRef(search: string): LegacyReaderRef | null {
    return parseLegacyTab('/book-index', new URLSearchParams(search));
}

/** 该 URL 该跳去哪（不含旧页签：那个要读 manifest，见 legacyTabRef）（相对地址，含查询串）；不用跳返回 null */
export function bookIndexRedirectTarget({ search, externalLoad }: BookIndexRedirectInput): string | null {
    const params = new URLSearchParams(search);
    if (!params.has('id')) return `${META_HOME_PATH}${params.toString() ? `?${params.toString()}` : ''}`;
    if (!externalLoad) return null;
    const id = params.get('id') ?? '';
    if (parseItemId(id)?.status !== 'official') return null;
    const rest = new URLSearchParams();
    let foreign = false;
    params.forEach((v, k) => {
        if (k === 'id') return;
        if (ITEM_QUERY_WHITELIST.includes(k)) rest.append(k, v);
        else foreign = true;
    });
    if (foreign) return null;
    const qs = rest.toString();
    return `/item/${id}${qs ? `?${qs}` : ''}`;
}

/**
 * 当前加载是不是「站外来的整页加载」：文档请求的地址就是当前地址（pushState 之后两者不同＝站内客户端导航），
 * 且 Referer 不是本站。浏览器没有导航计时信息时按「不是」处理（宁可不跳）。
 */
export function isExternalLoad(): boolean {
    if (typeof window === 'undefined') return false;
    const nav = typeof performance !== 'undefined' && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : undefined;
    if (!nav) return false;
    try {
        const u = new URL(nav.name);
        if (u.pathname + u.search !== window.location.pathname + window.location.search) return false;
        if (!document.referrer) return true;
        return new URL(document.referrer).host !== window.location.host;
    } catch {
        return false;
    }
}
