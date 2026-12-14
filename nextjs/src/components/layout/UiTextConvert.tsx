'use client';

import { useEffect } from 'react';
import { useSiteLocale } from '@/lib/site-locale';
import { applyUiLocale } from '@/lib/ui-hant';

/** 挂在 <main> 里不渲染任何东西：选了繁体时，把所在 main 里手写的简体界面文字转成繁体（见 lib/ui-hant） */
export default function UiTextConvert({ rootId }: { rootId: string }) {
    const [locale] = useSiteLocale();
    useEffect(() => {
        const root = document.getElementById(rootId);
        return root ? applyUiLocale(root, locale) : undefined;
    }, [locale, rootId]);
    return null;
}
