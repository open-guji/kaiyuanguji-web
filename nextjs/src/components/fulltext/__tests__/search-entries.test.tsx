/**
 * 正文搜索入口：首页大检索框、阅读页检索框各两个按钮（书目／正文）；正文搜索没开时只有原来的一个按钮。
 */
import { render, screen, fireEvent, act } from '@testing-library/react';
import HomeSearch from '@/components/home/HomeSearch';
import ReadHome from '@/app/read/ReadHome';
import sample from '@/lib/fulltext/__fixtures__/sample_response.json';
import { resetFulltextStatusCache } from '../use-fulltext-status';

const mockPush = jest.fn();
let mockParams = new URLSearchParams();
jest.mock('@/components/layout/LayoutWrapper', () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: mockPush, replace: jest.fn() }),
    useSearchParams: () => mockParams,
    usePathname: () => '/',
}));

const OLD = process.env.NEXT_PUBLIC_FULLTEXT_TAB;
const realFetch = global.fetch;
const setStatus = (enabled: boolean) => {
    global.fetch = jest.fn(async (u: string) => ({
        ok: true, status: 200, headers: new Headers(),
        json: async () => ((String(u).includes('op=status') || String(u).includes('fulltext/switch.json')) ? { enabled } : String(u).includes('/api/fulltext') ? sample : []),
    })) as unknown as typeof fetch;
};
beforeEach(() => { process.env.NEXT_PUBLIC_FULLTEXT_TAB = '1'; resetFulltextStatusCache(); mockPush.mockReset(); mockParams = new URLSearchParams(); });
afterAll(() => { process.env.NEXT_PUBLIC_FULLTEXT_TAB = OLD; global.fetch = realFetch; });

describe('首页检索框', () => {
    it('正文搜索开：「搜书目」「搜正文」两个按钮，各去各的页', async () => {
        setStatus(true);
        render(<HomeSearch />);
        const textBtn = await screen.findByRole('button', { name: '搜正文' });
        fireEvent.change(screen.getByLabelText('搜索古籍索引'), { target: { value: '学而时习之' } });
        fireEvent.click(textBtn);
        expect(mockPush).toHaveBeenLastCalledWith('/search?q=%E5%AD%A6%E8%80%8C%E6%97%B6%E4%B9%A0%E4%B9%8B');
        fireEvent.click(screen.getByRole('button', { name: '搜书目' }));
        expect(mockPush).toHaveBeenLastCalledWith('/index?q=%E5%AD%A6%E8%80%8C%E6%97%B6%E4%B9%A0%E4%B9%8B');
        expect(textBtn.getAttribute('formaction')).toBe('/search');
    });
    it('正文搜索关：只有原来的「搜索」', async () => {
        setStatus(false);
        render(<HomeSearch />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getByRole('button', { name: '搜索' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: '搜正文' })).toBeNull();
    });
});

describe('阅读页检索框', () => {
    it('/read?q=：检索框下方就是正文搜索结果（代替首页分区），可回阅读首页', async () => {
        setStatus(true);
        mockParams = new URLSearchParams('q=学而时习之');
        render(<ReadHome sections={null} />);
        expect(await screen.findByText('《論語注疏（武英殿本）》')).toBeTruthy();
        expect((screen.getByLabelText('在可读书中搜索') as HTMLInputElement).value).toBe('学而时习之');
        expect(screen.getByRole('button', { name: '搜正文' })).toBeTruthy();
        expect(screen.getByRole('button', { name: '搜书目' }).getAttribute('formaction')).toBe('/index');
        expect(screen.getByText(/返回阅读首页/).closest('a')!.getAttribute('href')).toBe('/read');
    });
    it('点「搜正文」留在阅读页（/read?q=），点「搜书目」去书目检索', async () => {
        setStatus(true);
        mockParams = new URLSearchParams('q=学而');
        render(<ReadHome sections={null} />);
        const textBtn = await screen.findByRole('button', { name: '搜正文' });
        fireEvent.change(screen.getByLabelText('在可读书中搜索'), { target: { value: '天下' } });
        fireEvent.click(textBtn);
        expect(mockPush).toHaveBeenLastCalledWith('/read?q=%E5%A4%A9%E4%B8%8B');
        fireEvent.click(screen.getByRole('button', { name: '搜书目' }));
        expect(mockPush).toHaveBeenLastCalledWith('/index?q=%E5%A4%A9%E4%B8%8B');
    });
    it('正文搜索关：带 q 也照常出首页，只有「搜索」一个按钮', async () => {
        setStatus(false);
        mockParams = new URLSearchParams('q=学而');
        render(<ReadHome sections={null} />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getByText(/正在准备/)).toBeTruthy();
    });
});
