// 討論歷史（12-11）：/api/my-history 的類型與解析。登錄會員自己提交過的判字、改字、條目討論、反饋合成一條時間線。

import { boardLabel, boardOf } from './discuss-boards';

export type HistoryKind = 'vote' | 'fix' | 'stance' | 'reply' | 'feedback';
export interface HistoryItem {
    t: HistoryKind; ts: number; book: string; vol: string;
    /** 判字：選了什麼（choice／char／item）；改字：舊字、新字、小類；表態：stance、target；回覆：text；反饋：id、type、status、content、reply */
    choice?: string; char?: string; item?: string; cell?: string; kind?: string; sub?: string; old?: string; new?: string; note?: string;
    stance?: string; target?: string; text?: string; id?: string; type?: string; status?: string; content?: string; reply?: string;
}
export interface HistoryPage { total: number; offset: number; items: HistoryItem[] }

export const HISTORY_FILTERS: { id: string; label: string; kinds: HistoryKind[] }[] = [
    { id: 'all', label: '全部', kinds: ['vote', 'fix', 'stance', 'reply', 'feedback'] },
    { id: 'vote', label: '判字', kinds: ['vote'] },
    { id: 'fix', label: '改字與意見', kinds: ['fix'] },
    { id: 'talk', label: '條目討論', kinds: ['stance', 'reply'] },
    { id: 'feedback', label: '反饋', kinds: ['feedback'] },
];

const KINDS: string[] = ['vote', 'fix', 'stance', 'reply', 'feedback'];
const s = (v: unknown, n = 1000) => (typeof v === 'string' ? v.slice(0, n) : '');

export function parseHistory(raw: unknown): HistoryPage | null {
    const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    if (!o || o.success !== true || !Array.isArray(o.items)) return null;
    const items: HistoryItem[] = [];
    for (const x of o.items) {
        const r = x && typeof x === 'object' ? x as Record<string, unknown> : null;
        if (!r || typeof r.t !== 'string' || !KINDS.includes(r.t)) continue;
        items.push({
            t: r.t as HistoryKind, ts: typeof r.ts === 'number' ? r.ts : 0, book: s(r.book, 40), vol: s(r.vol, 16),
            choice: s(r.choice, 20), char: s(r.char, 10), item: s(r.item, 40), cell: s(r.cell, 40), kind: s(r.kind, 20), sub: s(r.sub, 20),
            old: s(r.old, 100), new: s(r.new, 100), note: s(r.note, 300), stance: s(r.stance, 20), target: s(r.target, 200), text: s(r.text, 500),
            id: s(r.id, 60), type: s(r.type, 20), status: s(r.status, 20), content: s(r.content), reply: s(r.reply),
        });
    }
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return { total: n(o.total), offset: n(o.offset), items };
}

const CHOICE: Record<string, string> = { cut: '切分有誤', none: '都不是', unrec: '認不出', damaged: '殘損', figure: '圖形／符號' };
const SUB: Record<string, string> = { wrong: '改字', missing: '缺字', extra: '衍字', order: '次序', punct: '標點', para: '分段', heading: '標題', note: '註文', entity: '專名', other: '其他' };
const FB_STATUS: Record<string, string> = { pending: '待處理', in_progress: '處理中', resolved: '已解決', wontfix: '不採納', duplicate: '重複' };
const targetLabel = (t?: string) => (t?.startsWith('item~') ? '待審條目' : t?.startsWith('span~') ? '一段類意見' : '意見');

/** 一條歷史的兩行文案：head＝做了什麼，body＝細節（可空） */
export function describe(it: HistoryItem): { tag: string; head: string; body: string } {
    switch (it.t) {
        case 'vote': {
            const head = it.choice === 'char' && it.char ? `判字：選了「${it.char}」` : `判字：${CHOICE[it.choice ?? ''] ?? (it.choice || '已投票')}`;
            return { tag: '判字', head, body: it.note ?? '' };
        }
        case 'fix': {
            const label = it.kind === 'char' ? '改字' : (SUB[it.sub ?? ''] ?? '一段類意見');
            const head = it.old || it.new ? `${label}：「${it.old || '（空）'}」→「${it.new || '（刪去）'}」` : label;
            return { tag: '改字', head, body: it.note ?? '' };
        }
        case 'stance':
            return { tag: '討論', head: `${it.stance === 'agree' ? '同意' : it.stance === 'disagree' ? '有不同看法' : '表態'}（${targetLabel(it.target)}）`, body: '' };
        case 'reply':
            return { tag: '討論', head: `回覆（${targetLabel(it.target)}）`, body: it.text ?? '' };
        default:
            return { tag: '反饋', head: `${boardLabel(it.type)} · ${FB_STATUS[it.status ?? ''] ?? it.status ?? ''}`, body: it.content ?? '' };
    }
}

/** 點一條跳到哪：有書的去那本書的討論（冊內），書的反饋去元數據頁籤，沒書的反饋去對應板塊 */
export function hrefOfHistory(it: HistoryItem): string {
    if (it.t === 'feedback') return it.book ? `/discuss?book=${it.book}&tab=meta` : `/discuss?board=${boardOf(it.type)}`;
    if (!it.book) return '/discuss';
    return `/discuss?book=${it.book}${it.vol && /^[A-Za-z0-9._-]{1,16}$/.test(it.vol) ? `&vol=${it.vol}` : ''}`;
}
