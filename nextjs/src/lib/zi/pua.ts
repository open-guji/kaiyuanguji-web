/**
 * 私用区码位与未收字编号 zid。
 *
 * 2026-12-13 Sheldon 定：Unicode 未收字用本项目编号 zid（open-hanzi-id，从 1 起、只增不回收）当身份，
 * 私用区码位只是字体的输出编码。basic 字体 open-hanzi-basic 按 U+100000 + zid − 1 排（只收草稿、已审定的）。
 * 别家的私用码（项目组字表的第 15 平面码等）不当字头，只当别名指回它的 IDS 与正字。
 */

/** basic 字体的起点与终点（第 16 平面） */
export const BASIC_BASE = 0x100000;
export const BASIC_LAST = 0x10fffd;

/** 任何私用区码位 */
export function isPrivateUse(cp: number): boolean {
    return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd) || (cp >= 0x100000 && cp <= 0x10fffd);
}

/** basic 字体码位 → zid；不在第 16 平面返回 null */
export function basicZid(cp: number): number | null {
    return cp >= BASIC_BASE && cp <= BASIC_LAST ? cp - BASIC_BASE + 1 : null;
}

/** zid → basic 字体码位 */
export function basicPua(zid: number): number {
    return BASIC_BASE + zid - 1;
}

/** 别家的私用码：私用区里、又不是 basic 字体的码 */
export function isForeignPua(cp: number): boolean {
    return isPrivateUse(cp) && basicZid(cp) === null;
}

/** 外来码的来源名（别名表里的 src） */
export function foreignSourceName(src: string): string {
    return src === 'local:zibiao' ? '项目组字表' : src;
}

const IDC = /^[⿰-⿿㇯]/;

/** 查字框的输入像不像 IDS（以表意文字描述字符开头） */
export function looksLikeIds(v: string): boolean {
    return IDC.test(v.trim());
}
