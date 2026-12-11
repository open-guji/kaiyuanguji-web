/**
 * 读者改／删／追加评论自己的反馈（后端 edge-functions/api/feedback-owner.js）。
 *
 * 「自己的」靠提交时拿到的 editKey：只在本机 localStorage 记（id → key），不登录也能用；换设备、清缓存就没了
 * （已登录会员的反馈后端另认会员号，但前端看不出哪条是会员号名下的，所以按钮只对本机记着 key 的那几条显示）。
 */

export const OWNER_API = '/api/feedback-owner';
export const OWNER_KEYS_STORAGE = 'guji.feedback.keys';
const KEYS_MAX = 100;

function storage(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

function readKeys(st: Storage | null): Record<string, string> {
    try {
        const v = JSON.parse(st?.getItem(OWNER_KEYS_STORAGE) ?? '{}') as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        return Object.fromEntries(Object.entries(v).filter(([k, x]) => k.startsWith('fb_') && typeof x === 'string'));
    } catch {
        return {};
    }
}

/** 提交成功后记下这条反馈的 editKey；存取失败静默（只是改不了而已） */
export function rememberEditKey(id: string | undefined, key: unknown, st: Storage | null = storage()): void {
    if (!id || !id.startsWith('fb_') || typeof key !== 'string' || !key) return;
    try {
        const all = readKeys(st);
        delete all[id];
        const entries = [...Object.entries(all), [id, key] as const].slice(-KEYS_MAX);
        st?.setItem(OWNER_KEYS_STORAGE, JSON.stringify(Object.fromEntries(entries)));
    } catch {
        /* 隐私模式／配额满 */
    }
}

export function getEditKey(id: string, st: Storage | null = storage()): string | undefined {
    return readKeys(st)[id];
}

export function forgetEditKey(id: string, st: Storage | null = storage()): void {
    try {
        const all = readKeys(st);
        delete all[id];
        st?.setItem(OWNER_KEYS_STORAGE, JSON.stringify(all));
    } catch {
        /* 忽略 */
    }
}

export type OwnerAction =
    | { action: 'edit'; content: string }
    | { action: 'comment'; text: string }
    | { action: 'delete' };

/** 发一个操作；失败抛 Error（message 是后端给读者的话，没有就用 fallback） */
export async function ownerAction(id: string, op: OwnerAction, fallback: string, fetchImpl: typeof fetch = fetch): Promise<void> {
    let res: Response;
    try {
        res = await fetchImpl(OWNER_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...op, id, editKey: getEditKey(id) }),
        });
    } catch {
        throw new Error(fallback);
    }
    if (!res.ok) {
        const err = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(err?.error || fallback);
    }
    if (op.action === 'delete') forgetEditKey(id);
}
