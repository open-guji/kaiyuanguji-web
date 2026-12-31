// 貢獻分提示（12-31）：提交成功的回包帶 award.points 時，發一個頁面內事件，由 AwardToast 彈「+N」。
// 只有事件分發，不發任何網絡請求，任何頁面都可以引用。

export const AWARD_EVENT = 'kyg:award';

/** 從提交接口的回包裏取貢獻分；沒有或不合理返回 0 */
export function awardPoints(body: unknown): number {
    const a = body && typeof body === 'object' ? (body as { award?: unknown }).award : null;
    const p = typeof a === 'number' ? a : a && typeof a === 'object' ? (a as { points?: unknown }).points : 0;
    return typeof p === 'number' && Number.isInteger(p) && p > 0 && p < 1000 ? p : 0;
}

export function announceAward(points: number): void {
    if (typeof window === 'undefined' || !(points > 0)) return;
    window.dispatchEvent(new CustomEvent(AWARD_EVENT, { detail: { points } }));
}

/** 批量提交：把各票的 award 加起來再提示一次 */
export function awardOfBatch(results: unknown): number {
    return Array.isArray(results) ? results.reduce((s: number, r) => s + awardPoints(r), 0) : 0;
}
