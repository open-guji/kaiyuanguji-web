/**
 * 未收字編號 zid（open-hanzi-id）：讀 hanzi 登記冊 `config/zid/` 導出的整冊列表 `z/all`，供字頁、瀏覽、查詢用。
 * 設計見 hanzi `doc/數據結構.md` §4.5.1。
 */
import { BASIC_LAST, basicPua, basicZid, looksLikeIds } from './pua';

/** 整冊一行：[zid, IDS, 最近字, 狀態, 去向, 字形, ['scheme:code'…], 登記人, 日期, 說明] */
export type ZidRow = [number, string, string, string, string, string, string[], string, string, string];

export interface Zid {
    zid: number;
    ids: string;
    near: string;
    status: string;
    /** superseded：U+XXXX；merged：Z<n> */
    to: string;
    glyph: string;
    xref: { scheme: string; code: string }[];
    by: string;
    at: string;
    note: string;
}

export function toZid(r: ZidRow): Zid {
    const [zid, ids, near, status, to, glyph, xr, by, at, note] = r;
    return {
        zid, ids, near, status, to, glyph, by, at, note,
        xref: xr.map((s) => { const i = s.indexOf(':'); return { scheme: s.slice(0, i), code: s.slice(i + 1) }; }),
    };
}

/** 人看的寫法 Z123 */
export const zname = (n: number) => `Z${n}`;

/** 狀態 → 顯示名、說明、文本里還能不能新寫 */
export const ZID_STATUS: Record<string, { name: string; desc: string; live: boolean }> = {
    draft: { name: '草稿', desc: '還沒審定：沒查完重，或字形沒認準，先用着；審定後編號不變', live: true },
    assigned: { name: '已審定', desc: '查重通過、審定是 Unicode 未收的字', live: true },
    superseded: { name: '已取代', desc: 'Unicode 後來收了它，或發現它本來就有碼位', live: false },
    merged: { name: '已合併', desc: '和另一個 zid 是同一個字', live: false },
    withdrawn: { name: '已撤銷', desc: '審定有誤：不是字，或不該發號', live: false },
};

/** 外界字符集 */
export const ZID_SCHEMES: Record<string, { name: string; desc: string }> = {
    irgws: { name: 'IRG 工作集', desc: 'IRG 工作集流水號（提交 Unicode 待審的字）' },
    gb: { name: '國標區位', desc: 'GB 2312／GB 12345／GB 7589／GB 7590 等國標的區位' },
    han: { name: '項目組字表', desc: '項目組字表的字 id' },
    cns: { name: 'CNS 11643', desc: '臺灣 CNS 11643 字面-碼' },
};

/** 登記冊說這個 zid 在 basic 字體裏有字形（glyph 不是 none），且還能用 */
export function hasGlyph(r: ZidRow): boolean {
    return r[5] !== 'none' && !!ZID_STATUS[r[3]]?.live;
}

/** zid 在 basic 字體裏的字符 */
export function zidChar(n: number): string {
    return String.fromCodePoint(basicPua(n));
}

/** basic 字體裏的碼位；只收草稿、已審定的，其餘給 null */
export function zidPua(z: Zid): number | null {
    if (!ZID_STATUS[z.status]?.live) return null;
    const cp = basicPua(z.zid);
    return cp <= BASIC_LAST ? cp : null;
}

export type ZidQuery =
    | { kind: 'zid'; zid: number }
    | { kind: 'xref'; scheme: string; code: string }
    | { kind: 'ids'; ids: string }
    | null;

/**
 * 查字框裏認得出的 zid 類輸入：Z123、han-102998、WS2024-02701、G2-8275、第 16 平面碼位（U+100000 起或字本身）、IDS。
 * 認不出返回 null，由查字頁按普通字、輸入碼處理。
 */
export function parseZidQuery(raw: string): ZidQuery {
    const v = raw.trim();
    let m = v.match(/^z(\d{1,7})$/i);
    if (m) return { kind: 'zid', zid: parseInt(m[1], 10) };
    if ((m = v.match(/^han-(\d{6})$/i))) return { kind: 'xref', scheme: 'han', code: `han-${m[1]}` };
    if ((m = v.match(/^ws(\d{4})-(\d{5})$/i))) return { kind: 'xref', scheme: 'irgws', code: `WS${m[1]}-${m[2]}` };
    if ((m = v.match(/^g(\d)-(\d{4})$/i))) return { kind: 'xref', scheme: 'gb', code: `G${m[1]}-${m[2]}` };
    m = v.match(/^(?:U\+|u\+)([0-9a-fA-F]{6})$/);
    const cp = m ? parseInt(m[1], 16) : [...v].length === 1 ? v.codePointAt(0)! : -1;
    const z = cp >= 0 ? basicZid(cp) : null;
    if (z !== null) return { kind: 'zid', zid: z };
    if (looksLikeIds(v)) return { kind: 'ids', ids: v };
    return null;
}

/** 按 zid 找；查不到給 undefined（列表按 zid 排，用二分） */
export function findZid(rows: ZidRow[], n: number): ZidRow | undefined {
    let lo = 0;
    let hi = rows.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const z = rows[mid][0];
        if (z === n) return rows[mid];
        if (z < n) lo = mid + 1; else hi = mid - 1;
    }
    return undefined;
}

/** 按外界編號找 */
export function findXref(rows: ZidRow[], scheme: string, code: string): ZidRow | undefined {
    const key = `${scheme}:${code}`;
    return rows.find((r) => r[6].includes(key));
}

/** IDS 完全相同的 */
export function findIds(rows: ZidRow[], ids: string): ZidRow[] {
    const v = ids.trim();
    return rows.filter((r) => r[1] === v);
}

const IDC_ALL = /[⿰-⿿㇯？?]/u;

/**
 * 瀏覽頁的篩選：空串全收；Z 號、外界編號前綴；否則把輸入裏的字（去掉 IDS 結構符）當部件，
 * IDS 裏全都有、或最近字就是它的才收。
 */
export function filterZids(rows: ZidRow[], q: string, status = ''): ZidRow[] {
    const v = q.trim();
    const st = status ? rows.filter((r) => r[3] === status) : rows;
    if (!v) return st;
    const zq = parseZidQuery(v);
    if (zq?.kind === 'zid') return st.filter((r) => r[0] === zq.zid);
    const lower = v.toLowerCase();
    if (/^(han-|ws|g\d)/i.test(v)) return st.filter((r) => r[6].some((x) => x.slice(x.indexOf(':') + 1).toLowerCase().startsWith(lower)));
    const parts = [...v].filter((c) => !IDC_ALL.test(c) && !/\s/.test(c));
    if (!parts.length) return st.filter((r) => r[1] === v);
    return st.filter((r) => parts.every((c) => r[1].includes(c)) || (parts.length === 1 && r[2] === parts[0]));
}
