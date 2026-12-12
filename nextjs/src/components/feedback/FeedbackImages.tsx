import { FEEDBACK_API } from '@/lib/feedback';

/** 公开反馈的截图（imageCount 张，取图 /api/feedback?image=<id>.<n>）；点开看原图 */
export default function FeedbackImages({ id, count }: { id: string; count?: number }) {
    const n = Math.min(count ?? 0, 3);
    if (!n) return null;
    return (
        <div className="og-fb-images-public">
            {Array.from({ length: n }, (_, i) => {
                const src = `${FEEDBACK_API}?image=${encodeURIComponent(id)}.${i}`;
                return (
                    <a key={i} href={src} target="_blank" rel="noopener noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={src} alt={`截图 ${i + 1}`} loading="lazy" />
                    </a>
                );
            })}
        </div>
    );
}
