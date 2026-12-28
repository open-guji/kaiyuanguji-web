/**
 * 前端线路探测库：一个「通道」（条目数据、图片、某个 API……）有若干条候选线路（主源、Cloudflare 等），
 * 各通道、各线路各自独立记忆，互为备用。
 *
 * 规则：
 *   - order() 给出尝试顺序：已探测可用的在前（往返短的优先）→ 没有结论的按「猜测」排（时区等）→ 已判不可用的排最后，但仍在列表里当备用；
 *   - 判不可用后一直记着（存 localStorage），下次打开页面默认还按这个结论走，同时在后台重新探测，探通了才改回；
 *   - 没有 probeUrl 的线路（如主源）不探测，只有运行中失败（fail）才记不可用，且 downTtlMs 后自动当没有结论，避免主源一次抖动就永远排最后；
 *   - 探测每个通道每次页面加载最多一次，不阻塞任何请求；结果通过 onProbe 回调上报。
 * 调用方：按 order() 依次尝试，成功调 succeed(id)，失败调 fail(id) 再试下一条。
 */
export interface RouteSpec {
    id: string;
    /** 有就探测：GET 这个地址，限时、看往返；没有就不探测 */
    probeUrl?: string;
    /** 首次访问、还没有任何结论时，这条线路是否更可能连得上（按时区等猜）；缺省视为 false */
    guess?: (ctx: { tz: string | null }) => boolean;
}

export interface ChannelOptions {
    name: string;
    routes: RouteSpec[];
    probeTimeoutMs?: number;
    /** 探测往返超过它算「慢」，当不可用 */
    okRttMs?: number;
    /** 没有 probeUrl 的线路失败后多久当没有结论，缺省 10 分钟 */
    downTtlMs?: number;
    onProbe?: (routeId: string, result: 'ok' | 'slow' | 'fail') => void;
}

export interface ChannelEnv {
    storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
    fetch?: (url: string, init?: RequestInit) => Promise<{ ok: boolean }>;
    now?: () => number;
    tz?: string | null;
    /** 不在浏览器里（服务端、测试）时不探测 */
    canProbe?: boolean;
}

interface RouteState { ok: boolean; at: number; rtt?: number }
type State = Record<string, RouteState>;

export const MAINLAND_TZ = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC']);
/** 常用猜测：大陆以外的时区先试境外线路 */
export const guessOutsideMainland = ({ tz }: { tz: string | null }): boolean => !!tz && !MAINLAND_TZ.has(tz);
/** 常用猜测：大陆时区先试境内线路 */
export const guessMainland = ({ tz }: { tz: string | null }): boolean => !tz || MAINLAND_TZ.has(tz);

function defaultStorage(): ChannelEnv['storage'] {
    try { return typeof window === 'undefined' ? null : window.localStorage ?? null; } catch { return null; }
}
function defaultTz(): string | null {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; }
}

export function createChannel(opts: ChannelOptions, env: ChannelEnv = {}) {
    const key = `kyg_route_${opts.name}`;
    const forceKey = `kyg_route_${opts.name}_force`;
    const probeTimeout = opts.probeTimeoutMs ?? 2500;
    const okRtt = opts.okRttMs ?? 1500;
    const downTtl = opts.downTtlMs ?? 600_000;
    const now = env.now ?? Date.now;
    const storage = () => (env.storage !== undefined ? env.storage : defaultStorage());
    const doFetch = env.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
    const canProbe = () => env.canProbe ?? (typeof window !== 'undefined' && typeof fetch !== 'undefined');
    let mem: State | null = null;
    let probed = false;

    function load(): State {
        if (mem) return mem;
        let s: State = {};
        try {
            const raw = storage()?.getItem(key);
            if (raw) {
                const v = JSON.parse(raw) as unknown;
                if (v && typeof v === 'object') s = v as State;
            }
        } catch { /* 读不到当没有 */ }
        mem = s;
        return s;
    }
    function set(id: string, st: RouteState): void {
        const s = load();
        s[id] = st;
        try { storage()?.setItem(key, JSON.stringify(s)); } catch { /* 只记内存 */ }
    }
    function spec(id: string): RouteSpec | undefined { return opts.routes.find((r) => r.id === id); }

    /** 读者手动强制（localStorage kyg_route_<通道>_force = 线路 id）：只把它排第一，其余照旧当备用 */
    function forced(): string | null {
        try {
            const v = storage()?.getItem(forceKey);
            return v && spec(v) ? v : null;
        } catch { return null; }
    }

    /** 某条线路的当前结论：true 可用、false 不可用、null 没有结论 */
    function status(id: string): boolean | null {
        const st = load()[id];
        if (!st) return null;
        if (!st.ok && !spec(id)?.probeUrl && now() - st.at >= downTtl) return null;
        return st.ok;
    }

    /** 尝试顺序（含全部线路，已判不可用的排最后当备用） */
    function order(): string[] {
        const tz = env.tz !== undefined ? env.tz : defaultTz();
        const f = forced();
        const rank = (r: RouteSpec): number => {
            if (r.id === f) return -1;
            const s = status(r.id);
            if (s === true) return 0;
            // 没结论：猜得中排前；没探测也没猜测的（主源这类基线线路）排在猜得中和猜不中之间
            if (s === null) return r.guess ? (r.guess({ tz }) ? 1 : 2) : r.probeUrl ? 2 : 1.5;
            return 3;
        };
        return opts.routes
            .map((r, i) => ({ r, i, k: rank(r), rtt: load()[r.id]?.rtt ?? 0 }))
            .sort((a, b) => a.k - b.k || (a.k === 0 ? a.rtt - b.rtt : 0) || a.i - b.i)
            .map((x) => x.r.id);
    }

    function succeed(id: string, rtt?: number): void {
        const st = load()[id];
        if (st?.ok && !rtt) return;
        set(id, { ok: true, at: now(), rtt });
    }
    function fail(id: string): void {
        if (forced() === id) return;
        set(id, { ok: false, at: now() });
    }

    /** 后台探测所有有 probeUrl 的线路（每个页面加载一次）；不阻塞，出结果就更新结论并回调 */
    function startProbe(): void {
        if (probed || !canProbe()) return;
        probed = true;
        for (const r of opts.routes) {
            if (!r.probeUrl) continue;
            const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctl ? setTimeout(() => ctl.abort(), probeTimeout) : null;
            const t0 = now();
            const sep = r.probeUrl.includes('?') ? '&' : '?';
            Promise.resolve()
                .then(() => doFetch(`${r.probeUrl}${sep}t=${t0}`, { cache: 'no-store', signal: ctl?.signal }))
                .then((res) => {
                    const rtt = now() - t0;
                    const ok = res.ok && rtt <= okRtt;
                    set(r.id, { ok, at: now(), rtt });
                    opts.onProbe?.(r.id, ok ? 'ok' : res.ok ? 'slow' : 'fail');
                })
                .catch(() => {
                    set(r.id, { ok: false, at: now() });
                    opts.onProbe?.(r.id, 'fail');
                })
                .finally(() => { if (timer) clearTimeout(timer); });
        }
    }

    return { order, succeed, fail, status, startProbe, name: opts.name };
}

export type RouteChannel = ReturnType<typeof createChannel>;
