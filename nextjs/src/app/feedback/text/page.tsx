import { Suspense } from 'react';
import type { Metadata } from 'next';
import TextRedirect from './TextRedirect';

// 整册读者意见 /feedback/text?book=&vol= 已并入讨论区（12-19）：这里只做跳转，旧链接不坏。
// 静态页（静态导出构建也要能出），所以用客户端跳转，不用服务端 redirect。
export const metadata: Metadata = {
    title: '讀者意見',
    alternates: { canonical: '/discuss' },
    robots: { index: false },
};

export default function TextFixesPage() {
    return (
        <Suspense fallback={null}>
            <TextRedirect />
        </Suspense>
    );
}
