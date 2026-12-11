// 讨论历史（12-11）：/api/my-history 的类型与解析。登录会员自己提交过的判字、改字、条目讨论、反馈合成一条时间线。

export type HistoryKind = 'vote' | 'fix' | 'stance' | 'reply' | 'feedback';
export interface HistoryItem {
    t: HistoryKind; ts: number; book: string; vol: string;
    /** 判字：选了什么（choice／char／item）；改字：旧字、新字、小类；表态：stance、target；回复：text；反馈：id、type、status、content、reply */
    choice?: string; char?: string; item?: string; cell?: string; kind?: string; sub?: string; old?: string; new?: string; note?: string;
    stance?: string; target?: string; text?: string; id?: string; type?: string; status?: string; content?: string; reply?: string;
}
export interface HistoryPage { total: number; offset: number; items: HistoryItem[] }

export const HISTORY_FILTERS: { id: string; label: string; kinds: HistoryKind[] }[] = [
    { id: 'all', label: '全部', kinds: ['vote', 'fix', 'stance', 'reply', 'feedback'] },
    { id: 'vote', label: '判字', kinds: ['vote'] },
    { id: 'fix', label: '改字与意见', kinds: ['fix'] },
    { id: 'talk', label: '条目讨论', kinds: ['stance', 'reply'] },
    { id: 'feedback', label: '反馈', kinds: ['feedback'] },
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

const CHOICE: Record<string, string> = { cut: '切分有误', none: '都不是', unrec: '认不出', damaged: '残损', figure: '图形／符号' };
const SUB: Record<string, string> = { wrong: '改字', missing: '缺字', extra: '衍字', order: '次序', punct: '标点', para: '分段', heading: '标题', note: '注文', entity: '专名', other: '其他' };
const FB_TYPE: Record<string, string> = { bug: '内容有误', resource: '资源线索', suggestion: '功能建议', other: '其他' };
const FB_STATUS: Record<string, string> = { pending: '待处理', in_progress: '处理中', resolved: '已解决', wontfix: '不采纳', duplicate: '重复' };
const targetLabel = (t?: string) => (t?.startsWith('item~') ? '待审条目' : t?.startsWith('span~') ? '一段类意见' : '意见');

/** 一条历史的两行文案：head＝做了什么，body＝细节（可空） */
export function describe(it: HistoryItem): { tag: string; head: string; body: string } {
    switch (it.t) {
        case 'vote': {
            const head = it.choice === 'char' && it.char ? `判字：选了「${it.char}」` : `判字：${CHOICE[it.choice ?? ''] ?? (it.choice || '已投票')}`;
            return { tag: '判字', head, body: it.note ?? '' };
        }
        case 'fix': {
            const label = it.kind === 'char' ? '改字' : (SUB[it.sub ?? ''] ?? '一段类意见');
            const head = it.old || it.new ? `${label}：「${it.old || '（空）'}」→「${it.new || '（删去）'}」` : label;
            return { tag: '改字', head, body: it.note ?? '' };
        }
        case 'stance':
            return { tag: '讨论', head: `${it.stance === 'agree' ? '同意' : it.stance === 'disagree' ? '有不同看法' : '表态'}（${targetLabel(it.target)}）`, body: '' };
        case 'reply':
            return { tag: '讨论', head: `回复（${targetLabel(it.target)}）`, body: it.text ?? '' };
        default:
            return { tag: '反馈', head: `${FB_TYPE[it.type ?? ''] ?? it.type ?? '反馈'} · ${FB_STATUS[it.status ?? ''] ?? it.status ?? ''}`, body: it.content ?? '' };
    }
}

/** 点一条跳到哪：有书的去那本书的讨论（册内），书的反馈去元数据页签，没书的反馈去对应板块 */
export function hrefOfHistory(it: HistoryItem): string {
    if (it.t === 'feedback') return it.book ? `/discuss?book=${it.book}&tab=meta` : `/discuss?board=${it.type && FB_TYPE[it.type] ? it.type : 'all'}`;
    if (!it.book) return '/discuss';
    return `/discuss?book=${it.book}${it.vol && /^[A-Za-z0-9._-]{1,16}$/.test(it.vol) ? `&vol=${it.vol}` : ''}`;
}
