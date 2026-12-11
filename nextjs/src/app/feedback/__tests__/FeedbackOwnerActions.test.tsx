/**
 * 读者对自己反馈的操作：只有本机记着 editKey 的那条显示「修改／追加评论／删除」；
 * 处理完的只剩「追加评论」；公开的读者评论一律显示。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FeedbackExtras from '../FeedbackOwnerActions';
import { OWNER_KEYS_STORAGE, rememberEditKey } from '@/lib/feedback-owner';

const base = { id: 'fb_1_ab', content: '旧内容', status: 'pending' };

beforeEach(() => {
    localStorage.clear();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) }) as never;
});

describe('FeedbackExtras', () => {
    it('没有 editKey：不给操作按钮，但显示读者追加的评论', () => {
        render(<FeedbackExtras item={{ ...base, comments: [{ id: 'c1', at: '2026-12-10T00:00:00Z', text: '补充一句' }] }} onChanged={() => {}} />);
        expect(screen.getByText('补充一句')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '修改' })).not.toBeInTheDocument();
    });

    it('有 editKey：修改正文，带 editKey 发给后端并通知刷新', async () => {
        rememberEditKey('fb_1_ab', 'k'.repeat(24));
        const onChanged = jest.fn();
        render(<FeedbackExtras item={base} onChanged={onChanged} />);
        fireEvent.click(screen.getByRole('button', { name: '修改' }));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '新内容' } });
        fireEvent.click(screen.getByRole('button', { name: '保存' }));
        await waitFor(() => expect(onChanged).toHaveBeenCalled());
        const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
        expect(url).toBe('/api/feedback-owner');
        expect(JSON.parse(init.body)).toEqual({ action: 'edit', content: '新内容', id: 'fb_1_ab', editKey: 'k'.repeat(24) });
    });

    it('追加评论', async () => {
        rememberEditKey('fb_1_ab', 'k'.repeat(24));
        const onChanged = jest.fn();
        render(<FeedbackExtras item={base} onChanged={onChanged} />);
        fireEvent.click(screen.getByRole('button', { name: '追加评论' }));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '再说一点' } });
        fireEvent.click(screen.getByRole('button', { name: '发表' }));
        await waitFor(() => expect(onChanged).toHaveBeenCalled());
        expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toMatchObject({ action: 'comment', text: '再说一点' });
    });

    it('删除要二次确认；成功后忘掉本机 editKey', async () => {
        rememberEditKey('fb_1_ab', 'k'.repeat(24));
        const onChanged = jest.fn();
        render(<FeedbackExtras item={base} onChanged={onChanged} />);
        fireEvent.click(screen.getByRole('button', { name: '删除' }));
        expect(global.fetch).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: '确定删除' }));
        await waitFor(() => expect(onChanged).toHaveBeenCalled());
        expect(JSON.parse(localStorage.getItem(OWNER_KEYS_STORAGE)!)).toEqual({});
    });

    it('已处理完的只能追加评论', () => {
        rememberEditKey('fb_1_ab', 'k'.repeat(24));
        render(<FeedbackExtras item={{ ...base, status: 'resolved' }} onChanged={() => {}} />);
        expect(screen.queryByRole('button', { name: '修改' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '追加评论' })).toBeInTheDocument();
    });

    it('后端拒绝时显示它的话，不关表单', async () => {
        rememberEditKey('fb_1_ab', 'k'.repeat(24));
        global.fetch = jest.fn().mockResolvedValue({ ok: false, json: async () => ({ error: '这条反馈已经处理完' }) }) as never;
        const onChanged = jest.fn();
        render(<FeedbackExtras item={base} onChanged={onChanged} />);
        fireEvent.click(screen.getByRole('button', { name: '修改' }));
        fireEvent.click(screen.getByRole('button', { name: '保存' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('这条反馈已经处理完');
        expect(onChanged).not.toHaveBeenCalled();
    });
});
