'use client';

// 旧阅读地址 /read/<id>?kind=collated|fulltext[&key=…][&juan=…] 的「页面自己跳」。
//
// 以前由中间件按该条目的 manifest 换算后 308（12-23 起 /read 退出中间件：中间件对每个请求都算一次边缘函数调用，而旧地址只占极少数）。
// 阅读页是 ISR、不读查询串，服务端不知道有没有旧参数；这里在浏览器里读 location.search，
// 有旧参数就用服务端交下来的版本清单（只有 key／kind／source）按同一套规则换算，router.replace 到新路径。
// 没有旧参数不渲染任何东西、也不发请求。
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { legacyReaderTarget, parseLegacyReaderParams, type ManifestLike } from '@/lib/legacy-reader';

export default function LegacyReaderQuery({ id, versions }: { id: string; versions: NonNullable<ManifestLike['versions']> }) {
    const router = useRouter();
    useEffect(() => {
        const ref = parseLegacyReaderParams(id, new URLSearchParams(window.location.search));
        if (!ref) return;
        router.replace(legacyReaderTarget(ref, { versions }) ?? `/item/${id}`);
    }, [id, versions, router]);
    return null;
}
