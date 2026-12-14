/**
 * 未收字编号 zid（open-hanzi-id）：读 hanzi 登记册 `config/zid/` 导出的整册列表 `z/all`，供字页、浏览、查询用。
 * 设计见 hanzi `doc/数据结构.md` §4.5.1。
 */
import { BASIC_LAST, basicPua, basicZid, looksLikeIds } from './pua';

/** 整册一行：[zid, IDS, 最近字, 状态, 去向, 字形, ['scheme:code'…], 登记人, 日期, 说明] */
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

/** 人看的写法 Z123 */
export const zname = (n: number) => `Z${n}`;

/** 状态 → 显示名、说明、文本里还能不能新写 */
export const ZID_STATUS: Record<string, { name: string; desc: string; live: boolean }> = {
    draft: { name: '草稿', desc: '还没审定：没查完重，或字形没认准，先用着；审定后编号不变', live: true },
    assigned: { name: '已审定', desc: '查重通过、审定是 Unicode 未收的字', live: true },
    superseded: { name: '已取代', desc: 'Unicode 后来收了它，或发现它本来就有码位', live: false },
    merged: { name: '已合并', desc: '和另一个 zid 是同一个字', live: false },
    withdrawn: { name: '已撤销', desc: '审定有误：不是字，或不该发号', live: false },
};

/** 外界字符集 */
export const ZID_SCHEMES: Record<string, { name: string; desc: string }> = {
    irgws: { name: 'IRG 工作集', desc: 'IRG 工作集流水号（提交 Unicode 待审的字）' },
    gb: { name: '国标区位', desc: 'GB 2312／GB 12345／GB 7589／GB 7590 等国标的区位' },
    han: { name: '项目组字表', desc: '项目组字表的字 id' },
    cns: { name: 'CNS 11643', desc: '台湾 CNS 11643 字面-码' },
};

/** basic 字体里的码位；只收草稿、已审定的，其余给 null */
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
 * 查字框里认得出的 zid 类输入：Z123、han-102998、WS2024-02701、G2-8275、第 16 平面码位（U+100000 起或字本身）、IDS。
 * 认不出返回 null，由查字页按普通字、输入码处理。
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

/** 按 zid 找；查不到给 undefined（列表按 zid 排，用二分） */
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

/** 按外界编号找 */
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
 * 浏览页的筛选：空串全收；Z 号、外界编号前缀；否则把输入里的字（去掉 IDS 结构符）当部件，
 * IDS 里全都有、或最近字就是它的才收。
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
