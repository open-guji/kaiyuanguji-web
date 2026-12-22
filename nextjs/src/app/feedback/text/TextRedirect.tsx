'use client';

import { useEffect } from 'react';
import Link from '@/components/common/SiteLink';
import { useRouter, useSearchParams } from 'next/navigation';
import { discussHref } from '@/lib/discuss-href';

/** 旧整册意见页：带着 book、vol 跳到讨论区该书该册（缺 book 就去讨论区首页） */
export default function TextRedirect() {
    const router = useRouter();
    const params = useSearchParams();
    const book = params?.get('book') ?? '';
    const to = /^[0-9a-z]{4,24}$/.test(book) ? discussHref(book, params?.get('vol') ?? undefined) : '/discuss';
    useEffect(() => { router.replace(to); }, [router, to]);
    return <p style={{ padding: 24 }}>讀者意見已併入討論區，正在跳轉……<Link href={to} className="underline">沒有跳轉請點這裏</Link></p>;
}
