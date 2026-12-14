import MarkdownPageContent from '@/components/markdown/MarkdownPageContent';
import { getMarkdownContent } from '@/lib/markdown';
import { Metadata } from 'next';
import { simplifyMetadata } from '@/lib/server/simplify';
// 页面文字与 frontmatter 按站规写繁体，title／meta 经 simplifyMetadata 出简体

export async function generateMetadata(): Promise<Metadata> {
    const filename = 'storage';
    try {
        const { frontmatter } = await getMarkdownContent(filename);
        return simplifyMetadata({
            title: frontmatter.title || '開源存儲',
            description: frontmatter.description || '古籍資源的開源存儲與檢索',
        });
    } catch {
        return simplifyMetadata({ title: '開源存儲' });
    }
}

export default function StoragePage() {
    return <MarkdownPageContent filename="storage.md" />;
}
