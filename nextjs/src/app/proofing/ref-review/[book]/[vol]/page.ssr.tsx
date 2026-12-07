// 参校本二遍复核卡 /proofing/ref-review/<书>/<册>（人审终局①，docs/参校复核卡方案.md）：
// 数据 COS proof/<书>/ref_review/<册>.json（GM2 口径），纯客户端取；票 POST /api/cellreview kind=ref_review。
// 全栈构建才有（.ssr，静态导出忽略）；不进索引。
import type { Metadata } from 'next';
import RefReviewClient from './RefReviewClient';

export const dynamicParams = true;
export const revalidate = 300;

export function generateStaticParams() {
    return [];
}

type Props = { params: Promise<{ book: string; vol: string }> };

export const metadata: Metadata = { title: '参校本复核 · 开源古籍', robots: { index: false, follow: false } };

const dec = (s: string): string | null => { try { return decodeURIComponent(s); } catch { return null; } };

export default async function Page({ params }: Props) {
    const p = await params;
    return <RefReviewClient book={dec(p.book) ?? ''} vol={dec(p.vol) ?? ''} />;
}
