/** 目錄修改（元數據糾錯）的前端庫：字段表、記錄類型解碼、/api/meta 的調用與本機憑據。設計：項目文件 web/目錄修改的討論與裁決-設計-v2.md。 */
import { announceAward, awardPoints } from './contrib-award';
export const META_API = '/api/meta';

export type MetaRecordType = 'work' | 'book' | 'collection' | 'entity' | 'other';
export type MetaAction = 'set' | 'add' | 'remove' | 'report';

export interface MetaField {
    key: string;
    label: string;
    types: readonly MetaRecordType[];
    /** 能不能 add／remove（列表型字段） */
    list?: boolean;
    /** 輸入提示 */
    hint: string;
    /** 取值固定的字段 */
    options?: readonly string[];
}

/** 與 Worker service/metadecision.ts 的 FIELDS 同一份（首期：簡單字段修改） */
export const META_FIELDS: readonly MetaField[] = [
    { key: 'title', label: '書名', types: ['work', 'book', 'collection'], hint: '正確的書名（繁體）' },
    { key: 'additional_titles', label: '別名', types: ['work', 'book'], list: true, hint: '一個別名' },
    { key: 'authors', label: '責任者', types: ['work', 'book', 'collection'], list: true, hint: '如「蘇軾（撰，北宋）」' },
    { key: 'dynasty', label: '成書朝代', types: ['work'], hint: '規範朝代名，如「北宋」' },
    { key: 'measures', label: '卷數冊數', types: ['work', 'book'], list: true, hint: '如「十卷」「四冊」' },
    { key: 'loss_status', label: '存佚', types: ['work'], hint: '', options: ['lost', 'partially_extant', 'extant', 'undetermined'] },
    { key: 'description', label: '簡介', types: ['work', 'book', 'collection'], hint: '哪句話不對、應改成什麼' },
    { key: 'edition', label: '版本名', types: ['book'], hint: '如「清乾隆間寫本」' },
    { key: 'edition_type', label: '版本類型', types: ['book'], hint: '', options: ['刻本', '抄本', '稿本', '活字本', '石印本', '油印本', '曬印本', '鉛印本', '影印本', '套印本', '拓本', '印刷本', '其他'] },
    { key: 'dating', label: '刊刻年代', types: ['book', 'collection'], hint: '如「元刻本」「1193 年」' },
    { key: 'publication_info', label: '出版信息', types: ['work', 'book', 'collection'], hint: '出版者、地點' },
    { key: 'resources', label: '在線資源', types: ['work', 'book', 'collection'], list: true, hint: '鏈接與說明（影像、文本、書目入口）' },
    { key: 'provenance', label: '館藏', types: ['book'], list: true, hint: '藏館與索書號' },
    { key: '_record', label: '說不清哪個字段', types: ['work', 'book', 'collection'], hint: '' },
];
export const LOSS_LABEL: Record<string, string> = { lost: '已佚', partially_extant: '部分存世', extant: '存世', undetermined: '存佚未詳' };
export const fieldLabel = (key: string) => META_FIELDS.find((f) => f.key === key)?.label ?? key;

export const STATUS_LABEL: Record<string, string> = { open: '討論中', accepted: '已採納', rejected: '未採納', deferred: '暫緩', routed: '已轉交' };
export const ACTION_LABEL: Record<MetaAction, string> = { set: '改爲', add: '補充', remove: '刪去', report: '只報不對' };
export const BASIS_LABEL: Record<string, string> = { image: '書影', catalog: '目錄書', holding: '館藏記錄', link: '鏈接', other: '其他' };

/** book-index id（base36 小寫 snowflake）的類型位：0 Book、2 Collection、3 Work、4 Entity；狀態位 1＝草稿 */
export function metaRecordType(id: string): { draft: boolean; type: MetaRecordType } | null {
    if (!/^[0-9a-z]{8,13}$/.test(id)) return null;
    let n = BigInt(0);
    for (const ch of id) n = n * BigInt(36) + BigInt(parseInt(ch, 36));
    if (n >= BigInt(1) << BigInt(63)) return null;
    const draft = ((n >> BigInt(62)) & BigInt(1)) === BigInt(1);
    const t = Number((n >> BigInt(59)) & BigInt(7));
    return { draft, type: t === 0 ? 'book' : t === 2 ? 'collection' : t === 3 ? 'work' : t === 4 ? 'entity' : 'other' };
}

export interface MetaBasis { type: string; ref: string; note: string }
export interface MetaProposal {
    id: string; action: MetaAction; value: unknown; basis: MetaBasis[]; note: string; ts: string; who: string; whoKind: 'member' | 'anon';
    adopted: boolean; edited: boolean; mine?: boolean; seenValue?: unknown; contact?: string;
}
export interface MetaDecisionView { id: string; kind: string; ref: string | null; value: unknown; note: string; ts: string; to?: string; landed: boolean; by?: string }
export interface MetaItemView {
    id: string; recordId: string; recordType: string; field: string; category: string; title: string; team: string; status: string;
    createdAt: string; updatedAt: string; proposals: MetaProposal[]; decisions: MetaDecisionView[];
}

const KEYS = 'kyg-meta-keys';
type KeyMap = Record<string, string>;
const readKeys = (): KeyMap => { try { return JSON.parse(localStorage.getItem(KEYS) ?? '{}') as KeyMap; } catch { return {}; } };
const writeKeys = (m: KeyMap) => { try { localStorage.setItem(KEYS, JSON.stringify(m)); } catch { /* 存不了只是以後不能改撤 */ } };
export const metaKeyOf = (proposalId: string): string => readKeys()[proposalId] ?? '';
const newEditKey = (): string => { const b = new Uint8Array(16); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); };

async function post(body: unknown): Promise<{ ok: boolean; status: number; error?: string; data?: { item?: { id: string; status: string }; proposal?: { id: string } } }> {
    try {
        const res = await fetch(META_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        let out: { success?: boolean; error?: string; item?: { id: string; status: string }; proposal?: { id: string } } | null = null;
        try { out = await res.json(); } catch { /* 非 JSON */ }
        const ok = res.ok && out?.success !== false;
        if (ok) announceAward(awardPoints(out));
        return { ok, status: res.status, error: out?.error, data: out ?? undefined };
    } catch { return { ok: false, status: 0 }; }
}
const msg = (r: { status: number; error?: string }) => (r.status === 429 ? '提交太頻繁，請稍後再試' : r.status === 0 ? '網絡出錯，請稍後再試' : r.error || `提交失敗（${r.status}）`);

export async function listMeta(record: string): Promise<{ items: MetaItemView[]; canDecide: boolean; canConfirm: boolean } | null> {
    try {
        const res = await fetch(`${META_API}?record=${encodeURIComponent(record)}`);
        if (!res.ok) return null;
        const j = (await res.json()) as { items?: MetaItemView[]; canDecide?: boolean; canConfirm?: boolean };
        return { items: j.items ?? [], canDecide: !!j.canDecide, canConfirm: !!j.canConfirm };
    } catch { return null; }
}

export interface ProposeArgs {
    record: string; field: string; action: MetaAction; value?: unknown; basis?: MetaBasis[]; note?: string; title?: string; contact?: string; seenValue?: unknown; seenCommit?: string;
}
export async function proposeMeta(a: ProposeArgs): Promise<{ error?: string }> {
    const editKey = newEditKey();
    const r = await post({ op: 'propose', ...a, editKey });
    if (!r.ok) return { error: msg(r) };
    if (r.data?.proposal?.id) writeKeys({ ...readKeys(), [r.data.proposal.id]: editKey });
    return {};
}
export async function withdrawMeta(id: string): Promise<string | null> {
    const r = await post({ op: 'withdraw', id, editKey: metaKeyOf(id) || undefined });
    return r.ok ? null : msg(r);
}
export async function decideMeta(d: { item: string; kind: string; ref?: string; value?: unknown; note?: string; to?: string }): Promise<string | null> {
    const r = await post({ op: 'decide', ...d });
    return r.ok ? null : msg(r);
}
export async function confirmMeta(id: string): Promise<string | null> {
    const r = await post({ op: 'confirm', id });
    return r.ok ? null : msg(r);
}

/** 主張的值顯示成一行文字 */
export function showValue(field: string, v: unknown): string {
    if (v === null || v === undefined) return '';
    if (field === 'loss_status' && typeof v === 'string') return LOSS_LABEL[v] ?? v;
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch { return String(v); }
}
