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
