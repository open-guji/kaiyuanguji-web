/**
 * 条目包的浏览器端读取（docs/book-index-packs.md）：packs-root.json → m/<末2位>.json → pk/<包>.json。
 *
 * 默认不启用：只有构建变量 NEXT_PUBLIC_ENTRY_PACKS_BASE 设了、且这个浏览器探测得到能连上（海外读者）才走包。
 * 取不到（404、网络错、超时、包里没有这个 id）一律返回 null，调用方回到原来的 h1／current/ 路径；
 * 失败后记「不可用」，本次会话后面的请求不再试，下次打开页面重新探测。
 * 探测结果用 data-mirror 同一套信标上报（/_p/m-<ok|slow|fail>.json），统计各地区读者能不能连上 Cloudflare。
 */
import { reportReach } from './data-mirror';
import { createChannel, guessOutsideMainland, type RouteChannel } from './route-channel';

const FORCE_KEY = 'kyg_entry_packs';

export function entryPacksBase(): string | null {
    const v = process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE?.trim();
    return v ? v.replace(/\/$/, '') : null;
}

type Entry = Record<string, unknown>;
interface PacksRoot { root: string; shardKeyLength: number }
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function storage(): Storage | null {
    try { return typeof window === 'undefined' ? null : window.localStorage ?? null; } catch { return null; }
}

export interface PacksClientOptions {
    base: string;
    fetch?: FetchLike;
    timeoutMs?: number;
    /** 指针与分片的内存缓存时长，毫秒；缺省 60 秒 */
    ttlMs?: number;
    now?: () => number;
    maxPacks?: number;
}

/** 与浏览器状态无关的读取器（可单测）：只管指针、分片、包三级取数与缓存 */
export function createPacksClient(opts: PacksClientOptions) {
    const doFetch: FetchLike = opts.fetch ?? ((u, i) => fetch(u, i));
    const now = opts.now ?? Date.now;
    const ttl = opts.ttlMs ?? 60_000;
    const timeoutMs = opts.timeoutMs ?? 6_000;
    const maxPacks = opts.maxPacks ?? 20;
    const base = opts.base.replace(/\/$/, '');
    let pointer: { at: number; p: Promise<PacksRoot> } | null = null;
    const shards = new Map<string, { at: number; p: Promise<Record<string, string>> }>();
    const packs = new Map<string, Promise<Record<string, Entry>>>();

    async function getJson<T>(url: string): Promise<T> {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
        try {
            const res = await doFetch(url, { signal: ctl?.signal });
            if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
            return (await res.json()) as T;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** 取一条；这个 id 不在包里（分片里没有）返回 null；网络错、404、超时抛错 */
    async function get(id: string): Promise<Entry | null> {
        const t = now();
        if (!pointer || t - pointer.at >= ttl) {
            const cur = { at: t, p: getJson<PacksRoot>(`${base}/packs-root.json`) };
            pointer = cur;
            cur.p.catch(() => { if (pointer === cur) pointer = null; });
        }
        const root = await pointer.p;
        const key = id.slice(-root.shardKeyLength);
        let sh = shards.get(key);
        if (!sh || t - sh.at >= ttl) {
            const cur = { at: t, p: getJson<Record<string, string>>(`${base}/m/${key}.json`) };
            sh = cur;
            shards.set(key, cur);
            cur.p.catch(() => { if (shards.get(key) === cur) shards.delete(key); });
        }
        const name = (await sh.p)[id];
        if (!name) return null;
        let pk = packs.get(name);
        if (!pk) {
            pk = getJson<Record<string, Entry>>(`${base}/pk/${name}.json`);
            packs.set(name, pk);
            pk.catch(() => packs.delete(name));
            if (packs.size > maxPacks) packs.delete(packs.keys().next().value as string);
        }
        return (await pk)[id] ?? null;
    }
    return { get };
}

// ---- 浏览器状态：要不要用包（线路选择交给 route-channel：条目包 cf 与原路径 origin 互为备用） ----
let client: ReturnType<typeof createPacksClient> | null = null;
let channel: RouteChannel | null = null;

function packsChannel(base: string): RouteChannel {
    if (!channel) {
        channel = createChannel({
            name: 'entry',
            routes: [
                { id: 'packs', probeUrl: `${base}/packs-root.json`, guess: guessOutsideMainland },
                { id: 'origin' },
            ],
            onProbe: (id, r) => { if (id === 'packs') reportReach(r); },
        });
    }
    return channel;
}

/** 这个浏览器现在要不要先走条目包（没设 NEXT_PUBLIC_ENTRY_PACKS_BASE 恒为 false） */
export function preferPacks(): boolean {
    const base = entryPacksBase();
    if (!base || typeof window === 'undefined') return false;
    try {
        const forced = storage()?.getItem(FORCE_KEY);
        if (forced === 'on') return true;
        if (forced === 'off') return false;
    } catch { /* 取不到 localStorage 就按自动判断 */ }
    const ch = packsChannel(base);
    if (process.env.NODE_ENV !== 'test') ch.startProbe();
    return ch.order()[0] === 'packs';
}

/**
 * 取一条条目：用包取到就返回；不用包、取不到、包里没有一律返回 undefined（调用方走原路径）。
 * 取数出错会把包线路记成不可用（持久），下次打开页面后台重新探测，探通了才改回。
 */
export async function fetchEntryFromPacks(id: string): Promise<Entry | undefined> {
    const base = entryPacksBase();
    if (!base || !preferPacks()) return undefined;
    if (!client) client = createPacksClient({ base });
    try {
        const e = (await client.get(id)) ?? undefined;
        packsChannel(base).succeed('packs');
        return e;
    } catch {
        let forced = false;
        try { forced = storage()?.getItem(FORCE_KEY) === 'on'; } catch { /* 取不到当没强制 */ }
        if (!forced) packsChannel(base).fail('packs');
        return undefined;
    }
}
