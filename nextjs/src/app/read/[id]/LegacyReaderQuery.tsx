'use client';

// 旧阅读地址 /read/<id>?kind=collated|fulltext[&key=…][&juan=…] 的「页面自己跳」。
//
// 以前由中间件按该条目的 manifest 换算后 308（12-23 起 /read 退出中间件：中间件对每个请求都算一次边缘函数调用，而旧地址只占极少数）。
// 阅读页是 ISR、不读查询串，服务端不知道有没有旧参数；这里在浏览器里读 location.search，
// 有旧参数就用服务端交下来的版本清单（只有 key／kind／source）按同一套规则换算，整页 location.replace 到新路径。
// 不用 router.replace：这时 ReaderClient 已在带着旧查询串的页面里挂好，会自己选章、把地址写回首章，把软跳转盖掉；
// 整页换地址等于原来的 308，新地址由服务端按真实章号渲染。没有旧参数不渲染任何东西、也不发请求。
import { useEffect, useState } from 'react';
import { legacyReaderTarget, parseLegacyReaderParams, type ManifestLike } from '@/lib/legacy-reader';

const replaceLocation = (to: string) => window.location.replace(to);

export default function LegacyReaderQuery({ id, versions, navigate = replaceLocation }: { id: string; versions: NonNullable<ManifestLike['versions']>; navigate?: (to: string) => void }) {
    // 查询串要在渲染时就读下来：ReaderClient 挂载后（layout effect）会把地址写成首章并丢掉查询串，等到本组件的 effect 就读不到了
    const [search] = useState(() => (typeof window === 'undefined' ? '' : window.location.search));
    useEffect(() => {
        const ref = parseLegacyReaderParams(id, new URLSearchParams(search));
        if (!ref) return;
        navigate(legacyReaderTarget(ref, { versions }) ?? `/item/${id}`);
    }, [id, search, versions, navigate]);
    return null;
}
