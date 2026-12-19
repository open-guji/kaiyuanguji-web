// 旧校对页 /proofing/<书>/<册> 已并入讨论区（12-19）：这里只做服务端 308 跳转，旧链接、书签与别处引用都不坏。
// 带 ?u=<字格永久编号> 的（读者意见页点来的）原样带过去，讨论区的校对面板载入后会滚到那一格。
// 全栈构建才有这个路由（.ssr 文件，静态导出忽略）；合审册 `_all` 去掉册号（讨论区缺省就是全部册）。
import { permanentRedirect } from 'next/navigation';
import { discussHref } from '@/lib/discuss-href';

type Props = { params: Promise<{ book: string; vol: string }>; searchParams: Promise<{ u?: string | string[] }> };

function decode(s: string): string {
    try { return decodeURIComponent(s); } catch { return s; }
}

export default async function ProofingRedirect({ params, searchParams }: Props) {
    const { book, vol } = await params;
    const { u } = await searchParams;
    permanentRedirect(discussHref(decode(book), decode(vol), { u: Array.isArray(u) ? u[0] : u }));
}
