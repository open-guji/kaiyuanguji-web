/**
 * 拆分樹檢索：輸入一組部件，找出「拆到底的部件裏含這些部件（個數不少）」的字，多出的部件越少越靠前。
 * 數據是 hanzi 庫導出的葉子表 d/leaf（見 open-guji/hanzi `site.leaf_rows`）：
 *   `字\t原子…`            字拆到底的原子，按個數保留（明 → 日月，林 → 木木）
 *   `字\t\t一層部件`       這個字本身是粒度表裏的原子，但也能按它的一層部件查到（休 → 亻木）
 *   `Z<zid>\t原子…`        未收字，鍵是 Z 號
 * 沒有列在表裏的字沒有結構（或拆到底仍是筆畫），原子就是它自己。
 * 比對方式與朋友的字典一致（多重集包含），只是數據用我們自己的 IDS。
 */
import { blockOf, BLOCKS } from './meta';

/** 查詢裏算部件的字：朋友字典的 isHan（含部首、假名形、符號區的部件如「リ」「〢」，不含拉丁字母與標點） */
export function isPartChar(ch: string): boolean {
    const c = ch.codePointAt(0)!;
    return (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x20000 && c <= 0x3347f) || (c >= 0xf0000 && c <= 0x10fffd);
}

export interface LeafRow {
    key: string;
    /** 拆到底的原子（可空：這個字本身就是原子） */
    full: string[];
    /** 一層部件（只有「本身是原子、又有結構」的字才有） */
    alt: string[] | null;
}

export interface LeafTable {
    rows: Map<string, LeafRow>;
    /** 原子 → 含它的字（倒排，只用來快速縮小候選） */
    byAtom: Map<string, string[]>;
}

const STROKE_CHARS = new Set([...'一丨丿丶乀乛𠃍𠃌㇇乙㇈𠄎亅㇁乚𠃊㇄𠄌𠃑㇉𠃋𡿨㇂']);

export function parseLeafRows(lines: string[]): LeafTable {
    const rows = new Map<string, LeafRow>();
    const byAtom = new Map<string, string[]>();
    const add = (atom: string, key: string) => {
        const l = byAtom.get(atom);
        if (!l) byAtom.set(atom, [key]);
        else if (l[l.length - 1] !== key) l.push(key);
    };
    for (const line of lines) {
        const [key, full, alt] = line.split('\t');
        if (!key) continue;
        const f = full ? [...full] : [];
        const a = alt ? [...alt] : null;
        rows.set(key, { key, full: f, alt: a });
        for (const x of new Set(f)) add(x, key);
        if (a) for (const x of new Set(a)) add(x, key);
    }
    return { rows, byAtom };
}

/** 一個字可以有的原子序列：拆到底的；本身是原子的，是它自己（有一層部件的另算一種） */
function forms(t: LeafTable, key: string): string[][] {
    const r = t.rows.get(key);
    if (!r) return [[...key]];
    const out: string[][] = [];
    if (r.full.length) out.push(r.full);
    else out.push([key]);
    if (r.alt) out.push(r.alt);
    return out;
}

/** 查詢展開：複合部件拆成原子（按個數），基本部件（沒結構、或拆到底仍是筆畫）原樣 */
export function querySequence(t: LeafTable, chars: string[]): string[] {
    const out: string[] = [];
    for (const ch of chars) {
        const r = t.rows.get(ch);
        const parts = r?.full ?? [];
        if (parts.length > 1 && !parts.some((c) => STROKE_CHARS.has(c))) out.push(...parts);
        else out.push(ch);
    }
    return out;
}

function count(seq: string[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const c of seq) m.set(c, (m.get(c) ?? 0) + 1);
    return m;
}

export interface LeafHit {
    key: string;
    /** 多出的原子個數：0＝正好 */
    extra: number;
}

const blockRank = (cp: number) => {
    const b = blockOf(cp);
    return b ? BLOCKS.indexOf(b) : 99;
};

/**
 * 檢索。chars 是查詢裏的部件（保留重複：水水水 ≠ 水）；返回按「多出的原子少 → 區序 → 碼位」排的字。
 * 候選從倒排裏取最少那個原子的字再逐個核，所以像「木」這種到處都有的部件也不慢。
 */
export function searchLeaf(t: LeafTable, chars: string[], limit = 3000): { hits: LeafHit[]; seq: string[] } {
    const seq = querySequence(t, chars);
    if (!seq.length) return { hits: [], seq };
    const want = count(seq);
    // 候選是含這個原子的字，加上它自己（本身無結構的原子不在倒排裏）
    let cand: string[] | null = null;
    for (const a of want.keys()) {
        const l = new Set(t.byAtom.get(a) ?? []);
        l.add(a);
        if (!cand || l.size < cand.length) cand = [...l];
    }
    const hits: LeafHit[] = [];
    for (const key of cand ?? []) {
        let best = -1;
        for (const f of forms(t, key)) {
            const have = count(f);
            let ok = true;
            for (const [a, n] of want) if ((have.get(a) ?? 0) < n) { ok = false; break; }
            if (!ok) continue;
            const extra = f.length - seq.length;
            if (best < 0 || extra < best) best = extra;
        }
        if (best >= 0) hits.push({ key, extra: best });
    }
    const rankOf = (k: string) => (k[0] === 'Z' && /^Z\d+$/.test(k) ? 100 : blockRank(k.codePointAt(0)!));
    const cpOf = (k: string) => (/^Z\d+$/.test(k) ? 1e9 + Number(k.slice(1)) : k.codePointAt(0)!);
    hits.sort((a, b) => (a.extra === 0 ? 0 : a.extra + 1) - (b.extra === 0 ? 0 : b.extra + 1) || rankOf(a.key) - rankOf(b.key) || cpOf(a.key) - cpOf(b.key));
    return { hits: hits.slice(0, limit), seq };
}
