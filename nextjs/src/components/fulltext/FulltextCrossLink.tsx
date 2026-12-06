'use client';

import Link from 'next/link';
import { useSiteT } from '@/i18n/use-site-t';
import { useFulltextStatus } from './use-fulltext-status';
import { searchHref } from './FulltextSearch';

/** 书目检索结果页底下的入口：「在正文中搜「q」→」。正文搜索没开放时不渲染。 */
export default function FulltextCrossLink({ q, fetchImpl }: { q: string; fetchImpl?: typeof fetch }) {
    const t = useSiteT();
    const live = useFulltextStatus(fetchImpl);
    const v = q.trim();
    if (live !== true || !v) return null;
    return (
        <p style={{ margin: '16px 0 0', fontSize: 14 }}>
            <Link href={searchHref(v)} style={{ color: 'var(--bim-accent, #8b0000)' }} data-fulltext-crosslink>
                {t('fulltext.crossLink', { q: v })} →
            </Link>
        </p>
    );
}
