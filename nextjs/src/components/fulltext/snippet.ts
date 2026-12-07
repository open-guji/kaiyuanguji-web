/**
 * 片段 HTML：`snippet` 是唯一走 innerHTML 的字段。先还原引擎已做的转义、再整体转义，再只放回 `<mark>`／`</mark>`；
 * 正文里的双行小注 `<…>` 换成小字注文 span（和阅读页小注一样，字号 0.8），片段从注中间截断时首尾也补齐；
 * 组字式 `:zi[亻爾]` 换成带样式的 span（内容已转义），换行压成空格。
 */
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** 引擎给的 snippet 已经转义过（规范 4.2）：先还原成原文，再统一转义，免得 &lt; 被转两次显示成「&amp;lt;」 */
const unescapeHtml = (s: string) => s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' }[e] ?? _));

const TOKEN = /&lt;mark&gt;|&lt;\/mark&gt;|&lt;|&gt;/g;

/**
 * 转义后的串里：`&lt;mark&gt;`／`&lt;/mark&gt;` 是命中标记，其余 `&lt;`／`&gt;` 是小注起止。
 * 输出保证标签正确嵌套（mark 总在注 span 里面，跨注边界时先关再开）。
 */
function markupNotes(escaped: string, noteClass: string): string {
    const toks = escaped.match(TOKEN) ?? [];
    const firstNote = toks.find((t) => t === '&lt;' || t === '&gt;');
    let inNote = firstNote === '&gt;'; // 片段从注中间开始：开头那段算注
    let inMark = false;
    const open = `<span class="${noteClass}">`;
    let out = inNote ? open : '';
    let last = 0;
    for (const m of escaped.matchAll(TOKEN)) {
        out += escaped.slice(last, m.index);
        last = m.index! + m[0].length;
        const t = m[0];
        if (t === '&lt;mark&gt;') { if (!inMark) out += '<mark>'; inMark = true; continue; }
        if (t === '&lt;/mark&gt;') { if (inMark) out += '</mark>'; inMark = false; continue; }
        const wantNote = t === '&lt;';
        if (wantNote === inNote) continue; // 多余的起止符：吞掉
        if (inMark) out += '</mark>';
        out += wantNote ? open : '</span>';
        if (inMark) out += '<mark>';
        inNote = wantNote;
    }
    out += escaped.slice(last);
    if (inMark) out += '</mark>';
    if (inNote) out += '</span>'; // 片段在注中间截断：补上收尾
    return out;
}

export function safeSnippetHtml(snippet: string, ziClass = 'zi', noteClass = 'note'): string {
    return markupNotes(escapeHtml(unescapeHtml(snippet.replace(/\s*\n+\s*/g, ' '))), noteClass)
        .replace(/:zi\[([^\]<>]{1,40})\]/g, `<span class="${ziClass}" title="組字">$1</span>`);
}
