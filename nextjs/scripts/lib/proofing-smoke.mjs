/**
 * proofing-smoke.mjs — 精校页读者侧冒烟（GUJI-730 P0-2，1.0 发布标准 G3c）
 *
 * 发布之后从读者那一侧看一遍：proof/index.json 里每个有待审格的章，网站 /api/pending 都取得到（待审格由条目现拼，没有 rev）。
 * 不再查图（2026-12-04 Sheldon 定：不用单格图了，精校页用整页图＋坐标截取；图的存在与否由 iiif-cord-check 管）。
 *
 * 连网的部分由调用方注入（单测用假的 fetch）；只出计数和文件名，不出票的内容。
 */

/**
 * @param base  数据域名根（config/hosts.json 的 data；staging 再加 /staging）：读 proof/index.json
 * @param site  网站根：读 /api/pending?book=&vol=（条目现拼的待审格）
 * @param fetchFn  (url, {method}) → {ok, status}
 * @param only  可选 (entry{book,chap}) → boolean；给了就只把所指章节的问题算失败，别的章节有问题进 warnings，不算失败
 * @returns {{lists: number, problems: string[], warnings: string[]}}
 */
export async function runProofingSmoke({ base, site, fetchFn, concurrency = 8, only = null }) {
    const problems = [];
    const warnings = [];
    const idxRes = await fetchFn(`${base}/proof/index.json`, { method: 'GET' });
    if (!idxRes.ok) return { lists: 0, problems: [`proof/index.json ${idxRes.status}`], warnings };
    const idx = await idxRes.json();
    let lists = 0;
    // /api/pending 由条目现拼（每次查中心库），一章一章串行取整册检查会超时（11-26 起被取消过）：按 concurrency 并发取，结果仍按章序合并。
    const chaps = [];
    for (const [book, cs] of Object.entries(idx.books || {})) {
        for (const [chap, meta] of Object.entries(cs)) {
            if (meta?.n) chaps.push({ book, chap });       // 空章（全审完）不用看
        }
    }
    const statuses = new Array(chaps.length);
    for (let i = 0; i < chaps.length; i += concurrency) {
        await Promise.all(chaps.slice(i, i + concurrency).map(async ({ book, chap }, j) => {
            statuses[i + j] = await fetchFn(`${site}/api/pending?${new URLSearchParams({ book, vol: chap })}`, { method: 'GET' }).catch(() => ({ ok: false, status: 'ERR' }));
        }));
    }
    for (const [k, { book, chap }] of chaps.entries()) {
        const r = statuses[k];
        if (r.ok) { lists++; continue; }
        ((!only || only({ book, chap })) ? problems : warnings).push(`${book}/${chap} 待审格 ${r.status}`);
    }
    return { lists, problems, warnings };
}
