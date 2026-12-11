import type { Metadata } from 'next';
import LayoutWrapper from '@/components/layout/LayoutWrapper';
import ZiDictionary from '@/components/zi/ZiDictionary';

export const metadata: Metadata = {
    title: '汉字字典',
    description: '查一个汉字的异体、繁简、通假、形近字，每条关系标明出自哪部字典；另有各地 IRG 源编号、构形 IDS、五笔与仓颉码。数据来自开源古籍的汉字关系库。',
    alternates: { canonical: '/zi' },
};

export default function ZiPage() {
    return (
        <LayoutWrapper>
            <ZiDictionary />
        </LayoutWrapper>
    );
}
