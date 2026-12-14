import MarkdownPageContent from '@/components/markdown/MarkdownPageContent';
import { getMarkdownContent } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';
// 页面文字与 frontmatter 按站规写繁体，title／meta 经 simplifyMetadata 出简体

export async function generateMetadata(): Promise<Metadata> {
    const filename = 'typesetting';
    try {
        const { frontmatter } = await getMarkdownContent(filename);
        return simplifyMetadata({
            title: frontmatter.title || '古籍排版',
            description: frontmatter.description || '基於 LaTeX/typst 的古籍排版工具',
        });
    } catch {
        return simplifyMetadata({ title: '古籍排版' });
    }
}

export default function TypesettingPage() {
    return <MarkdownPageContent filename="typesetting.md" />;
}
