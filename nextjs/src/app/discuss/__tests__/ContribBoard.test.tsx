/**
 * 貢獻榜：榜單頁（累計／本月）、書內榜、「看我的名次」只在有登錄提示時出現且點了才調邊緣接口；賬號頁「我的貢獻」。
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DiscussContent from '../DiscussContent';
import { resetActiveBooksCache } from '../useActiveBooks';
import { setLoginHint } from '@/lib/member-hint';

let search = 'board=rank';
jest.mock('next/navigation', () => ({
    useSearchParams: () => new URLSearchParams(search),
    useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('@/components/common/SourceContext', () => ({ useSource: () => ({ source: 'cos' }) }));
jest.mock('@/lib/transport', () => ({ getTransport: () => ({ getEntry: async () => ({ title: '欽定四庫全書總目' }) }) }));
jest.mock('@/components/proof/ProofingPanel', () => ({ ProofingPanel: () => <div data-testid="proofing-stub" /> }));
jest.mock('../ReaderOpinions', () => ({ AllReaderOpinions: () => null, ReaderOpinions: () => null }));
jest.mock('@/lib/discussReply', () => ({ replyCounts: async () => ({}) }));

const KINDS = [{ id: 'meta_propose', label: '元數據', points: 5 }, { id: 'text_fix', label: '文字', points: 2 }, { id: 'vote_cell', label: '判字', points: 1 }];
const BOARD = { kinds: KINDS, generated_at: 1798716751524, rows: [{ rank: 1, name: '九日流光琖', points: 296, by_kind: { text_fix: 2, vote_cell: 292 } }, { rank: 2, name: '麦冬', points: 18, by_kind: { vote_cell: 16, text_fix: 1 } }] };
const ME = { success: true, hidden: false, kinds: KINDS, all: { points: 18, rank: 2, by_kind: {} }, month: { period: '2026-12', points: 18, rank: 2, by_kind: {} }, book: { id: 'abc1234567', points: 3, rank: 1, by_kind: {} }, recent: [] };
let urls: string[] = [];
beforeEach(() => {
    urls = []; search = 'board=rank'; sessionStorage.clear(); setLoginHint(false); resetActiveBooksCache();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        const u = String(url); urls.push(u);
        const body = u.includes('/v1/web/contrib/board') ? BOARD : u.startsWith('/api/contrib-me') ? ME : u.startsWith('/api/discuss') ? { success: true, books: [], items: [] } : { success: true, items: [] };
        return { ok: true, status: 200, json: async () => body };
    });
});

describe('貢獻榜頁', () => {
    it('列出榜單，列跟著榜單自帶的事件類型走；匿名讀者不調邊緣接口、不出現「看我的名次」', async () => {
        render(<DiscussContent />);
        await screen.findByTestId('contrib-table');
        expect(screen.getByText('九日流光琖')).toBeTruthy();
        for (const l of ['元數據', '文字', '判字']) expect(screen.getAllByText(l).length).toBeGreaterThan(0);
        expect(screen.queryByText('看我的名次')).toBeNull();
        expect(urls.some((u) => u.includes('contrib-me'))).toBe(false);
        expect(urls.find((u) => u.includes('/v1/web/contrib/board'))).toContain('scope=total');
    });
    it('切到「本月」換取本月榜', async () => {
        render(<DiscussContent />);
        await screen.findByTestId('contrib-table');
        fireEvent.click(screen.getByRole('tab', { name: '本月' }));
        await waitFor(() => expect(urls.some((u) => u.includes('scope=month'))).toBe(true));
    });
    it('有登錄提示：出現按鈕，但點之前仍不調邊緣接口；點一次才調一次', async () => {
        setLoginHint(true);
        render(<DiscussContent />);
        const btn = await screen.findByText('看我的名次');
        await screen.findByTestId('contrib-table');
        expect(urls.some((u) => u.includes('contrib-me'))).toBe(false);
        fireEvent.click(btn);
        await screen.findByTestId('contrib-my-line');
        expect(urls.filter((u) => u.includes('contrib-me'))).toHaveLength(1);
        expect(screen.getByTestId('contrib-my-line').textContent).toContain('第 2 名');
    });
});

describe('書內榜', () => {
    it('書內討論頁底部有本書榜，取 scope=book；匿名不調邊緣接口', async () => {
        search = 'book=abc1234567';
        render(<DiscussContent />);
        await screen.findByTestId('contrib-book');
        await screen.findByTestId('contrib-table');
        expect(urls.find((u) => u.includes('/v1/web/contrib/board'))).toContain('scope=book&book=abc1234567');
        expect(urls.some((u) => u.includes('contrib-me'))).toBe(false);
    });
});
