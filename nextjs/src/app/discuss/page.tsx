import { Suspense } from 'react';
import type { Metadata } from 'next';
import LayoutWrapper from '@/components/layout/LayoutWrapper';
import BimLocaleProvider from '@/components/common/BimLocaleProvider';
import DiscussContent from './DiscussContent';

// 討論區（12-10）：機器待審、AI 自檢、讀者提出的字合在一處，當場處理。/discuss?book=<書>[&vol=&src=&cat=&q=&state=]
export const metadata: Metadata = {
    title: '討論區',
    description: '按書查看待審的字：機器、AI 自檢與讀者提出的，可直接投票。',
    robots: { index: false },
};

export default function DiscussPage() {
    return (
        <LayoutWrapper hideFooter convertText>
            <Suspense fallback={null}>
                <BimLocaleProvider>
                    <DiscussContent />
                </BimLocaleProvider>
            </Suspense>
        </LayoutWrapper>
    );
}
