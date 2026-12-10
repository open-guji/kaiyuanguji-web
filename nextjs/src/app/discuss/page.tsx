import { Suspense } from 'react';
import type { Metadata } from 'next';
import LayoutWrapper from '@/components/layout/LayoutWrapper';
import DiscussContent from './DiscussContent';

// 讨论区（12-10）：机器待审、AI 自检、读者提出的字合在一处，当场处理。/discuss?book=<书>[&vol=&src=&cat=&q=&state=]
export const metadata: Metadata = {
    title: '討論區',
    description: '按書查看待審的字：機器、AI 自檢與讀者提出的，可直接投票。',
    robots: { index: false },
};

export default function DiscussPage() {
    return (
        <LayoutWrapper hideFooter>
            <Suspense fallback={null}>
                <DiscussContent />
            </Suspense>
        </LayoutWrapper>
    );
}
