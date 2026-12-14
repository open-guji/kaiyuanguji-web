import LayoutWrapper from '@/components/layout/LayoutWrapper';
import MarkdownPage from '@/components/markdown/MarkdownPage';
import { getMarkdownContent, extractTOC } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';

// 源文本按站规写繁体，title／meta 经 simplifyMetadata 出简体
export const metadata: Metadata = simplifyMetadata({
  title: '古籍整理平臺',
  description: '基於 VS Code 的一站式古籍數字化整理平臺，覆蓋從資源採集到排版發佈的完整流程。',
});

export default async function AssistantPage() {
  const { content } = await getMarkdownContent('assistant');
  const toc = extractTOC(content);

  return (
    <LayoutWrapper convertText>
      <MarkdownPage content={content} toc={toc} />
    </LayoutWrapper>
  );
}
