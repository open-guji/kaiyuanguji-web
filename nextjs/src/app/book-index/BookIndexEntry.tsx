'use client';

// /book-index 的入口：旧地址（无 id 的元数据首页、站外进来的 ?id= 详情）在浏览器里换算后整页跳走，
// 其余照常渲染 BookIndexClient。换算规则见 lib/book-index-redirect.ts；原来由中间件 308，12-23 起中间件整个退出。
import { useEffect } from 'react';
import BookIndexClient from './BookIndexClient';
import { bookIndexRedirectTarget, isExternalLoad } from '@/lib/book-index-redirect';

export default function BookIndexEntry() {
    useEffect(() => {
        const to = bookIndexRedirectTarget({ search: window.location.search, externalLoad: isExternalLoad() });
        if (to) window.location.replace(to);
    }, []);
    return <BookIndexClient />;
}
