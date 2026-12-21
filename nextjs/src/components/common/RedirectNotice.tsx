'use client';

// 被并条目／已升格草稿的「页面自己跳」：返回 200 的提示页，浏览器自动过去，不再由中间件现查数据出 308。
//
// 为什么不是 308：条目页与阅读页是 ISR，页面里抛 redirect 会在缓存未命中那次把 Location 写两遍（vercel/next.js#82117），
// 中间件出的 308 虽然只有一个 Location，却要在每次请求（连 CDN 命中的）前现查条目，首字节多 0.9 秒（12-21 实测 Server-Timing）。
// 提示页的 200 响应可以被 CDN 正常缓存；搜索引擎靠页面 <head> 里的 canonical（指向目标）与 noindex 归并，爬虫与脚本看到的是 200 的提示页。
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function RedirectNotice({ to }: { to: string }) {
    const router = useRouter();
    // 站内（RSC）导航不处理 meta refresh，靠这里跳；整页导航由 meta refresh 先跳，两者都跳到同一处
    useEffect(() => { router.replace(to); }, [router, to]);
    return (
        <main style={{ maxWidth: 640, margin: '0 auto', padding: '48px 16px' }}>
            <meta httpEquiv="refresh" content={`0;url=${to}`} />
            <p>此地址已遷移，正在前往新地址……</p>
            <p><a href={to}>沒有自動跳轉請點這裡</a></p>
        </main>
    );
}
