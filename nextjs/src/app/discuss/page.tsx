import { Suspense } from 'react';
import type { Metadata } from 'next';
import LayoutWrapper from '@/components/layout/LayoutWrapper';
import BimLocaleProvider from '@/components/common/BimLocaleProvider';
import DiscussContent from './DiscussContent';
import { simplifyMetadata } from '@/lib/server/simplify';

// 討論區（12-10）：機器待審、AI 自檢、讀者提出的字合在一處，當場處理。/discuss?book=<書>[&vol=&src=&cat=&q=&state=]
// 服务端直出的 title／meta 一律简体（拿不到繁简偏好），源文本按站规写繁体
export const metadata: Metadata = simplifyMetadata({
    title: '討論區',
    description: '按書查看待審的字：機器、AI 自檢與讀者提出的，可直接投票。',
    robots: { index: false },
});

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
