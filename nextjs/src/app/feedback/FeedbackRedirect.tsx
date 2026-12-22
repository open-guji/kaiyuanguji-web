'use client';

import { useEffect } from 'react';
import Link from '@/components/common/SiteLink';
import { useRouter } from 'next/navigation';

export default function FeedbackRedirect() {
    const router = useRouter();
    useEffect(() => { router.replace('/discuss'); }, [router]);
    return <p style={{ padding: 24 }}>反馈已并入讨论区，正在跳转……<Link href="/discuss" className="underline">没有跳转请点这里</Link></p>;
}
