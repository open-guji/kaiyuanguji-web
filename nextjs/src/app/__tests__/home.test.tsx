import { fireEvent, render, screen, within } from '@testing-library/react';

const push = jest.fn();
jest.mock('next/navigation', () => ({
    usePathname: () => '/',
    useRouter: () => ({ push }),
}));

jest.mock('@/lib/server/item-data', () => ({ getCurrentJsonServer: jest.fn().mockResolvedValue(null) }));
import HomePage from '../page';
import { getCurrentJsonServer } from '@/lib/server/item-data';
import { HOME_FEATURES } from '@/components/home/features';
import { getSiteT } from '@/i18n/translate';

// 首页文字在字典里（overview#337），测试按默认的简体取
const t = getSiteT('zh-Hans');

describe('首页（N1）', () => {
    beforeEach(() => push.mockClear());

    it('首屏：大标题 + 检索框 + 唯一主按钮「搜索」', async () => {
        render(await HomePage());
        expect(screen.getByRole('heading', { level: 1, name: '让科技赋予古籍数字生命' })).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: '搜索古籍索引' })).toBeInTheDocument();
        const main = screen.getByRole('main');
        // 「还有 N 项规划中」是手机端的展开键（overview#325），不算主按钮
        const actions = within(main).getAllByRole('button').filter((b) => !b.hasAttribute('aria-expanded'));
        expect(actions.map((b) => b.textContent)).toEqual(['搜索']);
    });

    it('手机端规划中的卡默认收起，点「展开」再出来（overview#325）', async () => {
        render(await HomePage());
        const list = document.getElementById('home-features')!;
        const more = screen.getByRole('button', { name: /还有 3 项规划中/ });
        expect(list).toHaveAttribute('data-collapsed');
        expect(more).toHaveAttribute('aria-expanded', 'false');
        expect(more).toHaveAttribute('aria-controls', 'home-features');
        fireEvent.click(more);
        expect(list).not.toHaveAttribute('data-collapsed');
        expect(more).toHaveAttribute('aria-expanded', 'true');
        // 收起只是样式：六张卡始终都在 DOM 里，桌面照旧全显示
        expect(list.querySelectorAll('.home-feature')).toHaveLength(HOME_FEATURES.length);
    });

    it('导语去掉「整理」二字；搜索提示改为简体例子（9-30 反馈，overview#322）', async () => {
        render(await HomePage());
        expect(
            screen.getByText('把散在各处的历代书目、存世版本与文本聚到一起，建一座开放、可查证、自由使用的古籍文库。'),
        ).toBeInTheDocument();
        expect(screen.getByRole('main').textContent).not.toContain('整理文本聚到一起');
        expect(screen.getByRole('combobox')).toHaveAttribute('placeholder', '书名、作者、版本，如：史记、苏轼');
    });

    it('搜索跳到索引页并带上关键词', async () => {
        render(await HomePage());
        fireEvent.change(screen.getByRole('combobox'), { target: { value: ' 史記 ' } });
        fireEvent.click(screen.getByRole('button', { name: '搜索' }));
        expect(push).toHaveBeenCalledWith(`/index?q=${encodeURIComponent('史記')}`);
    });

    it('只有「古籍元数据」「资源收集」标已上线，其余标规划中；六项标题照用户意见', async () => {
        expect(HOME_FEATURES.map((f) => t(f.titleKey))).toEqual([
            '古籍元数据',
            '资源收集',
            '文本化',
            '全文检索',
            '协同校对',
            '古籍专用模型',
        ]);
        expect(HOME_FEATURES.filter((f) => f.live).map((f) => t(f.titleKey))).toEqual(['古籍元数据', '资源收集', '文本化']);
        render(await HomePage());
        expect(screen.getAllByText('已上线')).toHaveLength(3);
        expect(screen.getAllByText('规划中')).toHaveLength(HOME_FEATURES.length - 3);
        // 「资源收集」的说明：收集网上的文字资源和影印资源
        expect(t(HOME_FEATURES[1].textKey)).toMatch(/文字资源和影印资源/);
    });

    it('搜索框下面只有三个例子：史记→作品页、四库全书→丛编页、红楼梦程甲本→阅读页；没有「看一个例子」', async () => {
        render(await HomePage());
        const under = document.querySelector('.home-under') as HTMLElement;
        const links = within(under).getAllByRole('link');
        expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
            ['史记', '/item/d59f20aowb9c'],
            ['四库全书', '/item/8rlb6yi1ecqo'],
            ['红楼梦程甲本', '/read/96kzkdm8e8'],
        ]);
        expect(screen.getByRole('main').textContent).not.toMatch(/看一个例子|读整理本/);
    });

    it('「一起把古籍做成开放数据」一整段已删，页尾的三个入口在页脚里都有', async () => {
        render(await HomePage());
        expect(screen.queryByRole('region', { name: '一起把古籍做成开放数据' })).not.toBeInTheDocument();
        expect(screen.queryByText('一起把古籍做成开放数据')).not.toBeInTheDocument();
        const footer = within(screen.getByRole('contentinfo'));
        for (const href of ['/about', '/about#contact', '/feedback']) {
            expect(footer.getAllByRole('link').map((a) => a.getAttribute('href'))).toContain(href);
        }
    });

    it('「文本开放、代码开源」两栏：各自给出两个仓库的链接和说明', async () => {
        render(await HomePage());
        const open = screen.getByRole('region', { name: '开放' });
        const cols = open.querySelectorAll('.home-open-col');
        expect(cols).toHaveLength(2);
        expect(within(cols[0] as HTMLElement).getByRole('heading', { name: '文本开放' })).toBeInTheDocument();
        expect(within(cols[1] as HTMLElement).getByRole('heading', { name: '代码开源' })).toBeInTheDocument();
        const repoLinks = (col: Element) =>
            within(col as HTMLElement)
                .getAllByRole('link')
                .map((a) => a.getAttribute('href'))
                .filter((h) => h!.startsWith('https://github.com/open-guji/'));
        expect(repoLinks(cols[0])).toEqual([
            'https://github.com/open-guji/book-text',
            'https://github.com/open-guji/book-index',
        ]);
        expect(repoLinks(cols[1])).toEqual([
            'https://github.com/open-guji/luatex-cn',
            'https://github.com/open-guji/bookget-py',
        ]);
        for (const r of ['book-text', 'book-index', 'luatex-cn', 'bookget-py']) {
            expect(within(open).getByRole('link', { name: r })).toBeInTheDocument();
        }
    });

    it('写明 CC BY-SA 4.0；正文和页脚都没有二维码（N6）', async () => {
        render(await HomePage());
        const main = screen.getByRole('main');
        expect(within(main).getByText(/CC BY-SA 4\.0 发布/)).toBeInTheDocument();
        expect(main.innerHTML).not.toMatch(/二维码|qrcode|qr-code/i);
        expect(within(screen.getByRole('contentinfo')).queryAllByRole('img', { name: /二维码/ })).toHaveLength(0);
    });

    it('v3：已上线的卡片带入口、规划中的没有；许可徽标在两栏标题前；不出「看一个例子」', async () => {
        render(await HomePage());
        const live = document.querySelectorAll('.home-feature.is-live');
        expect(live).toHaveLength(3);
        expect(document.querySelectorAll('.home-feature:not(.is-live)')).toHaveLength(HOME_FEATURES.length - 3);
        expect(within(live[0] as HTMLElement).getByRole('link', { name: /进入古籍总目/ }).getAttribute('href')).toBe('/catalog');
        expect(document.querySelectorAll('.home-feature:not(.is-live) a')).toHaveLength(0);
        expect(screen.getByLabelText('许可：CC BY-SA 4.0').textContent).toBe('CC BY-SA 4.0');
        expect(screen.getByLabelText('许可：Apache-2.0').textContent).toBe('Apache-2.0');
        expect(screen.getByRole('search')).toBeInTheDocument();
    });

    // 首页先读 site-stats.json；没有（旧数据）再退回 stats.json。按路径回答，别的路径给 null
    const serve = (files: Record<string, unknown>) =>
        (getCurrentJsonServer as jest.Mock).mockImplementation(async (p: string) => files[p] ?? null);

    it('进度数字：stats.json 有的项显示折算值，没有的项不显示', async () => {
        serve({ 'stats.json': { work: 911812, work_by_subtype: { book: 259023, poem: 424860 }, book: 428776, entity: 177362 } });
        render(await HomePage());
        const stats = Array.from(document.querySelectorAll('.home-feature-stats')).map((e) => e.textContent);
        expect(stats).toEqual(['25.9 万 部作品42.9 万 个版本17.7 万 个实体', '7 个版本554 万 字']);
    });

    it('进度数字：读到 site-stats.json 就以它为准（作品只数书）', async () => {
        serve({ 'site-stats.json': { works: { books: 120000, pieces: 1, total: 120001 }, editions: 50000, entities: 30000, text: { books: 9, chars: 1234567 } } });
        render(await HomePage());
        const stats = Array.from(document.querySelectorAll('.home-feature-stats')).map((e) => e.textContent);
        expect(stats).toEqual(['12 万 部作品5 万 个版本3 万 个实体', '9 个版本123 万 字']);
    });

    it('收录数：读 stats.json 的 work+book 向下取整到万；读不到回退 85 万', async () => {
        serve({ 'stats.json': { work: 520000, book: 438000 } });
        const { unmount } = render(await HomePage());
        expect(screen.getByText('已收录 95 万+ 条古籍索引')).toBeInTheDocument();
        unmount();
        serve({});
        render(await HomePage());
        expect(screen.getByText('已收录 85 万+ 条古籍索引')).toBeInTheDocument();
    });
});
