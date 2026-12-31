import { groupFixes, parsePublicFixes, type FixGroup } from '@/lib/fixes';
import { volKey } from '@/lib/discuss';

export interface VolOpinions { vol: string; groups: FixGroup[] }

/**
 * 整书的读者意见清单 → 按册分好的意见组（只列有意见的册，册号升序）。
 * 清单里同一册可能有几种写法（'1'、'01'）：按册号并成一份，取条目多的那种写法作代表；
 * 两种写法下可能各存了同一条（同人同时间同内容），按整条内容去重。
 * `merged` 是并过的清单（volumes／threads 都已按代表写法归并），可直接交给 ReaderOpinions 的 preloaded。
 */
export function splitByVol(raw: unknown): { vols: VolOpinions[]; merged: unknown } {
    const o = raw as { volumes?: Record<string, unknown[]>; threads?: Record<string, Record<string, unknown>> } | null;
    const byNo = new Map<string, string[]>();
    for (const k of Object.keys(o?.volumes ?? {})) byNo.set(volKey(k), [...(byNo.get(volKey(k)) ?? []), k]);
    const volumes: Record<string, unknown[]> = {};
    const threads: Record<string, Record<string, unknown>> = {};
    for (const keys of byNo.values()) {
        const canon = [...keys].sort((x, y) => (o!.volumes![y]?.length ?? 0) - (o!.volumes![x]?.length ?? 0))[0];
        const seen = new Set<string>();
        volumes[canon] = keys.flatMap((k) => (Array.isArray(o!.volumes![k]) ? o!.volumes![k] : [])).filter((it) => { const id = JSON.stringify(it); return seen.has(id) ? false : (seen.add(id), true); });
        threads[canon] = Object.assign({}, ...keys.map((k) => o?.threads?.[k] ?? {}));
    }
    const merged = { ...(o as object), volumes, threads };
    const vols = Object.keys(volumes).map((vol) => ({ vol, groups: groupFixes(parsePublicFixes(merged, vol)) }))
        .filter((x) => x.groups.length > 0).sort((x, y) => x.vol.localeCompare(y.vol, undefined, { numeric: true }));
    return { vols, merged };
}
