/**
 * 阅读页全文搜索定位（GUJI-163 / F6 步 4，第一档：跳章＋近似滚动）。
 *
 * 地址：`/read/<id>/<章>?ft=<章>:<起>-<止>&ftq=<查询词>`。起止是章内 Unicode 码点偏移（见 fulltext-offsets.ts），
 * 第一档不用它做精确高亮，只校验形态；定位靠 `ftq`，由阅读页的全文定位插件经阅读器接口 `api.locate({ text })` 找（不再在 DOM 里找文本节点）。
 * `ftq` 是 URL 反射内容：只许当文本用（文本节点显示、字符串比对），不得进 innerHTML。
 */

export interface FtParams {
    chapter: string;
    start: number;
    end: number;
    q: string;
    /** 命中前紧挨着的几个字（`ftc`，取自搜索结果片段）：同一章里有多处同样字句时靠它认出是哪一处；没有为空串 */
    ctx: string;
}

const FT_RE = /^(\d{1,6}):(\d{1,9})-(\d{1,9})$/;
export const FTQ_MAX = 100;
export const FTC_MAX = 8;

export function parseFtParams(search: string): FtParams | null {
    // 链接被转成 HTML 再复制出来时 & 会变成 &amp;（如 ?ft=…&amp;ftq=…）：先还原，免得 ftq／ftc 读不到
    const p = new URLSearchParams(search.replace(/&amp;/g, '&'));
    const ft = p.get('ft');
    if (!ft) return null;
    const m = FT_RE.exec(ft);
    if (!m) return null;
    const start = Number(m[2]);
    const end = Number(m[3]);
    if (end < start) return null;
    // eslint-disable-next-line no-control-regex
    const q = (p.get('ftq') ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, FTQ_MAX);
    // eslint-disable-next-line no-control-regex
    const ctx = Array.from((p.get('ftc') ?? '').replace(/[\u0000-\u001f\u007f\s]/g, '')).slice(-FTC_MAX).join('');
    return { chapter: m[1], start, end, q, ctx };
}

/**
 * 在本章逐字序列里找命中：先找「前文＋查询词」（同章多处时认准那一处），再找查询词本身（多处时取离 `start` 最近的一处）。
 * `variants` 依次是要试的写法（原字、阅读器当前繁简下的写法）。返回命中首字在序列里的下标与字数，找不到为 null。
 */
export function findHitInCells(
    chars: readonly string[],
    ft: Pick<FtParams, 'q' | 'ctx' | 'start'>,
    convert: (s: string) => string = (x) => x,
): { index: number; length: number } | null {
    if (!chars.length || !ft.q) return null;
    const text = chars.join('');
    // 字符串下标 → 格序
    const cellAt: number[] = [];
    chars.forEach((c, i) => { for (let k = 0; k < c.length; k++) cellAt.push(i); });
    const qs = Array.from(new Set([ft.q, convert(ft.q)]));
    const cs = ft.ctx ? Array.from(new Set([ft.ctx, convert(ft.ctx)])) : [];
    for (const q of qs) {
        const qLen = Array.from(q).length;
        for (const c of cs) {
            const at = text.indexOf(c + q);
            if (at >= 0) return { index: cellAt[at + c.length], length: qLen };
        }
    }
    for (const q of qs) {
        let best = -1;
        for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
            const idx = cellAt[at];
            if (best < 0 || Math.abs(idx - ft.start) < Math.abs(best - ft.start)) best = idx;
        }
        if (best >= 0) return { index: best, length: Array.from(q).length };
    }
    return null;
}

/** 从搜索结果片段取命中前紧挨着的几个字（去掉标记、小注符号、省略号、组字式），给阅读页认准是章里哪一处 */
export function snippetContextBefore(snippet: string, max = 6): string {
    const i = snippet.indexOf('<mark>');
    if (i <= 0) return '';
    let before = snippet.slice(0, i)
        .replace(/<\/?mark>/g, '')
        .replace(/&(lt|gt|amp|quot|#39);/g, '');
    const zi = before.lastIndexOf(']');
    if (/:zi\[/.test(before) && zi >= 0) before = before.slice(zi + 1);
    return Array.from(before.replace(/[<>…\s\u3000-\u303f\uff00-\uffef]/g, '')).slice(-max).join('');
}
