'use client';

// 貢獻分提示：提交成功後右下角彈「+N 分」，3 秒消失。只監聽頁面內事件（lib/contrib-award），不發任何網絡請求。
import { useEffect, useState } from 'react';
import { AWARD_EVENT } from '@/lib/contrib-award';

export default function AwardToast() {
    const [pts, setPts] = useState(0);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const on = (e: Event) => {
            const p = (e as CustomEvent<{ points?: number }>).detail?.points;
            if (typeof p !== 'number' || !(p > 0)) return;
            setPts(p);
            clearTimeout(timer);
            timer = setTimeout(() => setPts(0), 3000);
        };
        window.addEventListener(AWARD_EVENT, on);
        return () => { window.removeEventListener(AWARD_EVENT, on); clearTimeout(timer); };
    }, []);
    if (!pts) return null;
    return (
        <div role="status" aria-live="polite" data-testid="award-toast" className="fixed bottom-4 right-4 z-50 rounded-full px-4 py-2 text-[14px] shadow-lg"
            style={{ background: 'var(--color-ink)', color: 'var(--color-paper)' }}>
            +{pts} 分
        </div>
    );
}
