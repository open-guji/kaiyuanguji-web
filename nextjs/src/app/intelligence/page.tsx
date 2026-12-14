import MarkdownPageContent from '@/components/markdown/MarkdownPageContent';
import { getMarkdownContent } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';
// 页面文字与 frontmatter 按站规写繁体，title／meta 经 simplifyMetadata 出简体

export async function generateMetadata(): Promise<Metadata> {
    const filename = 'intelligence';
    try {
        const { frontmatter } = await getMarkdownContent(filename);
        return simplifyMetadata({
            title: frontmatter.title || '知識圖譜與 AI',
            description: frontmatter.description || '古籍知識圖譜與大語言模型',
        });
    } catch {
        return simplifyMetadata({ title: '知識圖譜與 AI' });
    }
}

export default function IntelligencePage() {
    return <MarkdownPageContent filename="intelligence.md" />;
}
