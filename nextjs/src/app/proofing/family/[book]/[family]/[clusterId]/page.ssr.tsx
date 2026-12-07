// 形近字簇批量判 /proofing/family/<书>/<族>/<cluster_id>（GM2 family-votes 定稿，12-06）：
// 簇页数据 COS proof/<书>/family/<族>/<cluster_id>/clusters.json，纯客户端取；票 POST /api/cellreview kind=cluster_vote。
// 全栈构建才有（.ssr，静态导出忽略）；不进索引。
import type { Metadata } from 'next';
import FamilyClusterClient from './FamilyClusterClient';

export const dynamicParams = true;
export const revalidate = 300;

export function generateStaticParams() {
    return [];
}

type Props = { params: Promise<{ book: string; family: string; clusterId: string }> };

export const metadata: Metadata = { title: '形近字批量判 · 开源古籍', robots: { index: false, follow: false } };

const dec = (s: string): string | null => { try { return decodeURIComponent(s); } catch { return null; } };

export default async function Page({ params }: Props) {
    const p = await params;
    return <FamilyClusterClient book={dec(p.book) ?? ''} family={dec(p.family) ?? ''} clusterId={dec(p.clusterId) ?? ''} />;
}
