import { Suspense } from 'react';
import type { Metadata } from 'next';
import LayoutWrapper from '@/components/layout/LayoutWrapper';
import FulltextSearch from '@/components/fulltext/FulltextSearch';

// 正文搜索（全文）。页面是客户端页面（静态导出下按地址参数在浏览器里搜），这里只给 title 与 canonical。
export const metadata: Metadata = {
    title: '正文搜索',
    alternates: { canonical: '/search' },
};

export default function SearchPage() {
    return (
        <LayoutWrapper>
            <Suspense fallback={null}>
                <FulltextSearch />
            </Suspense>
        </LayoutWrapper>
    );
}
