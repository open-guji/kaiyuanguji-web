/**
 * 海外数据镜像（Cloudflare R2，域名见 config/hosts.json 的 dataMirror）。
 *
 * 为什么：数据站（EdgeOne 全球区）海外节点回源 COS 上海，三到五成未命中会 522（docs/数据站522-排查与对策.md）；
 * 同时数据站每次请求都占 EdgeOne 套餐的请求次数。镜像里放着与 COS 相同路径的 `latest.json`、`h1/**`、`current/**`
 * （发布时由 ops／sync-to-r2 双写，指针最后写），R2 出口免费、经 Cloudflare 缓存。
 *
 * 谁用镜像：浏览器端**探测得到能连上**的读者（见 preferMirror 的说明，不看地区），且只对镜像里有的路径，失败／404 时回主源（fetch-retry.ts）。
 * 服务端渲染（海外函数）见 server/item-data.ts。
 *
 * 开关：构建变量 NEXT_PUBLIC_DATA_MIRROR=0 整体关；读者侧 localStorage['kyg_data_mirror'] = 'on'|'off' 强制。
 */
import { DATA_ORIGIN, DATA_MIRROR_ORIGIN } from './hosts';
import { shouldTrack } from './analytics';

/** 镜像里有的路径（其余如 iiif/、v/、proof/ 一律只走主源） */
const MIRRORED = /^\/(latest\.json$|h1\/|current\/)/;

/** 首次访问、探测还没出结果时的猜测：大陆时区先走主源，港澳台与其他地区先走镜像 */
const MAINLAND_TZ = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC']);

export function isMirrorEnabled(): boolean {
    return process.env.NEXT_PUBLIC_DATA_MIRROR !== '0';
}

let override: boolean | null = null;
/** 测试用：强制开关；传 null 恢复自动判断 */
export function setMirrorOverride(v: boolean | null): void {
    override = v;
}

/**
 * 能不能连上镜像，靠「每次打开页面探测一次」判断，不看时区：
 *   - 探测：GET 镜像的 /__ping（Worker 直接回 204，不碰 COS），限时 PROBE_TIMEOUT_MS；
 *     成功且往返不超过 PROBE_OK_RTT_MS 就记「可用」，否则记「不可用」。结果存 localStorage，之后的请求一直用这个结论；
 *   - 探测没出结果前：用上次存的结论；没有存过（首次访问）就按时区猜——大陆以外先走镜像、大陆先走主源，探测一出结果立刻改；
 *   - 用着用着连不上（fetch-retry 里镜像网络错、5xx、超时）：reportMirrorFailure 立刻改记「不可用」，改走主源，下次打开页面再探测、能连就切回。
 * 大陆读者若能连上 Cloudflare 也会走镜像；连不上的读者只多一次 2.5 秒内就放弃的探测，不影响取数。
 */
const STATE_KEY = 'kyg_data_mirror_state';
const PROBE_TIMEOUT_MS = 2500;
const PROBE_OK_RTT_MS = 1500;
let memState: boolean | null = null;
let probeStarted = false;

function storage(): Storage | null {
    try { return typeof window === 'undefined' ? null : window.localStorage ?? null; } catch { return null; }
}

function saveState(ok: boolean): void {
    memState = ok;
    try { storage()?.setItem(STATE_KEY, JSON.stringify({ ok, at: Date.now() })); } catch { /* 存不了就只记内存 */ }
}

function loadState(): boolean | null {
    try {
        const raw = storage()?.getItem(STATE_KEY);
        if (!raw) return null;
        const v = JSON.parse(raw) as { ok?: unknown };
        return typeof v.ok === 'boolean' ? v.ok : null;
    } catch { return null; }
}

/** 每个页面加载探测一次（第一次用到 preferMirror 时自动开始），不阻塞任何请求 */
export function startMirrorProbe(): void {
    if (probeStarted || typeof window === 'undefined' || typeof fetch === 'undefined') return;
    probeStarted = true;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), PROBE_TIMEOUT_MS) : null;
    const t0 = Date.now();
    fetch(`${DATA_MIRROR_ORIGIN}/__ping?t=${t0}`, { cache: 'no-store', signal: ctl?.signal })
        .then((res) => {
            const rtt = Date.now() - t0;
            const ok = res.ok && rtt <= PROBE_OK_RTT_MS;
            saveState(ok);
            reportReach(ok ? 'ok' : res.ok ? 'slow' : 'fail');
        })
        .catch(() => { saveState(false); reportReach('fail'); })
        .finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * 连通性上报（只为统计「哪些地区的读者连得上镜像」）：探测出结果后，每个浏览器每 7 天最多一次、且只抽 10% 的页面打开（12-19 前是 12 小时一次、不抽样），
 * 向数据站取一个固定的小文件 `/_p/m-<ok|slow|fail>.json`（不带任何参数、不带 cookie）。
 * 请求打到 EdgeOne 数据站——所有读者都连得上（连不上镜像的也连得上），用 EdgeOne 分析按「URL × 省份」统计
 * （ops/edgeone_geo.py），不经云函数、不进 COS（文件在边缘长缓存）。不记 IP 以外的任何东西，遵守 DNT／GPC（analytics.shouldTrack）。
 */
const REPORT_KEY = 'kyg_mirror_reach_at';
const REPORT_EVERY_MS = 7 * 24 * 3600_000;
/** 抽样率：12-19 实测这个信标每天约 46 万次请求（占 EdgeOne 数据区请求的 1/9，套餐按请求次数计），统计地区占比不需要全量。 */
export const REPORT_SAMPLE_RATE = 0.1;
/** 这个浏览器这次要不要参与连通性统计（可统计、7 天内没报过、抽中）；抽中就占名额 */
function takeReachSlot(): boolean {
    if (process.env.NODE_ENV === 'test' || typeof window === 'undefined' || typeof fetch === 'undefined') return false;
    try {
        if (!shouldTrack(window.location.pathname, navigator)) return false;
        const st = storage();
        const last = Number(st?.getItem(REPORT_KEY) || 0);
        if (last && Date.now() - last < REPORT_EVERY_MS) return false;
        if (Math.random() >= REPORT_SAMPLE_RATE) return false;
        st?.setItem(REPORT_KEY, String(Date.now()));
        return true;
    } catch { return false; }
}

function sendReach(kind: 'ok' | 'slow' | 'fail'): void {
    try {
        void fetch(`${DATA_ORIGIN}/_p/m-${kind}.json`, { mode: 'no-cors', credentials: 'omit', keepalive: true }).catch(() => {});
    } catch { /* 统计失败不影响页面 */ }
}

export function reportReach(kind: 'ok' | 'slow' | 'fail'): void {
    if (takeReachSlot()) sendReach(kind);
}

/**
 * 镜像停用（NEXT_PUBLIC_DATA_MIRROR=0）期间的连通性统计：先抽样、再探测，只有抽中的浏览器（约 10%、7 天一次）才请求镜像的 /__ping，
 * 取数完全不走镜像。结果照旧报到 /_p/m-<ok|slow|fail>.json，用来判断各地区读者连不连得上 Cloudflare。
 */
let surveyStarted = false;
export function surveyReach(): void {
    if (surveyStarted || typeof window === 'undefined' || typeof fetch === 'undefined') return;
    surveyStarted = true;
    if (!takeReachSlot()) return;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), PROBE_TIMEOUT_MS) : null;
    const t0 = Date.now();
    fetch(`${DATA_MIRROR_ORIGIN}/__ping?t=${t0}`, { cache: 'no-store', signal: ctl?.signal })
        .then((res) => sendReach(res.ok && Date.now() - t0 <= PROBE_OK_RTT_MS ? 'ok' : res.ok ? 'slow' : 'fail'))
        .catch(() => sendReach('fail'))
        .finally(() => { if (timer) clearTimeout(timer); });
}

/** 镜像请求失败（网络错、5xx、超时）：改走主源，下次打开页面再探测 */
export function reportMirrorFailure(): void {
    if (override !== null) return;
    saveState(false);
}

/** 这个浏览器现在要不要先走镜像 */
export function preferMirror(): boolean {
    if (override !== null) return override;
    if (!isMirrorEnabled()) {
        // 镜像停用期间只保留连通性统计，不走镜像取数
        if (override === null) surveyReach();
        return false;
    }
    if (typeof window === 'undefined') return false;
    try {
        const forced = storage()?.getItem('kyg_data_mirror');
        if (forced === 'on') return true;
        if (forced === 'off') return false;
    } catch { /* 隐私模式取不到 localStorage，按自动判断 */ }
    if (process.env.NODE_ENV !== 'test') startMirrorProbe();
    if (memState === null) memState = loadState();
    if (memState !== null) return memState;
    // 首次访问、探测还没出结果：按时区猜
    try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return !!tz && !MAINLAND_TZ.has(tz);
    } catch {
        return false;
    }
}

/** 主源地址 → 镜像地址；不在镜像范围（别的域名、测试站 /staging、镜像里没有的路径）返回 null */
export function mirrorUrlFor(url: string): string | null {
    if (!url.startsWith(`${DATA_ORIGIN}/`)) return null;
    const rest = url.slice(DATA_ORIGIN.length);
    return MIRRORED.test(rest) ? DATA_MIRROR_ORIGIN + rest : null;
}

/**
 * 页面 <head> 里是否有这个地址的 `<link rel="preload">`（服务端渲染时按主源地址写的，阅读页的对读数据与目录就是）。
 * 有的话浏览器已经在下、或已下完，这一个请求应当照原地址发给主源去接那份 preload，而不是改道镜像再下一遍
 * （12-21 实测：preload 指向主源、取数改走镜像，约 700KB 白下一份，还要多等一轮）。
 */
export function isPreloaded(url: string): boolean {
    if (typeof document === 'undefined') return false;
    try {
        const links = document.head?.querySelectorAll('link[rel="preload"]') ?? [];
        for (let i = 0; i < links.length; i++) {
            if ((links[i] as HTMLLinkElement).href === url) return true;
        }
    } catch { /* 取不到当没有 */ }
    return false;
}
