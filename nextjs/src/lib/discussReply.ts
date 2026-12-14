/** 討論回覆（Worker discuss_reply 表，經 /api/discuss-reply）：加、改、刪與本人憑據。憑據（editKey）只存在本機瀏覽器，服務端只存它的哈希。 */
export const DISCUSS_REPLY_API = '/api/discuss-reply';

export type ReplyRow = { id: string; name: string; member: string; text: string; ts: number; edited_ts: number | null; staff?: boolean };
export type RefKind = 'item' | 'span' | 'feedback' | 'entity' | 'page' | 'meta';

const KEYS = 'kyg-dr-keys';
type KeyMap = Record<string, string>;
const readKeys = (): KeyMap => { try { return JSON.parse(localStorage.getItem(KEYS) ?? '{}') as KeyMap; } catch { return {}; } };
const writeKeys = (m: KeyMap) => { try { localStorage.setItem(KEYS, JSON.stringify(m)); } catch { /* 存不了就算了：只是以後不能改刪 */ } };
export const keyOf = (id: string): string => readKeys()[id] ?? '';
export const forget = (id: string) => { const m = readKeys(); delete m[id]; writeKeys(m); };
export const newEditKey = (): string => {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
};

/** 討論目標（`item~pi_…`、`span~…`）→ 回覆掛的對象 */
export function refOf(target: string): { kind: RefKind; id: string } {
    if (target.startsWith('item~')) return { kind: 'item', id: target.slice(5) };
    if (target.startsWith('entity~')) return { kind: 'entity', id: target };
    return { kind: 'span', id: target };
}

async function call(body: unknown): Promise<{ ok: boolean; status: number; error?: string; reply?: ReplyRow }> {
    try {
        const res = await fetch(DISCUSS_REPLY_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        let out: { success?: boolean; error?: string; reply?: ReplyRow } | null = null;
        try { out = await res.json(); } catch { /* 非 JSON */ }
        return { ok: res.ok && out?.success !== false, status: res.status, error: out?.error, reply: out?.reply };
    } catch {
        return { ok: false, status: 0 };
    }
}
const msg = (r: { status: number; error?: string }) => (r.status === 429 ? '提交太頻繁，請稍後再試' : r.status === 0 ? '網絡出錯，請稍後再試' : r.error || `提交失敗（${r.status}）`);

export async function listReplies(kind: RefKind, id: string): Promise<ReplyRow[] | null> {
    try {
        const res = await fetch(`${DISCUSS_REPLY_API}?ref_kind=${kind}&ref_id=${encodeURIComponent(id)}`);
        if (!res.ok) return null;
        const j = (await res.json()) as { replies?: ReplyRow[] };
        return Array.isArray(j.replies) ? j.replies : null;
    } catch { return null; }
}
export async function replyCounts(kind: RefKind, book: string): Promise<Record<string, { n: number; replies: ReplyRow[] }> | null> {
    try {
        const res = await fetch(`${DISCUSS_REPLY_API}?ref_kind=${kind}&book=${encodeURIComponent(book)}`);
        if (!res.ok) return null;
        const j = (await res.json()) as { items?: Record<string, { n: number; replies: ReplyRow[] }> };
        return j.items && typeof j.items === 'object' ? j.items : {};
    } catch { return null; }
}

/** 加一條回覆；成功返回 { reply }，失敗返回 { error } */
export async function addReply(d: { kind: RefKind; id: string; book: string; volume: string; name: string; text: string }): Promise<{ reply?: ReplyRow; error?: string }> {
    const editKey = newEditKey();
    const r = await call({ op: 'add', ref_kind: d.kind, ref_id: d.id, book_id: d.book, volume: d.volume, name: d.name, text: d.text, editKey });
    if (!r.ok || !r.reply) return { error: msg(r) };
    writeKeys({ ...readKeys(), [r.reply.id]: editKey });
    return { reply: r.reply };
}
export async function editReply(id: string, text: string): Promise<string | null> {
    const r = await call({ op: 'edit', id, text, editKey: keyOf(id) || undefined });
    return r.ok ? null : msg(r);
}
export async function deleteReply(id: string): Promise<string | null> {
    const r = await call({ op: 'delete', id, editKey: keyOf(id) || undefined });
    if (r.ok) forget(id);
    return r.ok ? null : msg(r);
}
