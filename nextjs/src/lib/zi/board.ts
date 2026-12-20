/**
 * 字典三欄版（左：來源與字符集｜中：字格｜右：字頁）的純函數：視圖的地址寫法、來源樹、區的分片表。
 * 視圖＝中欄列什麼：`book:G0` 某個來源（書）收的字、`block:A` 某個 Unicode 區、`irg:WS2021` 某輪 IRG 工作集、
 * `q:日月` 拆分樹檢索、`home` 簡介頁。字頁是 `c=字`。地址如 `/zi?v=book:G0&c=歷`。
 */
import type { ZiIndex } from './data';
import { BLOCKS, blockOf } from './meta';

export type ViewKind = 'book' | 'block' | 'irg' | 'q' | 'home';
export interface View { kind: ViewKind; key: string }

export const DEFAULT_VIEW: View = { kind: 'book', key: 'G0' };

export function parseView(v: string | null | undefined): View | null {
    if (!v) return null;
    if (v === 'home') return { kind: 'home', key: '' };
    const m = v.match(/^(book|block|irg|q):([\s\S]*)$/);
    return m && m[2] ? { kind: m[1] as ViewKind, key: m[2] } : null;
}

export function formatView(v: View): string {
    return v.kind === 'home' ? 'home' : `${v.kind}:${v.key}`;
}

/** 地址的查詢串：只寫有的；v 是默認視圖且沒有字時不寫 */
export function viewSearch(v: View | null, c: string): string {
    const sp = new URLSearchParams();
    if (v && !(v.kind === 'book' && v.key === DEFAULT_VIEW.key && !c)) sp.set('v', formatView(v));
    if (c) sp.set('c', c);
    const s = sp.toString();
    return s ? `?${s}` : '';
}

/** 來源的地區顯示名（hanzi `config/dicts/irgsrc.names.tsv` 的 region） */
export const SRC_REGION_NAMES: Record<string, string> = { ch_ma: '中國大陸', ch_tw: '中國臺灣' };
export const SRC_CATEGORY_NAMES: Record<string, string> = { proposal: '提案' };

export interface BookNode { key: string; name: string; count: number }
export interface CatNode { key: string; label: string; books: BookNode[] }
export interface RegionNode { key: string; label: string; cats: CatNode[]; count: number }

/** 來源樹：地區 → 類別 → 來源；按 G0、G1…G10 的自然序。q 非空時只留名稱、代號或地區類別含 q 的 */
export function bookTree(index: ZiIndex, q = ''): RegionNode[] {
    const names = index.srcnames ?? {};
    const needle = q.trim().toLowerCase();
    const regions: RegionNode[] = [];
    const keys = Object.keys(names).filter((k) => index.books?.[k] !== undefined);
    keys.sort((a, b) => {
        const ma = a.match(/^([A-Za-z]+)(\d+)$/);
        const mb = b.match(/^([A-Za-z]+)(\d+)$/);
        return ma && mb && ma[1] === mb[1] ? Number(ma[2]) - Number(mb[2]) : a.localeCompare(b);
    });
    for (const k of keys) {
        const [name, region, category] = names[k];
        const rl = SRC_REGION_NAMES[region] ?? region;
        const cl = SRC_CATEGORY_NAMES[category] ?? category;
        if (needle && ![k, name, rl, cl].some((x) => x.toLowerCase().includes(needle))) continue;
        let r = regions.find((x) => x.key === region);
        if (!r) regions.push((r = { key: region, label: rl, cats: [], count: 0 }));
        let c = r.cats.find((x) => x.key === category);
        if (!c) r.cats.push((c = { key: category, label: cl, books: [] }));
        c.books.push({ key: k, name, count: index.books![k] });
        r.count += 1;
    }
    const order = Object.keys(SRC_REGION_NAMES);
    return regions.sort((a, b) => (order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99));
}

/** 左欄「IRG」頁籤：各輪工作集（WS2015…） */
export function irgSets(index: ZiIndex): BookNode[] {
    return Object.keys(index.books ?? {}).filter((k) => /^WS\d+$/.test(k)).sort()
        .map((k) => ({ key: k, name: `IRG ${k}`, count: index.books![k] }));
}

/** 某個 Unicode 區要讀的字記錄分片鍵（`c:6b`…），按碼位序；分片裏可能夾別的區的字，列表時再按區濾 */
export function blockShardKeys(index: ZiIndex, blockKey: string): string[] {
    const b = BLOCKS.find((x) => x.key === blockKey);
    if (!b) return [];
    return Object.keys(index.files)
        .filter((k) => /^c:[0-9a-f]+$/.test(k))
        .filter((k) => {
            const hi = parseInt(k.slice(2), 16);
            return b.ranges.some(([lo, up]) => hi >= lo >> 8 && hi <= up >> 8);
        })
        .sort((x, y) => parseInt(x.slice(2), 16) - parseInt(y.slice(2), 16));
}

/** 中欄一格 */
export interface Cell { key: string; cp: number | null; zid?: number }

export function cellOf(ch: string): Cell {
    return { key: ch, cp: ch.codePointAt(0)! };
}

export function inBlock(cp: number, blockKey: string): boolean {
    return blockOf(cp)?.key === blockKey;
}

/** 視圖的標題與副標題（副標題的數字由調用方補） */
export function viewTitle(v: View, index: ZiIndex | null): { title: string; sub: string } {
    if (v.kind === 'book') return { title: v.key, sub: index?.srcnames?.[v.key]?.[0] ?? '' };
    if (v.kind === 'block') {
        const b = BLOCKS.find((x) => x.key === v.key);
        const hx = (n: number) => `U+${n.toString(16).toUpperCase()}`;
        return { title: b?.name ?? v.key, sub: b ? b.ranges.map(([lo, hi]) => `${hx(lo)}–${hx(hi)}`).join('、') : '' };
    }
    if (v.kind === 'irg') return { title: `IRG ${v.key}`, sub: '國際表意文字工作組工作集' };
    if (v.kind === 'q') return { title: `檢索 · ${v.key}`, sub: '拆分樹比對' };
    return { title: '漢字字典', sub: '' };
}
