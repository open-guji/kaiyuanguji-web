/**
 * 片段 HTML：`snippet` 是唯一走 innerHTML 的字段。先还原引擎已做的转义、再整体转义，再只放回 `<mark>`／`</mark>`；
 * 正文里的组字式 `:zi[亻爾]` 换成带样式的 span（内容已转义），换行压成空格。
 */
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** 引擎给的 snippet 已经转义过（规范 4.2）：先还原成原文，再统一转义，免得 &lt; 被转两次显示成「&amp;lt;」 */
const unescapeHtml = (s: string) => s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' }[e] ?? _));

export function safeSnippetHtml(snippet: string, ziClass = 'zi'): string {
    return escapeHtml(unescapeHtml(snippet.replace(/\s*\n+\s*/g, ' ')))
        .replace(/&lt;mark&gt;/g, '<mark>')
        .replace(/&lt;\/mark&gt;/g, '</mark>')
        .replace(/:zi\[([^\]<>]{1,40})\]/g, `<span class="${ziClass}" title="組字">$1</span>`);
}
