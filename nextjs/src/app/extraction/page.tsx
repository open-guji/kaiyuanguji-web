import MarkdownPageContent from '@/components/markdown/MarkdownPageContent';
import { getMarkdownContent } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';
// 页面文字与 frontmatter 按站规写繁体，title／meta 经 simplifyMetadata 出简体

export async function generateMetadata(): Promise<Metadata> {
    const filename = 'extraction';
    try {
        const { frontmatter } = await getMarkdownContent(filename);
        return simplifyMetadata({
            title: frontmatter.title || '信息提取',
            description: frontmatter.description || 'OCR 與版面分析技術',
        });
    } catch {
        return simplifyMetadata({ title: '信息提取' });
    }
}

export default function ExtractionPage() {
    return <MarkdownPageContent filename="extraction.md" />;
}
