import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PostCard from '../PostCard';
import { formatReplyTime } from '../ReplyThread';

jest.mock('@/lib/use-member', () => ({ useMember: () => ({ state: { status: 'anon' } }) }));

const ROWS = [
    { id: 'dr_000000000001', name: '读者', member: '', text: '补充一点', ts: Date.parse('2026-12-02T10:00:00'), edited_ts: null, staff: false },
    { id: 'dr_000000000002', name: '站方', member: '', text: '已记录，待安排', ts: Date.parse('2026-12-03T09:30:00'), edited_ts: null, staff: true },
];
const posts: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
    posts.length = 0;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init?: { body?: string }) => {
        if (init?.body) {
            const body = JSON.parse(init.body);
            posts.push({ url, body });
            return { ok: true, status: 200, json: async () => ({ success: true, reply: { id: 'dr_000000000003', name: body.name, member: '', text: body.text, ts: Date.now(), edited_ts: null, staff: false } }) };
        }
        return { ok: true, status: 200, json: async () => ({ success: true, replies: ROWS }) };
    });
});

describe('PostCard', () => {
    it('收起：正文限行，只有「展开 · N 条回复」，不读回复；点开才读，按时间排，站方带标记', async () => {
        render(<PostCard id="fb_1796974925432_62po" body="很长的意见" replyHint={2} head={<span>功能建议</span>} />);
        const card = screen.getByTestId('post-card');
        expect(card).toHaveAttribute('data-open', 'false');
        expect(screen.getByTestId('post-body').getAttribute('style')).toContain('-webkit-box');   // 限行（jsdom 不认 line-clamp，只验盒模型与 overflow）
        expect(screen.getByTestId('post-body').getAttribute('style')).toContain('overflow: hidden');
        expect(screen.getByRole('button', { name: '展开 · 2 条回复' })).toBeInTheDocument();
        expect(global.fetch).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(screen.getByTestId('post-toggle')); });
        const items = await screen.findAllByTestId('reply-item');
        expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('补充一点'), expect.stringContaining('已记录，待安排')]);
        expect(items[1]).toHaveTextContent('站方');
        expect(items[0]).not.toHaveTextContent('站方');
        expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('/api/discuss-reply?ref_kind=feedback&ref_id=fb_1796974925432_62po');
        expect(screen.getByRole('button', { name: '收起' })).toBeInTheDocument();
    });
    it('默认展开（版块里）：直接显示全文与回复，并可写回复', async () => {
        render(<PostCard id="fb_1" body="全文" defaultOpen head={<span>x</span>} />);
        expect(screen.getByTestId('post-card')).toHaveAttribute('data-open', 'true');
        await screen.findAllByTestId('reply-item');
        fireEvent.change(screen.getByLabelText('称呼'), { target: { value: '乙' } });
        fireEvent.change(screen.getByLabelText('回复内容'), { target: { value: '我也这么看' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })); });
        await waitFor(() => expect(screen.getAllByTestId('reply-item')).toHaveLength(3));
        expect(posts[0].body).toMatchObject({ op: 'add', ref_kind: 'feedback', ref_id: 'fb_1', name: '乙', text: '我也这么看' });
        expect(screen.getAllByTestId('reply-item')[2]).toHaveTextContent('我也这么看');
    });
});

describe('formatReplyTime', () => {
    it('今年只写月日时分，跨年带年份', () => {
        const now = new Date('2026-12-11T12:00:00');
        expect(formatReplyTime(Date.parse('2026-12-02T10:05:00'), now)).toBe('12-02 10:05');
        expect(formatReplyTime(Date.parse('2025-01-02T10:05:00'), now)).toBe('2025-01-02 10:05');
    });
});
