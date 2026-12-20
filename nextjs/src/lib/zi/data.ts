/**
 * 漢字字典：讀 hanzi 關係庫導出的靜態分片（設計見 open-guji/hanzi `doc/字典網站-數據存放-2026-12-11.md`）。
 *
 *   <ZI_BASE>/pointer.json            當前版入口（短緩存，60 秒）
 *   <ZI_BASE>/index.<sha>.json        版本號、發佈號、各分片文件名、各區字數、來源表
 *   <ZI_BASE>/c/<碼位高位>.<sha>.json  字記錄，256 碼位一片
 *   <ZI_BASE>/p/…  部件 → 字；<ZI_BASE>/k/<wb|cj>-<首字母>.<sha>.json  輸入碼 → 字
 *   <ZI_BASE>/x/pua.<sha>.json        外來私用碼 → [[來源, IDS, 正字]]
 *   <ZI_BASE>/f/open-hanzi-basic.<sha>.woff2  basic 字體：zid → U+100000 + zid − 1 的字形
 *   <ZI_BASE>/z/all.<sha>.json        未收字登記冊整冊（zid，見 lib/zi/zid.ts）
 *   <ZI_BASE>/d/leaf.<sha>.json       拆分樹檢索的葉子表（見 lib/zi/leaf.ts）
 *   <ZI_BASE>/s/<書>.<sha>.json       某一來源（G0、T13、WS2021…）收的字，一個 JSON 字符串
 *   <ZI_BASE>/g/…                     來源字形包（見 lib/zi/glyph.ts），與庫版本分開發佈
 *
 * 除 pointer.json 外文件名都帶內容指紋，可以永久緩存；這裏在內存裏再緩存一份，同一會話不重複取。
 * 分片格式代號 FORMAT 與 hanzi `guji_hanzi/site.py` 的 FORMAT 對應，改了字段兩邊一起加一。
 */
import { DATA_ORIGIN } from '@/lib/hosts';
import { LEGACY_BASIC_BASE } from './pua';
import type { ZidRow } from './zid';

export const ZI_FORMAT = 1;

/** 分片根地址。本地聯調可設 NEXT_PUBLIC_ZI_BASE 指向自己導出的目錄（如 http://localhost:8787）。 */
export const ZI_BASE = (process.env.NEXT_PUBLIC_ZI_BASE || `${DATA_ORIGIN}/zi`).replace(/\/+$/, '');

export interface ZiPointer {
    format: number;
    index: string;
    version: string;
    release: string;
}

/** 來源表一行：[標籤, 名稱, 網址, 許可, 檔位] */
export type ZiSourceRow = [string, string, string, string, string];

export interface ZiIndex {
    format: number;
    version: string;
    release: string;
    /** `c:6b` → `c/6b.<sha>.json`；`p:4e` → …；`k:wb-a` → … */
    files: Record<string, string>;
    /** 區代號 → 字數（URO、A…J、compat） */
    blocks: Record<string, number>;
    sources: ZiSourceRow[];
    chars: number;
    /** 未收字登記冊各狀態的字數，如 {draft: 7441} */
    zid?: Record<string, number>;
    /** basic 字體（open-hanzi-basic，woff2）的相對路徑 f/…；字形有無看 z/all 裏的 glyph */
    font?: string;
    /** basic 字體碼位基址：zid → base + zid − 1（舊數據沒有，按 LEGACY_BASIC_BASE） */
    basic?: { base: number };
    /** 來源字形包的清單 g/index.<sha>.json（見 lib/zi/glyph.ts）；舊數據沒有 */
    glyph?: string;
    /** 來源前綴 → [名稱, 地區（ch_ma／ch_tw）, 類別（proposal）]；舊數據沒有 */
    srcnames?: Record<string, [string, string, string]>;
    /** 來源（書）→ 字數，如 G0、T13、WS2021；對應文件 s:<名> */
    books?: Record<string, number>;
    /** Unicode 版本 → 加入年份，如 {'1.1': 1993} */
    agey?: Record<string, number>;
}

/** 外來私用碼的一條別名：[來源, IDS 鍵, 正字]；庫裏沒有字形信息的 IDS、正字爲空 */
export type ZiAlias = [string, string, string];

/** 一條關係：[關係, 方向（'>' 本字是正字／'<' 對方是正字／'' 無向）, 來源…] */
export type ZiRel = [string, '>' | '<' | '', string[]];

export interface ZiRecord {
    /** 區代號 */
    b?: string;
    /** 部首.部外筆畫（kRSUnicode，可能多個，空格分隔） */
    rs?: string;
    /** 總筆畫 */
    s?: number;
    /** 康熙字典位置 */
    kx?: string;
    /** [[IDS, 地區?], …] */
    ids?: [string, string?][];
    /** IRG 各地源編號：{G: ['G0-4737'], …} */
    src?: Record<string, string[]>;
    wb?: string[];
    cj?: string[];
    /** 對方字 → 關係 */
    r?: Record<string, ZiRel[]>;
    /** 掛在本字名下的未編碼形：[IDS 鍵, 來源, 出處] */
    f?: [string, string, string][];
    /** 形近：[對方, 來源, 類, 分] */
    n?: [string, string, string, number][];
    /** 以本字爲最近字、現在能用的未收字 zid */
    zn?: number[];
    /** 加入 Unicode 的版本，如 '1.1'（DerivedAge） */
    ag?: string;
    /** 提案編號（T 系：T13-2A7D） */
    pr?: string[];
    /** 國標區位碼（G0–G8：G1-3290） */
    gb?: string[];
    /** IRG 工作集流水號（WS2015-00147） */
    ws?: string[];
}

export type ZiShard = Record<string, ZiRecord>;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const cache = new Map<string, Promise<unknown>>();

async function getJson<T>(url: string, fetcher: Fetcher, init?: RequestInit): Promise<T> {
    const r = await fetcher(url, init);
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return (await r.json()) as T;
}

/** 帶內容指紋的文件：同一地址永遠同一內容，緩存住 */
function getImmutable<T>(url: string, fetcher: Fetcher): Promise<T> {
    let p = cache.get(url) as Promise<T> | undefined;
    if (!p) {
        p = getJson<T>(url, fetcher);
        p.catch(() => cache.delete(url));
        cache.set(url, p);
    }
    return p;
}

let indexPromise: Promise<ZiIndex> | null = null;

/** 當前版的入口索引（一次會話取一次指針） */
export function getZiIndex(base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiIndex> {
    if (!indexPromise) {
        indexPromise = (async () => {
            const ptr = await getJson<ZiPointer>(`${base}/pointer.json`, fetcher, { cache: 'no-cache' });
            if (ptr.format !== ZI_FORMAT) throw new Error(`字典數據格式 ${ptr.format}，網站認 ${ZI_FORMAT}`);
            return getImmutable<ZiIndex>(`${base}/${ptr.index}`, fetcher);
        })();
        indexPromise.catch(() => { indexPromise = null; });
    }
    return indexPromise;
}

/** basic 字體碼位基址 */
export function basicBase(index: ZiIndex): number {
    return index.basic?.base ?? LEGACY_BASIC_BASE;
}

/** 碼位所在分片的鍵：U+6B77 → 'c:6b' */
export function shardKey(cp: number): string {
    return `c:${(cp >> 8).toString(16)}`;
}

/** 取碼位所在的分片；庫裏這一片一個字也沒有時返回 null */
export async function getShard(index: ZiIndex, cp: number, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiShard | null> {
    const file = index.files[shardKey(cp)];
    if (!file) return null;
    return getImmutable<ZiShard>(`${base}/${file}`, fetcher);
}

/** 輸入碼查字：kind 是 wb／cj，返回以 prefix 開頭的碼 → 字 */
export async function lookupCode(index: ZiIndex, kind: 'wb' | 'cj', prefix: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<[string, string[]][]> {
    const p = prefix.toLowerCase();
    const file = index.files[`k:${kind}-${p[0]}`];
    if (!file) return [];
    const m = await getImmutable<Record<string, string[]>>(`${base}/${file}`, fetcher);
    return Object.entries(m).filter(([code]) => code.startsWith(p)).sort((a, b) => a[0].length - b[0].length || a[0].localeCompare(b[0]));
}

/** 部件查字：直接含這個部件的字 */
export async function lookupPart(index: ZiIndex, part: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<string[]> {
    const cp = part.codePointAt(0);
    if (cp === undefined) return [];
    const file = index.files[`p:${(cp >> 8).toString(16)}`];
    if (!file) return [];
    const m = await getImmutable<Record<string, string[]>>(`${base}/${file}`, fetcher);
    return m[part] ?? [];
}

/** 外來私用碼的別名；不是外來碼或表裏沒有時返回 [] */
export async function lookupAlias(index: ZiIndex, ch: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiAlias[]> {
    const file = index.files['x:pua'];
    if (!file) return [];
    const m = await getImmutable<Record<string, ZiAlias[]>>(`${base}/${file}`, fetcher);
    return m[ch] ?? [];
}

/** 未收字登記冊整冊（按 zid 排）；這一版數據沒有時給 [] */
export async function getZidList(index: ZiIndex, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZidRow[]> {
    const file = index.files['z:all'];
    if (!file) return [];
    return getImmutable<ZidRow[]>(`${base}/${file}`, fetcher);
}

/** 某個來源（書）收的字，按碼位序；沒有這份數據時返回 [] */
export async function getBookChars(index: ZiIndex, book: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<string[]> {
    const file = index.files[`s:${book}`];
    if (!file) return [];
    return [...(await getImmutable<string>(`${base}/${file}`, fetcher))];
}

/** 拆分樹葉子表（`字\t原子…[\t…]` 的行）；這一版沒有時給 [] */
export async function getLeafRows(index: ZiIndex, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<string[]> {
    const file = index.files['d:leaf'];
    if (!file) return [];
    return getImmutable<string[]>(`${base}/${file}`, fetcher);
}

/** 測試用：清掉內存緩存 */
export function resetZiCache(): void {
    cache.clear();
    indexPromise = null;
}
