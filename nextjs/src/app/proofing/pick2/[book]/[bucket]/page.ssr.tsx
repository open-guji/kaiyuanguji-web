// 二选一审核卡 /proofing/pick2/<书>/<桶>（GUJI-786，docs/二选一卡方案.md）：
// 数据 COS proof/<书>/pick2/<桶>.json，纯客户端取；票 POST /api/cellreview kind=pick2。全栈构建才有（.ssr），不进索引。
import type { Metadata } from 'next';
import Pick2Client from './Pick2Client';

export const dynamicParams = true;
export const revalidate = 300;

export function generateStaticParams() {
    return [];
}

type Props = { params: Promise<{ book: string; bucket: string }> };

export const metadata: Metadata = { title: '二选一审核 · 开源古籍', robots: { index: false, follow: false } };

const dec = (s: string): string | null => { try { return decodeURIComponent(s); } catch { return null; } };

export default async function Page({ params }: Props) {
    const p = await params;
    return <Pick2Client book={dec(p.book) ?? ''} bucket={dec(p.bucket) ?? ''} />;
}
