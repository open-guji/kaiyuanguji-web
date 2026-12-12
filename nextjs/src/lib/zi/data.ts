/**
 * 汉字字典：读 hanzi 关系库导出的静态分片（设计见 open-guji/hanzi `doc/字典网站-数据存放-2026-12-11.md`）。
 *
 *   <ZI_BASE>/pointer.json            当前版入口（短缓存，60 秒）
 *   <ZI_BASE>/index.<sha>.json        版本号、发布号、各分片文件名、各区字数、来源表
 *   <ZI_BASE>/c/<码位高位>.<sha>.json  字记录，256 码位一片
 *   <ZI_BASE>/p/…  部件 → 字；<ZI_BASE>/k/<wb|cj>-<首字母>.<sha>.json  输入码 → 字
 *   <ZI_BASE>/x/pua.<sha>.json        外来私用码 → [[来源, IDS, 正字]]；<ZI_BASE>/u/list.<sha>.json  本标准私用码列表
 *   <ZI_BASE>/e/<sha256>.png          登记册的刻例图
 *
 * 除 pointer.json 外文件名都带内容指纹，可以永久缓存；这里在内存里再缓存一份，同一会话不重复取。
 * 分片格式代号 FORMAT 与 hanzi `guji_hanzi/site.py` 的 FORMAT 对应，改了字段两边一起加一。
 */
import { DATA_ORIGIN } from '@/lib/hosts';

export const ZI_FORMAT = 1;

/** 分片根地址。本地联调可设 NEXT_PUBLIC_ZI_BASE 指向自己导出的目录（如 http://localhost:8787）。 */
export const ZI_BASE = (process.env.NEXT_PUBLIC_ZI_BASE || `${DATA_ORIGIN}/zi`).replace(/\/+$/, '');

export interface ZiPointer {
    format: number;
    index: string;
    version: string;
    release: string;
}

/** 来源表一行：[标签, 名称, 网址, 许可, 档位] */
export type ZiSourceRow = [string, string, string, string, string];

export interface ZiIndex {
    format: number;
    version: string;
    release: string;
    /** `c:6b` → `c/6b.<sha>.json`；`p:4e` → …；`k:wb-a` → … */
    files: Record<string, string>;
    /** 区代号 → 字数（URO、A…J、compat） */
    blocks: Record<string, number>;
    sources: ZiSourceRow[];
    chars: number;
    /** 登记册各「区:状态」的码数，如 {'draft:draft': 1} */
    uchar?: Record<string, number>;
    /** 刻例图 sha256 → e/<sha>.png */
    exemplars?: Record<string, string>;
}

/** 本标准私用码的登记（hanzi 登记册一行；空值不出） */
export interface ZiUchar {
    /** 区：formal／draft */
    z?: string;
    /** 状态：draft、assigned、promoted、superseded、merged、withdrawn */
    st: string;
    /** 去向（U+xxxx） */
    to?: string;
    ids?: string;
    /** 最近字 */
    near?: string;
    /** 首见出处 书:章:字格编号 */
    fs?: string;
    /** 刻例图 sha256 */
    ex?: string;
    /** 别家编号，分号分隔的 来源:编号 */
    xr?: string;
    /** 字形来历：auto／hand／none */
    g?: string;
    by?: string;
    at?: string;
    note?: string;
}

/** 本标准私用码列表一行：[码, 区, 状态, IDS, 最近字] */
export type ZiUcharRow = [string, string, string, string, string];

/** 外来私用码的一条别名：[来源, IDS 键, 正字]；库里没有字形信息的 IDS、正字为空 */
export type ZiAlias = [string, string, string];

/** 一条关系：[关系, 方向（'>' 本字是正字／'<' 对方是正字／'' 无向）, 来源…] */
export type ZiRel = [string, '>' | '<' | '', string[]];

export interface ZiRecord {
    /** 区代号 */
    b?: string;
    /** 部首.部外笔画（kRSUnicode，可能多个，空格分隔） */
    rs?: string;
    /** 总笔画 */
    s?: number;
    /** 康熙字典位置 */
    kx?: string;
    /** [[IDS, 地区?], …] */
    ids?: [string, string?][];
    /** IRG 各地源编号：{G: ['G0-4737'], …} */
    src?: Record<string, string[]>;
    wb?: string[];
    cj?: string[];
    /** 对方字 → 关系 */
    r?: Record<string, ZiRel[]>;
    /** 挂在本字名下的未编码形：[IDS 键, 来源, 出处] */
    f?: [string, string, string][];
    /** 形近：[对方, 来源, 类, 分] */
    n?: [string, string, string, number][];
    /** 本字是本标准私用码时的登记 */
    u?: ZiUchar;
    /** 以本字为最近字、现在能用的本标准私用码 */
    un?: string[];
}

export type ZiShard = Record<string, ZiRecord>;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const cache = new Map<string, Promise<unknown>>();

async function getJson<T>(url: string, fetcher: Fetcher, init?: RequestInit): Promise<T> {
    const r = await fetcher(url, init);
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return (await r.json()) as T;
}

/** 带内容指纹的文件：同一地址永远同一内容，缓存住 */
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

/** 当前版的入口索引（一次会话取一次指针） */
export function getZiIndex(base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiIndex> {
    if (!indexPromise) {
        indexPromise = (async () => {
            const ptr = await getJson<ZiPointer>(`${base}/pointer.json`, fetcher, { cache: 'no-cache' });
            if (ptr.format !== ZI_FORMAT) throw new Error(`字典数据格式 ${ptr.format}，网站认 ${ZI_FORMAT}`);
            return getImmutable<ZiIndex>(`${base}/${ptr.index}`, fetcher);
        })();
        indexPromise.catch(() => { indexPromise = null; });
    }
    return indexPromise;
}

/** 码位所在分片的键：U+6B77 → 'c:6b' */
export function shardKey(cp: number): string {
    return `c:${(cp >> 8).toString(16)}`;
}

/** 取码位所在的分片；库里这一片一个字也没有时返回 null */
export async function getShard(index: ZiIndex, cp: number, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiShard | null> {
    const file = index.files[shardKey(cp)];
    if (!file) return null;
    return getImmutable<ZiShard>(`${base}/${file}`, fetcher);
}

/** 输入码查字：kind 是 wb／cj，返回以 prefix 开头的码 → 字 */
export async function lookupCode(index: ZiIndex, kind: 'wb' | 'cj', prefix: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<[string, string[]][]> {
    const p = prefix.toLowerCase();
    const file = index.files[`k:${kind}-${p[0]}`];
    if (!file) return [];
    const m = await getImmutable<Record<string, string[]>>(`${base}/${file}`, fetcher);
    return Object.entries(m).filter(([code]) => code.startsWith(p)).sort((a, b) => a[0].length - b[0].length || a[0].localeCompare(b[0]));
}

/** 部件查字：直接含这个部件的字 */
export async function lookupPart(index: ZiIndex, part: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<string[]> {
    const cp = part.codePointAt(0);
    if (cp === undefined) return [];
    const file = index.files[`p:${(cp >> 8).toString(16)}`];
    if (!file) return [];
    const m = await getImmutable<Record<string, string[]>>(`${base}/${file}`, fetcher);
    return m[part] ?? [];
}

/** 外来私用码的别名；不是外来码或表里没有时返回 [] */
export async function lookupAlias(index: ZiIndex, ch: string, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiAlias[]> {
    const file = index.files['x:pua'];
    if (!file) return [];
    const m = await getImmutable<Record<string, ZiAlias[]>>(`${base}/${file}`, fetcher);
    return m[ch] ?? [];
}

/** 本标准私用码列表（按码位排） */
export async function getUcharList(index: ZiIndex, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<ZiUcharRow[]> {
    const file = index.files['u:list'];
    if (!file) return [];
    return getImmutable<ZiUcharRow[]>(`${base}/${file}`, fetcher);
}

/** 刻例图地址；包里没有这张图时返回 null */
export function exemplarUrl(index: ZiIndex, sha: string | undefined, base = ZI_BASE): string | null {
    const f = sha ? index.exemplars?.[sha] : undefined;
    return f ? `${base}/${f}` : null;
}

/** 测试用：清掉内存缓存 */
export function resetZiCache(): void {
    cache.clear();
    indexPromise = null;
}
