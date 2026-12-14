import LayoutWrapper from '@/components/layout/LayoutWrapper';
import MarkdownPage from '@/components/markdown/MarkdownPage';
import { getMarkdownContent, extractTOC } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';

// 源文本按站规写繁体，title／meta 经 simplifyMetadata 出简体
export const metadata: Metadata = simplifyMetadata({
  title: '路線圖',
  description: '開源古籍項目發展路線圖，瞭解項目的過去、現在和未來。',
});

export default async function RoadmapPage() {
  const { content } = await getMarkdownContent('roadmap_overview');
  const toc = extractTOC(content);

  return (
    <LayoutWrapper convertText>
      <MarkdownPage content={content} toc={toc} />
    </LayoutWrapper>
  );
}
