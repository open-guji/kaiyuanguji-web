/** 一段類意見的票（/api/span-vote）：提交與讀各處票數。票存 Worker text_decision（未確定的讀者意見），只做到投票，不落書。 */
import { getAid } from '@/lib/aid';

export const SPAN_VOTE_API = '/api/span-vote';
export type SpanChoice = 'adopt' | 'keep' | 'other';
export interface SpanTally { adopt: number; keep: number; other: number; texts: { text: string; n: number }[] }
export const EMPTY_TALLY: SpanTally = { adopt: 0, keep: 0, other: 0, texts: [] };

/** 可投票的意見組：要有字格永久編號 u（老意見沒有），子類在接口認的清單裏（「其他」不收） */
const VOTABLE_SUBS = ['punct', 'para', 'heading', 'missing', 'extra', 'order', 'wrong', 'note', 'entity'];
export function spanVoteKey(g: { kind: string; sub?: string; u?: number; ue?: number }): string | null {
    const sub = g.kind === 'entity' ? 'entity' : g.sub;
    if (g.kind === 'char' || !sub || !VOTABLE_SUBS.includes(sub) || g.u === undefined) return null;
    return `${g.u}~${g.ue ?? g.u}~${sub}`;
}

/** 這一冊各處的票數；讀不到回 null */
export async function loadSpanVotes(book: string, vol: string): Promise<Record<string, SpanTally> | null> {
    try {
        const res = await fetch(`${SPAN_VOTE_API}?book=${encodeURIComponent(book)}&vol=${encodeURIComponent(vol)}`);
        if (!res.ok) return null;
        const j = await res.json() as { spans?: Record<string, SpanTally> };
        return j.spans ?? {};
    } catch {
        return null;
    }
}

/** 投一票；成功回 null，失敗回給人看的話 */
export async function submitSpanVote(p: { book: string; vol: string; key: string; choice: SpanChoice; text?: string }): Promise<string | null> {
    const [u, u2, sub] = p.key.split('~');
    try {
        const res = await fetch(SPAN_VOTE_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ book: p.book, vol: p.vol, sub, u: Number(u), u2: Number(u2), choice: p.choice, ...(p.text ? { text: p.text } : {}), aid: getAid() }),
        });
        if (res.ok) return null;
        if (res.status === 429) return '提交太頻繁，請稍後再試';
        let e = '';
        try { e = (await res.json() as { error?: string }).error ?? ''; } catch { /* 非 JSON */ }
        return e || `提交失敗（${res.status}）`;
    } catch {
        return '網絡出錯，請稍後再試';
    }
}
