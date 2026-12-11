/**
 * 讨论历史：登录会员看到自己的判字、改字、讨论、反馈；未登录提示登录；分类筛选。
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DiscussContent from '../DiscussContent';
import { resetActiveBooksCache } from '../useActiveBooks';

jest.mock('next/navigation', () => ({
    useSearchParams: () => new URLSearchParams('board=history'),
    useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('@/components/common/SourceContext', () => ({ useSource: () => ({ source: 'cos' }) }));
jest.mock('@/lib/transport', () => ({ getTransport: () => ({ getEntry: async () => ({ title: '欽定四庫全書總目' }) }) }));
let member: { status: string } = { status: 'member' };
jest.mock('@/lib/use-member', () => ({ useMember: () => ({ state: member.status === 'member' ? { status: 'member', member: { email: 'a@x.com', role: 'reader', code: 'K7QM-2XR9' } } : { status: member.status } }) }));

const HIST = {
    success: true, total: 4, offset: 0,
    items: [
        { t: 'feedback', ts: 1796800000000, book: '', id: 'fb_1', type: 'suggestion', status: 'pending', content: '建议增加历史', reply: '收到' },
        { t: 'reply', ts: 1796700000000, book: '96mid1ogzk', vol: '002', target: 'item~pi_0123456789ab', text: '我看是己' },
        { t: 'fix', ts: 1796600000000, book: '96mid1ogzk', vol: '002', kind: 'char', old: '己', new: '已', note: '' },
        { t: 'vote', ts: 1796500000000, book: '96mid1ogzk', vol: '002', choice: 'char', char: '於', item: 'pi_0123456789ab' },
    ],
};
const urls: string[] = [];
beforeEach(() => {
    urls.length = 0; member = { status: 'member' };
    resetActiveBooksCache();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        const u = String(url); urls.push(u);
        if (u.startsWith('/api/my-history')) return { ok: true, status: 200, json: async () => HIST };
        if (u.startsWith('/api/discuss')) return { ok: true, status: 200, json: async () => ({ success: true, books: [] }) };
        return { ok: true, status: 200, json: async () => ({ success: true, items: [] }) };
    });
});

describe('讨论历史', () => {
    it('登录会员：列出自己的反馈、讨论、改字、判字，新→旧，链接指回那本书', async () => {
        render(<DiscussContent />);
        const list = await screen.findByTestId('history-list');
        expect(list.children).toHaveLength(4);
        expect(screen.getByText('判字：选了「於」')).toBeInTheDocument();
        expect(screen.getByText('改字：「己」→「已」')).toBeInTheDocument();
        expect(screen.getByText('我看是己')).toBeInTheDocument();
        expect(screen.getByText('站方回复：收到')).toBeInTheDocument();
        await waitFor(() => expect(screen.getAllByText(/欽定四庫全書總目/)[0].closest('a')).toHaveAttribute('href', '/discuss?book=96mid1ogzk&vol=002'));
        expect(urls.some((u) => u.startsWith('/api/my-history?limit=50'))).toBe(true);
    });
    it('按类筛选', async () => {
        render(<DiscussContent />);
        await screen.findByTestId('history-list');
        fireEvent.click(screen.getByRole('tab', { name: /^判字/ }));
        expect(screen.getByTestId('history-list').children).toHaveLength(1);
    });
    it('未登录：提示登录，不请求历史', async () => {
        member = { status: 'anon' };
        render(<DiscussContent />);
        expect(await screen.findByTestId('history-login')).toBeInTheDocument();
        expect(urls.some((u) => u.startsWith('/api/my-history'))).toBe(false);
    });
    it('读不到：提示稍后再试', async () => {
        (global.fetch as jest.Mock).mockImplementation(async (u: string) => (String(u).startsWith('/api/my-history') ? { ok: false, status: 503, json: async () => null } : { ok: true, status: 200, json: async () => ({ success: true, items: [], books: [] }) }));
        render(<DiscussContent />);
        expect(await screen.findByRole('alert')).toHaveTextContent('暂时读不到');
    });
});
