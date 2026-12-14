import MarkdownPageContent from '@/components/markdown/MarkdownPageContent';
import { getMarkdownContent } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';
// 页面文字与 frontmatter 按站规写繁体，title／meta 经 simplifyMetadata 出简体

export async function generateMetadata(): Promise<Metadata> {
    const filename = 'toolkit';
    try {
        const { frontmatter } = await getMarkdownContent(filename);
        return simplifyMetadata({
            title: frontmatter.title || '數字化工具箱',
            description: frontmatter.description || '古籍數字化輔助工具',
        });
    } catch {
        return simplifyMetadata({ title: '數字化工具箱' });
    }
}

export default function ToolkitPage() {
    return <MarkdownPageContent filename="toolkit.md" />;
}
