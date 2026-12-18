/**
 * 海外数据镜像（Cloudflare R2，域名见 config/hosts.json 的 dataMirror）。
 *
 * 为什么：数据站（EdgeOne 全球区）海外节点回源 COS 上海，三到五成未命中会 522（docs/数据站522-排查与对策.md）；
 * 同时数据站每次请求都占 EdgeOne 套餐的请求次数。镜像里放着与 COS 相同路径的 `latest.json`、`h1/**`、`current/**`
 * （发布时由 ops／sync-to-r2 双写，指针最后写），R2 出口免费、经 Cloudflare 缓存。
 *
 * 谁用镜像：只有**浏览器端、判断为大陆以外**的读者，且只对镜像里有的路径，且失败／404 时回主源（fetch-retry.ts）。
 * 大陆读者（时区是中国大陆）完全不变——国内走数据站＋COS 上海一直正常。服务端渲染（海外函数）见 server/item-data.ts。
 *
 * 开关：构建变量 NEXT_PUBLIC_DATA_MIRROR=0 整体关；读者侧 localStorage['kyg_data_mirror'] = 'on'|'off' 强制。
 */
import { DATA_ORIGIN, DATA_MIRROR_ORIGIN } from './hosts';

/** 镜像里有的路径（其余如 iiif/、v/、proof/ 一律只走主源） */
const MIRRORED = /^\/(latest\.json$|h1\/|current\/)/;

/** 大陆时区：这些读者走主源；港澳台与其他地区走镜像 */
const MAINLAND_TZ = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC']);

export function isMirrorEnabled(): boolean {
    return process.env.NEXT_PUBLIC_DATA_MIRROR !== '0';
}

let override: boolean | null = null;
/** 测试用：强制开关；传 null 恢复自动判断 */
export function setMirrorOverride(v: boolean | null): void {
    override = v;
}

/** 这个浏览器要不要先走镜像 */
export function preferMirror(): boolean {
    if (override !== null) return override;
    if (!isMirrorEnabled() || typeof window === 'undefined') return false;
    try {
        const forced = window.localStorage?.getItem('kyg_data_mirror');
        if (forced === 'on') return true;
        if (forced === 'off') return false;
    } catch { /* 隐私模式取不到 localStorage，按自动判断 */ }
    try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        // 取不到时区：保守走主源（原行为）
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
