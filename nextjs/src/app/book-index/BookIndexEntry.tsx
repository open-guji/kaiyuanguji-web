'use client';

// /book-index 的入口：旧地址（无 id 的元数据首页、站外进来的 ?id= 详情、旧页签 tab=collated|fulltext）在浏览器里换算后整页跳走，
// 其余照常渲染 BookIndexClient。换算规则见 lib/book-index-redirect.ts；原来由中间件 308，12-23 起中间件整个退出。
import { useEffect } from 'react';
import BookIndexClient from './BookIndexClient';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { legacyReaderTarget, type ManifestLike } from '@/lib/legacy-reader';
import { bookIndexRedirectTarget, isExternalLoad, legacyTabRef } from '@/lib/book-index-redirect';

export default function BookIndexEntry() {
    const { source } = useSource();
    useEffect(() => {
        const search = window.location.search;
        const ref = legacyTabRef(search);
        if (ref) {
            // 旧页签：读该条目的 manifest 一步换算到阅读页；条目没有文本（manifest 为空）到条目页。取数出错不下结论，留在详情视图
            let cancelled = false;
            (async () => {
                let manifest: ManifestLike | null;
                try {
                    const t = getTransport(source) as { getTextManifest?: (id: string) => Promise<ManifestLike | null> };
                    manifest = (await t.getTextManifest?.(ref.id)) ?? null;
                } catch {
                    return;
                }
                if (!cancelled) window.location.replace(legacyReaderTarget(ref, manifest) ?? `/item/${ref.id}`);
            })();
            return () => { cancelled = true; };
        }
        const to = bookIndexRedirectTarget({ search, externalLoad: isExternalLoad() });
        // 目标就是当前地址时不跳（防循环刷新）
        if (to && to !== window.location.pathname + search) window.location.replace(to);
    }, [source]);
    return <BookIndexClient />;
}
