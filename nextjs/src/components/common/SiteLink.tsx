import NextLink from 'next/link';
import type { ComponentProps } from 'react';

/**
 * 站内链接：默认不预取。
 *
 * Next 的 <Link> 默认会在链接进入视口时预取目标页（RSC 请求，按当前页面状态树分成很多缓存变体）。
 * 全站走免费 EdgeOne 站点缓存之后，每个变体在每个节点各 miss 一次，回源到 Pages 的请求里一半以上是这类预取
 * （12-22 实测，见方案文档十六节），爬虫加载几千页就放大成几万次回源。读者点链接时再取，同样命中边缘缓存，体感差别很小。
 * 需要预取的个别链接显式写 prefetch（本包装只改默认值）。站内一律用它，不要直接 import 'next/link'（有测试把关）。
 */
export default function SiteLink(props: ComponentProps<typeof NextLink>) {
    return <NextLink prefetch={false} {...props} />;
}
