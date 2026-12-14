/**
 * 私用區碼位與未收字編號 zid。
 *
 * 2026-12-13 Sheldon 定：Unicode 未收字用本項目編號 zid（open-hanzi-id，從 1 起、只增不回收）當身份，
 * 私用區碼位只是字體的輸出編碼。basic 字體 open-hanzi-basic 按 U+100000 + zid − 1 排（只收草稿、已審定的）。
 * 別家的私用碼（項目組字表的第 15 平面碼等）不當字頭，只當別名指回它的 IDS 與正字。
 */

/** basic 字體的起點與終點（第 16 平面） */
export const BASIC_BASE = 0x100000;
export const BASIC_LAST = 0x10fffd;

/** 任何私用區碼位 */
export function isPrivateUse(cp: number): boolean {
    return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd) || (cp >= 0x100000 && cp <= 0x10fffd);
}

/** basic 字體碼位 → zid；不在第 16 平面返回 null */
export function basicZid(cp: number): number | null {
    return cp >= BASIC_BASE && cp <= BASIC_LAST ? cp - BASIC_BASE + 1 : null;
}

/** zid → basic 字體碼位 */
export function basicPua(zid: number): number {
    return BASIC_BASE + zid - 1;
}

/** 別家的私用碼：私用區裏、又不是 basic 字體的碼 */
export function isForeignPua(cp: number): boolean {
    return isPrivateUse(cp) && basicZid(cp) === null;
}

/** 外來碼的來源名（別名表裏的 src） */
export function foreignSourceName(src: string): string {
    return src === 'local:zibiao' ? '項目組字表' : src;
}

const IDC = /^[⿰-⿿㇯]/;

/** 查字框的輸入像不像 IDS（以表意文字描述字符開頭） */
export function looksLikeIds(v: string): boolean {
    return IDC.test(v.trim());
}
