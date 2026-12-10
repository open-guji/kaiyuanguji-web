/**
 * 讨论区 /discuss：书内页的条目卡（候选点选投票、同意／回复）与一段类读者意见。
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DiscussContent from '../DiscussContent';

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
// 嵌入的原校对页本身有自己的测试；这里只验证讨论区给卡片挂上讨论、目录链接指回讨论区
jest.mock('@/app/proofing/[book]/[vol]/ProofingClient', () => ({
    ProofingEmbedded: (p: { book: string; vol: string; hrefOf: (v: string) => string; renderExtra: (c: { item?: string; vol?: string }) => React.ReactNode }) => (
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
const FIXES = { success: true, volumes: { '002': [{ kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'punct', old: '士林', new: '士，林', who: 'aaaaaa', ts: 1 }] }, threads: { '002': { 'span~3:1:5~3:1:6~punct': { agree: 1, disagree: 0, replies: [] } } } };

const posts: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
    posts.length = 0;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init?: { body?: string }) => {
        const u = String(url);
        if (init?.body) { posts.push({ url: u, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ success: true }) }; }
        if (u.startsWith('/api/discuss')) return { ok: true, status: 200, json: async () => LIST };
        if (u.startsWith('/api/feedback')) return { ok: true, status: 200, json: async () => ({ success: true, items: [{ id: 'f1', type: 'bug', status: 'pending', content: '作者写错了', createdAt: '2026-12-01T00:00:00Z' }] }) };
        if (u.startsWith('/api/fixes')) return { ok: true, status: 200, json: async () => FIXES };
        return { ok: false, status: 404, json: async () => null };
    });
});

describe('讨论区书内页', () => {
    it('文本讨论＝嵌入原校对页，目录链接留在讨论区', async () => {
        render(<DiscussContent />);
        const emb = await screen.findByTestId('embedded-proofing');
        expect(emb).toHaveAttribute('data-vol', '002');
        expect(emb).toHaveAttribute('data-href', '/discuss?book=96mid1ogzk&vol=003');
        expect((global.fetch as jest.Mock).mock.calls.some((c) => String(c[0]) === '/api/discuss?book=96mid1ogzk&threads=1')).toBe(true);
    });
    it('同意按钮当场加一并写 item~ 目标；回复要称呼', async () => {
        render(<DiscussContent />);
        const agree = await screen.findByRole('button', { name: '同意 2' });
        await act(async () => { fireEvent.click(agree); });
        expect(await screen.findByRole('button', { name: '同意 3' })).toBeInTheDocument();
        expect(posts.find((p) => p.url === '/api/thread')!.body).toMatchObject({ book_id: '96mid1ogzk', volume: '2', target: 'item~pi_0123456789ab', stance: 'agree' });
        fireEvent.click(screen.getByRole('button', { name: /回复 1/ }));
        expect(screen.getByText(/我看是己/)).toBeInTheDocument();
        const send = screen.getByRole('button', { name: '发送' });
        expect(send).toBeDisabled();
        fireEvent.change(screen.getByLabelText('称呼'), { target: { value: '乙' } });
        fireEvent.change(screen.getByLabelText('回复内容'), { target: { value: '同意' } });
        await act(async () => { fireEvent.click(send); });
        expect(posts.filter((p) => p.url === '/api/thread').pop()!.body).toMatchObject({ stance: 'reply', name: '乙', text: '同意' });
    });
    it('选了册时列出读者的一段类意见，可点同意写原来的 span 目标', async () => {
        render(<DiscussContent />);
        const card = await screen.findByTestId('discuss-span-card');
        expect(card).toHaveTextContent('标点');
        expect(card).toHaveTextContent('士，林');
        const agree = card.querySelector('button[aria-pressed]') as HTMLButtonElement;
        await act(async () => { fireEvent.click(agree); });
        await waitFor(() => expect(posts.some((p) => p.url === '/api/thread' && p.body.target === 'span~3:1:5~3:1:6~punct')).toBe(true));
    });
    it('元数据页签：按这本书读公开反馈', async () => {
        search = 'book=96mid1ogzk&tab=meta';
        render(<DiscussContent />);
        expect(await screen.findByText('作者写错了')).toBeInTheDocument();
        expect((global.fetch as jest.Mock).mock.calls.some((c) => String(c[0]).includes('resourceId=96mid1ogzk'))).toBe(true);
        expect(screen.getByRole('button', { name: '提一条元数据反馈' })).toBeInTheDocument();
        search = 'book=96mid1ogzk&vol=002';
    });
    it('版块讨论：左边板块导航，右边该板块的意见；按类型筛', async () => {
        search = 'board=bug';
        render(<DiscussContent />);
        expect(screen.getAllByRole('link', { name: '← 讨论区' })[0]).toHaveAttribute('href', '/discuss');
        expect(screen.getByRole('link', { name: '功能建议' })).toHaveAttribute('href', '/discuss?board=suggestion');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('内容有误／功能问题');
        expect(await screen.findByText('作者写错了')).toBeInTheDocument();
        search = 'book=96mid1ogzk&vol=002';
    });
});
