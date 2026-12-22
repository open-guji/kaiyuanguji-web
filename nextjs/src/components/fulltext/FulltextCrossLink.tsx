'use client';

import Link from '@/components/common/SiteLink';
import { useConvert } from 'book-index-ui';
import { useSiteT } from '@/i18n/use-site-t';
import { useFulltextStatus } from './use-fulltext-status';
import { searchHref } from './FulltextSearch';

/** 书目检索结果页底下的入口：「在正文中搜「q」→」。正文搜索没开放时不渲染。 */
export default function FulltextCrossLink({ q, fetchImpl }: { q: string; fetchImpl?: typeof fetch }) {
    const t = useSiteT();
    // 显示的检索词跟随繁简设置（简体模式不残留繁体）；链接里仍用原样的词
    const { convert } = useConvert();
    const live = useFulltextStatus(fetchImpl);
    const v = q.trim();
    if (live !== true || !v) return null;
    return (
        <p style={{ margin: '16px 0 0', fontSize: 14 }}>
            <Link href={searchHref(v)} style={{ color: 'var(--bim-accent, #8b0000)' }} data-fulltext-crosslink>
                {t('fulltext.crossLink', { q: convert(v) })} →
            </Link>
        </p>
    );
}
