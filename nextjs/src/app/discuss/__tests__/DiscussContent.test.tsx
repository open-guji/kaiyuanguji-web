/**
 * 討論區 /discuss：書內頁的條目卡（候選點選投票、同意／回覆）與讀者提出的意見。
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DiscussContent from '../DiscussContent';
import { resetActiveBooksCache } from '../useActiveBooks';

let search = 'book=96mid1ogzk&vol=002';
jest.mock('next/navigation', () => ({
    useSearchParams: () => new URLSearchParams(search),
    useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('@/components/common/SourceContext', () => ({ useSource: () => ({ source: 'cos' }) }));
jest.mock('@/lib/transport', () => ({
    getTransport: () => ({
        getEntry: async () => ({ title: '欽定四庫全書總目' }),
        getTextManifest: async () => ({ versions: [{ key: 'original' }] }),
        getTextIndex: async () => ({ chapters: [{ file: '001.json', title: '經部總敘' }, { file: '002.json', title: '易類' }] }),
    }),
}));
// 校對面板本身有自己的測試；這裏只驗證討論區給卡片掛上討論、目錄鏈接指回討論區
jest.mock('@/components/proof/ProofingPanel', () => ({
    ProofingPanel: (p: { book: string; vol: string; hrefOf: (v: string) => string; renderExtra: (c: { item?: string; vol?: string }) => React.ReactNode }) => (
        <div data-testid="embedded-proofing" data-vol={p.vol} data-href={p.hrefOf('003')}>{p.renderExtra({ item: 'pi_0123456789ab', vol: '2' })}</div>
    ),
}));
jest.mock('@/lib/use-member', () => ({ useMember: () => ({ state: { status: 'anon' } }) }));

const LIST = { // /api/discuss?threads=1 的回包
    success: true, book: '96mid1ogzk', items: { pi_0123456789ab: { agree: 2, disagree: 0, replies: [{ name: '甲', text: '我看是己', ts: 1 }] } },
};
const _OLD = {
    success: true, book: '96mid1ogzk', total: 1, offset: 0, limit: 30,
    items: [{ id: 'pi_0123456789ab', ver: 2, vol: '2', cell: '1:1:2', u: 7, state: 'open', src: 'pipeline', reason: 'hard_pair', doc: { cands: { v: 'cands/1', top: 2, list: [{ c: '已' }, { c: '己' }] } }, th: { agree: 2, disagree: 0, replies: [{ name: '甲', text: '我看是己', ts: 1 }] } }],
    facets: { src: { machine: 1 }, cat: { hard_pair: 1 }, vol: { '2': 1 } },
};
const FIXES = { success: true, volumes: { '002': [{ kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'punct', old: '士林', new: '士，林', who: 'KPMPK8', by: 'KPMPK8HK', ts: 1 }] }, threads: { '002': { 'span~3:1:5~3:1:6~punct': { agree: 1, disagree: 0, replies: [] } } } };

const posts: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
    posts.length = 0;
    resetActiveBooksCache();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init?: { body?: string }) => {
        const u = String(url);
        if (init?.body) {
            const body = JSON.parse(init.body);
            posts.push({ url: u, body });
            return { ok: true, status: 200, json: async () => ({ success: true, ...(u === '/api/discuss-reply' ? { reply: { id: 'dr_0123456789ab', name: body.name ?? '', member: '', text: body.text ?? '', ts: 1, edited_ts: null } } : {}) }) };
        }
        if (u.startsWith('/api/discuss-reply')) return { ok: true, status: 200, json: async () => ({ success: true, replies: [], items: {} }) };
        if (u.startsWith('/api/discuss')) return { ok: true, status: 200, json: async () => LIST };
        if (u.startsWith('/api/feedback')) return { ok: true, status: 200, json: async () => ({ success: true, items: [{ id: 'f1', type: 'bug', status: 'pending', content: '作者寫錯了', createdAt: '2026-12-01T00:00:00Z' }] }) };
        if (u.startsWith('/api/fixes')) return { ok: true, status: 200, json: async () => FIXES };
        return { ok: false, status: 404, json: async () => null };
    });
});

describe('討論區書內頁', () => {
    it('文本討論＝校對面板，目錄鏈接留在討論區', async () => {
        render(<DiscussContent />);
        const emb = await screen.findByTestId('embedded-proofing');
        expect(emb).toHaveAttribute('data-vol', '002');
        expect(emb).toHaveAttribute('data-href', '/discuss?book=96mid1ogzk&vol=003');
        expect((global.fetch as jest.Mock).mock.calls.some((c) => String(c[0]) === '/api/discuss?book=96mid1ogzk&threads=1')).toBe(true);
    });
    it('同意按鈕當場加一併寫 item~ 目標；回覆要稱呼', async () => {
        render(<DiscussContent />);
        const agree = await screen.findByRole('button', { name: '同意 2' });
        await act(async () => { fireEvent.click(agree); });
        expect(await screen.findByRole('button', { name: '同意 3' })).toBeInTheDocument();
        expect(posts.find((p) => p.url === '/api/thread')!.body).toMatchObject({ book_id: '96mid1ogzk', volume: '2', target: 'item~pi_0123456789ab', stance: 'agree' });
        fireEvent.click(screen.getByRole('button', { name: /回覆 1/ }));
        expect(screen.getByText(/我看是己/)).toBeInTheDocument();
        const send = screen.getByRole('button', { name: '發送' });
        expect(send).toBeDisabled();
        fireEvent.change(screen.getByLabelText('稱呼'), { target: { value: '乙' } });
        fireEvent.change(screen.getByLabelText('回覆內容'), { target: { value: '同意' } });
        await act(async () => { fireEvent.click(send); });
        const sent = posts.filter((p) => p.url === '/api/discuss-reply').pop()!.body;
        expect(sent).toMatchObject({ op: 'add', ref_kind: 'item', ref_id: 'pi_0123456789ab', book_id: '96mid1ogzk', volume: '2', name: '乙', text: '同意' });
        expect(String(sent.editKey)).toMatch(/^[0-9a-f]{32}$/);
        expect(posts.some((p) => p.url === '/api/thread' && p.body.stance === 'reply')).toBe(false);
    });
    it('自己發的回覆可以改、刪（憑據在本機）；別人的沒有按鈕', async () => {
        render(<DiscussContent />);
        fireEvent.click(await screen.findByRole('button', { name: /回覆 1/ }));
        fireEvent.change(screen.getByLabelText('稱呼'), { target: { value: '乙' } });
        fireEvent.change(screen.getByLabelText('回覆內容'), { target: { value: '先寫這個' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: '發送' })); });
        const mine = await screen.findByTestId('discuss-reply');
        expect(mine).toHaveTextContent('先寫這個');
        fireEvent.click(screen.getByRole('button', { name: '改' }));
        fireEvent.change(screen.getByLabelText('修改回覆'), { target: { value: '改成這個' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })); });
        expect(posts.find((p) => p.body.op === 'edit')!.body).toMatchObject({ id: 'dr_0123456789ab', text: '改成這個' });
        expect(await screen.findByText(/改成這個/)).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刪' })); });
        expect(posts.find((p) => p.body.op === 'delete')!.body).toMatchObject({ id: 'dr_0123456789ab' });
        await waitFor(() => expect(screen.queryByTestId('discuss-reply')).toBeNull());
        expect(screen.getByText(/我看是己/)).toBeInTheDocument();      // 舊存儲裏的回覆仍顯示，沒有改刪按鈕
    });
    it('三個類別頁籤：判字、文本討論、元數據討論；缺省是判字', async () => {
        render(<DiscussContent />);
        const tabs = await screen.findAllByRole('tab');
        expect(tabs.map((t) => t.textContent)).toEqual(['判字', '文本討論', '元數據討論']);
        expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByTestId('discuss-span-card')).toBeNull();   // 讀者意見在「文本討論」裏，不再掛在判字下面
    });
    it('文本討論頁籤：讀者提出的意見，可點同意寫原來的 span 目標；作者行寫會員號', async () => {
        search = 'book=96mid1ogzk&vol=002&tab=text';
        render(<DiscussContent />);
        const card = await screen.findByTestId('discuss-span-card');
        expect(card).toHaveTextContent('標點');
        expect(card).toHaveTextContent('士，林');
        expect(card).toHaveTextContent('KPMP-K8HK 提出');
        const agree = card.querySelector('button[aria-pressed]') as HTMLButtonElement;
        await act(async () => { fireEvent.click(agree); });
        await waitFor(() => expect(posts.some((p) => p.url === '/api/thread' && p.body.target === 'span~3:1:5~3:1:6~punct')).toBe(true));
        search = 'book=96mid1ogzk&vol=002';
    });
    it('元數據頁籤：按這本書讀公開反饋', async () => {
        search = 'book=96mid1ogzk&tab=meta';
        render(<DiscussContent />);
        expect(await screen.findByText('作者寫錯了')).toBeInTheDocument();
        expect((global.fetch as jest.Mock).mock.calls.some((c) => String(c[0]).includes('resourceId=96mid1ogzk'))).toBe(true);
        expect(screen.getByRole('button', { name: '提一條元數據反饋' })).toBeInTheDocument();
        search = 'book=96mid1ogzk&vol=002';
    });
    it('標籤頁標題帶上書名、冊與討論類別，不再一律叫討論區', async () => {
        render(<DiscussContent />);
        await waitFor(() => expect(document.title).toBe('欽定四庫全書總目 · 冊 002 · 判字 · 討論區 - 开源古籍'));
    });
    it('版塊討論：左邊板塊導航，右邊該板塊的意見；按類型篩', async () => {
        search = 'board=bug';
        render(<DiscussContent />);
        expect(screen.getByRole('link', { name: '最近討論' })).toHaveAttribute('href', '/discuss');
        expect(screen.getByRole('link', { name: '問題反饋' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('link', { name: '功能建議' })).toHaveAttribute('href', '/discuss?board=suggestion');
        // 四個板塊，順序固定，沒有「全部板塊」
        const boardLinks = within(screen.getByTestId('discuss-nav')).getAllByRole('link').filter((a) => (a.getAttribute('href') ?? '').startsWith('/discuss?board=') && a.getAttribute('href') !== '/discuss?board=history' && a.getAttribute('href') !== '/discuss?board=rank');
        expect(boardLinks.map((a) => a.textContent)).toEqual(['功能建議', '資源信息', '問題反饋', '其他']);
        expect(screen.queryByText('全部板塊')).toBeNull();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('問題反饋');
        expect(await screen.findByText('作者寫錯了')).toBeInTheDocument();
        search = 'book=96mid1ogzk&vol=002';
    });
    it('首頁：反饋指向的書顯示書名鏈接，不寫「這本書」', async () => {
        search = '';
        const base = (global.fetch as jest.Mock).getMockImplementation()!;
        (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: { body?: string }) => {
            const u = String(url);
            if (u.startsWith('/api/feedback')) return { ok: true, status: 200, json: async () => ({ success: true, items: [{ id: 'fb_1', type: 'bug', status: 'pending', content: '書名錯了', resourceId: 'd59f2870u874', createdAt: '2026-12-11T00:00:00Z' }] }) };
            return base(url, init);
        });
        render(<DiscussContent />);
        const link = await screen.findByRole('link', { name: '欽定四庫全書總目' });
        expect(link).toHaveAttribute('href', '/discuss?book=d59f2870u874&tab=meta');
        expect(screen.queryByText('這本書的元數據討論')).toBeNull();
        search = 'book=96mid1ogzk&vol=002';
    });
    it('首頁：左欄常駐（版塊、正在被討論的書），中間是最近討論時間線', async () => {
        search = '';
        const base = (global.fetch as jest.Mock).getMockImplementation()!;
        (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: { body?: string }) => {
            const u = String(url);
            if (u === '/api/discuss?limit=30') return { ok: true, status: 200, json: async () => ({ success: true, books: [{ book: 'aaaa1111', open: 5, done: 1, reader: 0, last: '2026-12-01T00:00:00Z' }, { book: 'bbbb2222', open: 2, done: 0, reader: 1, last: '2026-12-09T00:00:00Z' }] }) };
            return base(url, init);
        });
        render(<DiscussContent />);
        const nav = await screen.findByTestId('discuss-nav');
        expect(nav).toHaveTextContent('功能建議');
        const books = await screen.findByTestId('discuss-nav-books');
        await waitFor(() => expect(books.querySelectorAll('a')[0]).toHaveAttribute('href', '/discuss?book=bbbb2222')); // 最近動靜在前
        const tl = await screen.findByTestId('discuss-timeline');
        await waitFor(() => expect(tl).toHaveTextContent('作者寫錯了'));
        const days = [...tl.querySelectorAll('li')].map((li) => li.textContent ?? '');
        expect(days[0]).toContain('2026-12-09'); // 新→舊
        expect(days.some((d) => d.includes('作者寫錯了'))).toBe(true);
        search = 'book=96mid1ogzk&vol=002';
    });
    it('元數據討論：工具條有返回閱讀，已處理的默認收起', async () => {
        search = 'book=96mid1ogzk&tab=meta';
        render(<DiscussContent />);
        expect(await screen.findByText('作者寫錯了')).toBeInTheDocument();
        expect(screen.getByTestId('meta-back')).toHaveAttribute('href', '/read/96mid1ogzk');
        expect(screen.getByRole('link', { name: '條目頁' })).toHaveAttribute('href', '/item/96mid1ogzk');
        search = 'book=96mid1ogzk&vol=002';
    });
});
