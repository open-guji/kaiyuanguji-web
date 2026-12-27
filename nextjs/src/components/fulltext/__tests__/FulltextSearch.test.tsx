/**
 * 正文搜索页 /search：地址即状态、按书分组、限一本书、开关、错误与空结果。夹具是规范 v1 样例响应，不接真服务。
 */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import sample from '@/lib/fulltext/__fixtures__/sample_response.json';
import FulltextSearch, { modeFromParam, searchHref, filtersFromParams } from '../FulltextSearch';
import FulltextCrossLink from '../FulltextCrossLink';
import { safeSnippetHtml } from '../snippet';
import { resetFulltextStatusCache } from '../use-fulltext-status';

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockParams = new URLSearchParams();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: mockPush, replace: mockReplace }),
    useSearchParams: () => mockParams,
}));

const res = (st: number, body?: unknown) => ({ ok: st >= 200 && st < 300, status: st, headers: new Headers(), json: async () => body ?? {} });
/** 按地址分流的假 fetch：op=status 回 status，其余回 search */
const route = (status: unknown, search: (url: string) => unknown) => jest.fn(async (url: string) =>
    ((String(url).includes('op=status') || String(url).includes('fulltext/switch.json')) ? status : search(String(url))));
const asFetch = (f: jest.Mock) => f as unknown as typeof fetch;
const searchCalls = (f: jest.Mock) => f.mock.calls.map(([u]) => String(u)).filter((u) => !u.includes('op=status') && !u.includes('fulltext/switch.json'));

const OLD = process.env.NEXT_PUBLIC_FULLTEXT_TAB;
beforeEach(() => {
    process.env.NEXT_PUBLIC_FULLTEXT_TAB = '1';
    resetFulltextStatusCache();
    mockPush.mockReset();
    mockReplace.mockReset();
    mockParams = new URLSearchParams();
});
afterAll(() => { process.env.NEXT_PUBLIC_FULLTEXT_TAB = OLD; });

describe('地址与片段', () => {
    it('mode 参数：未知值、旧 fuzzy 都当 plain；plain 不写进地址', () => {
        expect(modeFromParam(null)).toBe('plain');
        expect(modeFromParam('fuzzy')).toBe('plain');
        expect(modeFromParam('near')).toBe('near');
        expect(searchHref('學而', 'plain')).toBe('/search?q=%E5%AD%B8%E8%80%8C');
        expect(searchHref('學而', 'exact', 'abc12345')).toBe('/search?q=%E5%AD%B8%E8%80%8C&mode=exact&book=abc12345');
        expect(searchHref('學而', 'plain', null, '/search', { period: 'song', year_from: -300, year_to: null })).toBe('/search?q=%E5%AD%B8%E8%80%8C&period=song&year_from=-300');
    });

    test('filtersFromParams：未知时代、非法或颠倒的年份当没填', () => {
        const g = (o: Record<string, string>) => filtersFromParams(new URLSearchParams(o));
        expect(g({ period: 'song', year_from: '-300', year_to: '1500' })).toEqual({ period: 'song', year_from: -300, year_to: 1500 });
        expect(g({ period: 'tang', year_from: 'x', year_to: '9999' })).toEqual({ period: null, year_from: null, year_to: null });
        expect(g({ year_from: '1500', year_to: '1000' })).toEqual({ period: null, year_from: null, year_to: null });
    });
    it('引擎已转义的 &lt; &gt; 只转一次；<…> 是双行小注，换成小字 span', () => {
        expect(safeSnippetHtml('春秋&lt;禮&amp;運&gt;<mark>天下</mark>')).toBe('春秋<span class="note">禮&amp;運</span><mark>天下</mark>');
        expect(safeSnippetHtml('&lt;script&gt;x', 'zi', 'n')).toBe('<span class="n">script</span>x');
    });
    it('片段从注中间截断：首尾补齐；命中跨注边界时 mark 正确嵌套', () => {
        expect(safeSnippetHtml('史册&gt;春秋&lt;禮運')).toBe('<span class="note">史册</span>春秋<span class="note">禮運</span>');
        expect(safeSnippetHtml('甲<mark>天&lt;下</mark>乙&gt;丙')).toBe('甲<mark>天</mark><span class="note"><mark>下</mark>乙</span>丙');
    });
    it('片段只放行 <mark>；组字式换成 span；换行压成空格', () => {
        const h = safeSnippetHtml('<img src=x onerror=1><mark>學</mark>\n\n:zi[亻爾]曰', 'z');
        expect(h).toBe('<span class="note">img src=x onerror=1</span><mark>學</mark> <span class="z" title="組字">亻爾</span>曰');
    });
});

describe('FulltextSearch', () => {
    it('无检索词：出检索框与说明，不发搜索请求', async () => {
        const f = route(res(200, { enabled: true }), () => res(200, sample));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(screen.getByRole('search')).toBeTruthy();
        expect(await screen.findByText('怎么搜')).toBeTruthy();
        expect(searchCalls(f)).toHaveLength(0);
    });

    it('按书分组：书名、责任者、段数、章标签、高亮；命中链接到阅读页定位', async () => {
        mockParams = new URLSearchParams('q=学而时习之');
        const f = route(res(200, { enabled: true }), () => res(200, sample));
        const { container } = render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(await screen.findByText('《論語注疏（武英殿本）》')).toBeTruthy();
        expect(screen.getByText('〔魏〕何晏注')).toBeTruthy();
        expect(screen.getByText(/见于 2 部书，共 3 段/)).toBeTruthy();
        expect(screen.getByText('2 段')).toBeTruthy();
        expect(container.querySelectorAll('mark')[0].textContent).toBe('學而時習之');
        expect(container.querySelector('a[href^="/read/d59df01bxyz1/001?ft="]')).toBeTruthy();
        // 无书名的组退回书 id
        expect(screen.getByText('d59df01avcw0')).toBeTruthy();
        const [call] = searchCalls(f);
        expect(call).toContain('limit=10');
        expect(call).toContain('per_book=3');
    });

    it('一本书命中多于显示数：出「本书全部 N 段」，链接限定该书', async () => {
        mockParams = new URLSearchParams('q=学而');
        const data = JSON.parse(JSON.stringify(sample));
        data.groups[0].hit_count = 12;
        const f = route(res(200, { enabled: true }), () => res(200, data));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        const link = await screen.findByText(/本书全部 12 段/);
        expect(link.closest('a')!.getAttribute('href')).toBe('/search?q=%E5%AD%A6%E8%80%8C&book=d59df01bxyz1');
    });

    it('限一本书：平铺请求，标题条显示书名，可回到全部', async () => {
        mockParams = new URLSearchParams('q=学而&book=d59df01bxyz1');
        const flat = { ...sample, hits: sample.groups[0].hits.map((h) => ({ ...h, title: '論語注疏' })) } as Record<string, unknown>;
        delete flat.groups;
        const f = route(res(200, { enabled: true }), () => res(200, flat));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(await screen.findByText('只在《論語注疏》中')).toBeTruthy();
        const [call] = searchCalls(f);
        expect(call).toContain('books=d59df01bxyz1');
        expect(call).toContain('group=none');
        expect(screen.getByText(/搜全部书/).closest('a')!.getAttribute('href')).toBe('/search?q=%E5%AD%A6%E8%80%8C');
    });

    it('next_cursor：「再显示」带游标续翻并追加', async () => {
        mockParams = new URLSearchParams('q=学而');
        const p1 = { ...sample, groups: [sample.groups[0]], next_cursor: 'CUR1' };
        const p2 = { ...sample, groups: [sample.groups[1]], next_cursor: null };
        const f = route(res(200, { enabled: true }), (u) => res(200, u.includes('cursor=CUR1') ? p2 : p1));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        fireEvent.click(await screen.findByRole('button', { name: /再显示/ }));
        expect(await screen.findByText('d59df01avcw0')).toBeTruthy();
        expect(screen.getByText('《論語注疏（武英殿本）》')).toBeTruthy();
        expect(screen.queryByRole('button', { name: /再显示/ })).toBeNull();
    });

    it('切换匹配方式：改地址（replace），保留检索词', () => {
        mockParams = new URLSearchParams('q=学而');
        const f = route(res(200, { enabled: true }), () => res(200, sample));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        fireEvent.click(screen.getByRole('radio', { name: '原字' }));
        expect(mockReplace).toHaveBeenCalledWith('/search?q=%E5%AD%A6%E8%80%8C&mode=exact', { scroll: false });
    });

    it('提交：push 新地址', () => {
        const f = route(res(200, { enabled: true }), () => res(200, sample));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        fireEvent.change(screen.getByLabelText('搜索古籍正文'), { target: { value: ' 天下 ' } });
        fireEvent.submit(screen.getByRole('search'));
        expect(mockPush).toHaveBeenCalledWith('/search?q=%E5%A4%A9%E4%B8%8B');
    });

    it('无结果：提示并给出改用近似匹配', async () => {
        mockParams = new URLSearchParams('q=天地玄黄宇宙');
        const empty = { ...sample, total: { passages: 0, books: 0, capped: false }, groups: [], next_cursor: null };
        const f = route(res(200, { enabled: true }), () => res(200, empty));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(await screen.findByText(/正文中没有找到/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /改用「近似」/ }));
        expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining('mode=near'), { scroll: false });
    });

    it('近似匹配 2 秒没回：提示较慢、请稍候', async () => {
        mockParams = new URLSearchParams('q=学而时之&mode=near');
        const f = route(res(200, { enabled: true }), () => new Promise(() => {}));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(await screen.findByText('搜索中…')).toBeTruthy();
        expect(await screen.findByText(/近似匹配要逐段比对/, undefined, { timeout: 3500 })).toBeTruthy();
    });

    it('服务 503：报错并可重试', async () => {
        mockParams = new URLSearchParams('q=学而');
        const f = route(res(200, { enabled: true }), () => res(503, { error: 'busy' }));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect((await screen.findByRole('alert')).textContent).toMatch(/暂不可用/);
        expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
    });

    it('运行时开关关：只出「即将开放」，不发搜索请求', async () => {
        mockParams = new URLSearchParams('q=学而');
        const f = route(res(200, { enabled: false }), () => res(200, sample));
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(await screen.findByText(/即将开放/)).toBeTruthy();
        expect(searchCalls(f)).toHaveLength(0);
    });

    it('构建期硬关（=0）：不查开关，直接「即将开放」', () => {
        process.env.NEXT_PUBLIC_FULLTEXT_TAB = '0';
        mockParams = new URLSearchParams('q=学而');
        const f = jest.fn();
        render(<FulltextSearch fetchImpl={asFetch(f)} />);
        expect(screen.getByText(/即将开放/)).toBeTruthy();
        expect(f).not.toHaveBeenCalled();
    });
});

describe('FulltextCrossLink', () => {
    it('开着：出「在正文中搜」链接', async () => {
        const on = route(res(200, { enabled: true }), () => res(200, sample));
        render(<FulltextCrossLink q="史記" fetchImpl={asFetch(on)} />);
        const a = await screen.findByText(/在正文中搜「史記」/);
        expect(a.closest('a')!.getAttribute('href')).toBe('/search?q=%E5%8F%B2%E8%A8%98');
    });
    it('关着：不渲染', async () => {
        const off = route(res(200, { enabled: false }), () => res(200, sample));
        const { container } = render(<FulltextCrossLink q="史記" fetchImpl={asFetch(off)} />);
        await waitFor(() => expect(off).toHaveBeenCalled());
        await act(async () => { await Promise.resolve(); });
        expect(container.innerHTML).toBe('');
    });
});
