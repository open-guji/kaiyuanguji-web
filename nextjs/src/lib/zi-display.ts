/**
 * 汉字能不能在本站显示：能显示就照常显示字，显示不出来（会变成方框「豆腐块」）的就改显示码位 U+XXXXX。
 *
 * 判据是**字体栈声明覆盖的区段**，不是在浏览器里探测（没有可靠的 API）：
 *   - 基本区 U+4E00–9FFF 由系统字体兜底（末尾 U+9FA6–9FFF 另有网络字体）；
 *   - 其余照 `app/zi-fonts.css` 各块的 `unicode-range`（Jigmo 2025.9.12 实有字形的码位，GUJI-721），表在 `zi-coverage.generated.ts`，
 *     两者都由 `scripts/zi-fonts.mjs gen` 生成，`__tests__/zi-display.test.ts` 对账。
 *     Jigmo 覆盖到 Unicode 17（扩 J），只缺扩 D 的 U+2B81E；私用区、Unicode 18 以后新增的字显示码位。
 * 长远的字体方案见仓库 `docs/扩展区与未收字显示-设计.md`。
 */
import { ZI_FONT_RANGES } from './zi-coverage.generated';

const BASIC: readonly [number, number] = [0x4e00, 0x9fff];

/** 本站字体能显示的汉字码位区段（闭区间），按起点排好、相邻的已合并 */
export const SHOWABLE_RANGES: ReadonlyArray<readonly [number, number]> = (() => {
    const out: [number, number][] = [];
    for (const r of [...ZI_FONT_RANGES, BASIC].sort((x, y) => x[0] - y[0])) {
        const last = out[out.length - 1];
        if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
        else out.push([r[0], r[1]]);
    }
    return out;
})();

/** 汉字（含各扩展区、兼容区）与私用区的码位段：落在这里、又不在 SHOWABLE_RANGES 里的，就是显示不出来的 */
const HAN_OR_PUA: ReadonlyArray<readonly [number, number]> = [
    [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xe000, 0xf8ff], [0xf900, 0xfaff],
    [0x20000, 0x2ffff], [0x30000, 0x3ffff], [0xf0000, 0x10ffff],   // 第 2、3 平面整个算汉字：以后新增的扩展区先显示码位
];

const inRanges = (o: number, rs: ReadonlyArray<readonly [number, number]>) => rs.some(([a, b]) => o >= a && o <= b);

/** 这个字（一个码点）本站能不能显示。非汉字（标点、拉丁字母、□ 等）一律算能显示 */
export function canShow(c: string): boolean {
    const o = c.codePointAt(0);
    if (o === undefined || [...c].length !== 1) return true;
    return !inRanges(o, HAN_OR_PUA) || inRanges(o, SHOWABLE_RANGES);
}

/** 码位标签：「U+2B735」 */
export function cpLabel(c: string): string {
    const o = c.codePointAt(0) ?? 0;
    return `U+${o.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** 显示用的字：能显示就是字本身，否则是码位标签 */
export function shownZi(c: string): string {
    return canShow(c) ? c : cpLabel(c);
}

// ---- 第 16 平面私用码（我们自己的字）：草稿区／正式区（GM4 PUA 流程，sheldon 11-30）----
// 码位即身份：草稿区 U+10C000–10FFFD，正式区 U+100000–10BFFF。字体未加载前，显示「最近字＋虚框」。

/** 第 16 平面私用码属于哪个区；不是我们的码返回 null（外来私用码仍走码位标签） */
export function puaZone(c: string): 'draft' | 'formal' | null {
    const o = c.codePointAt(0);
    if (o === undefined || [...c].length !== 1) return null;
    if (o >= 0x10c000 && o <= 0x10fffd) return 'draft';
    if (o >= 0x100000 && o <= 0x10bfff) return 'formal';
    return null;
}

export interface PuaShown {
    zone: 'draft' | 'formal';
    /** 框里显示什么：最近字（near_c）；没有就用 IDS（zi）；再没有就 □ */
    text: string;
    /** text 来源：near＝最近字，ids＝组字式，none＝什么都没有 */
    from: 'near' | 'ids' | 'none';
    /** 悬停说明 */
    title: string;
}

/**
 * 私用码字的显示：c 是第 16 平面私用码时，读 near_c（book-text 格里的最近字键，对应 hanzi 登记册 near 列，CV3 12-05 终定；组件参数仍叫 near），缺则读 ids（zi 的 IDS），再缺显示 □。
 * 不是我们的码返回 null。
 */
export function puaShown(c: string, near?: string, ids?: string): PuaShown | null {
    const zone = puaZone(c);
    if (!zone) return null;
    const label = zone === 'draft' ? '草稿字' : '待加载字形的登记字';
    const n = near && [...near].length === 1 ? near : '';
    if (n) return { zone, text: n, from: 'near', title: `${label} ${cpLabel(c)}，暂以最近字「${n}」显示` };
    if (ids) return { zone, text: ids, from: 'ids', title: `${label} ${cpLabel(c)}，组字式 ${ids}` };
    return { zone, text: '□', from: 'none', title: `${label} ${cpLabel(c)}` };
}
