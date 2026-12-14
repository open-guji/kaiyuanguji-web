'use client';

import { useEffect } from 'react';
import { useSiteLocale } from '@/lib/site-locale';
import { applyUiLocale } from '@/lib/ui-locale';

/** 挂在 <main> 里不渲染任何东西：选了简体时，把所在 main 里写成繁体的固定界面文字转成简体（见 lib/ui-locale） */
export default function UiTextConvert({ rootId }: { rootId: string }) {
    const [locale] = useSiteLocale();
    useEffect(() => {
        const root = document.getElementById(rootId);
        return root ? applyUiLocale(root, locale) : undefined;
    }, [locale, rootId]);
    return null;
}
