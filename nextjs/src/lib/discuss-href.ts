// 讨论区书内页的地址（/discuss?book=&vol=）。单独成文件、不引别的模块：阅读页、对话框、服务端跳转页都要用它，不能拖进 lib/proofing 那一串。
const ALL_VOL = '_all'; // ＝lib/proofing 的合审特殊册名：讨论区缺省就是全部册，不写进地址

/** 这本书（这一册）的文本讨论；`u`＝字格永久编号，载入后滚到那一格 */
export function discussHref(book: string, vol?: string, opts: { u?: string | number } = {}): string {
    const p = new URLSearchParams();
    p.set('book', book);
    if (vol && vol !== ALL_VOL) p.set('vol', vol);
    const u = Number(opts.u);
    if (Number.isInteger(u) && u > 0) p.set('u', String(u));
    return `/discuss?${p.toString()}`;
}
