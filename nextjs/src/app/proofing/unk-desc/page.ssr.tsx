// 补描述卡 /proofing/unk-desc（GM4 PUA 流程）：全栈构建才有（.ssr，静态导出忽略）；不进索引。
import type { Metadata } from 'next';
import UnkDescClient from './UnkDescClient';

export const metadata: Metadata = { title: '补描述：认不出的字', robots: { index: false, follow: false } };

export default function Page() {
    return <UnkDescClient />;
}
