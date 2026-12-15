/**
 * 私用區碼位與未收字編號 zid。
 *
 * 2026-12-13 Sheldon 定：Unicode 未收字用本項目編號 zid（open-hanzi-id，從 1 起、只增不回收）當身份，
 * 私用區碼位只是字體的輸出編碼。basic 字體 open-hanzi-basic 按「基址 + zid − 1」排，基址隨數據走
 * （導出索引 `basic.base`，見 lib/zi/data.ts）；2026-12-15 起從 A 區（第 15 平面 U+F0000）起，
 * 與項目組字表自己的私用碼同號段，所以**不能按碼位段判斷「外來碼」**：任何私用區碼位都先查別名表
 * （字表碼），同時看它在 basic 字體裏對應哪個 zid。
 */

/** 索引沒給基址時（舊數據）用的基址：2026-12-13 的第 16 平面 */
export const LEGACY_BASIC_BASE = 0x100000;

/** 任何私用區碼位 */
export function isPrivateUse(cp: number): boolean {
    return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd) || (cp >= 0x100000 && cp <= 0x10fffd);
}

/** basic 字體碼位 → zid；不在 [基址, 基址 + 總數) 返回 null */
export function basicZid(cp: number, base: number, count: number): number | null {
    const n = cp - base + 1;
    return n >= 1 && n <= count ? n : null;
}

/** zid → basic 字體碼位 */
export function basicPua(zid: number, base: number): number {
    return base + zid - 1;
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
