/**
 * 「书」的口径（站内所有统计共用，单一定义）：
 * Work 的 subtype 没写或写 book 的是书；article（文）、poem（诗词）等是单篇，不算书。
 * 网站上说「N 部作品」一律只数书，单篇另列（article／poem 各自的数）。
 * 与 book-index 产物 stats.json 的 work_by_subtype.book、meta.json 的 subtypeStats.book 同口径。
 */
export function isBookWork(w) {
    const st = typeof w?.subtype === 'string' ? w.subtype.trim() : '';
    return st === '' || st === 'book';
}

/**
 * 现代研究著作（subtype=modern_study）：只在库里留一条记录供引用，不是古籍，不进任何古籍统计
 * （作品数、单篇数、subtype 直方图、有文本／有书影）。判定与 book-index schema/work.md〈subtype〉一致。
 */
export const MODERN_SUBTYPE = 'modern_study';
export function isModernStudy(w) {
    return typeof w?.subtype === 'string' && w.subtype.trim() === MODERN_SUBTYPE;
}
