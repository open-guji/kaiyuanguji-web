/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RefReviewClient, { cp } from '../RefReviewClient';

// 测试数据（非真实复核集）
const ROWS = [{ set: 'sj-ref2-test', pass: 'ref2', ref: '维基三家註', vol: '01', a: '3:1:2', u: 11, book_c: '傳', ref_c: '𫝊', ctx_book: '太史公傳曰', ctx_ref: '太史公𫝊曰' }];

describe('参校本二遍复核卡', () => {
    beforeEach(() => {
        global.fetch = jest.fn(async (_u: string, init?: { method?: string }) => init?.method === 'POST'
            ? ({ ok: true, status: 200, json: async () => ({ success: true }) })
            : ({ ok: true, status: 200, json: async () => ROWS })) as unknown as typeof fetch;
    });
    it('码位按原字显示', () => { expect(cp('𫝊')).toBe('U+2B74A'); });
    it('照参校字：kind=ref_review，带 a、u、ref_c，不带 item', async () => {
        render(<RefReviewClient book="995ejelvk0" vol="01" />);
        fireEvent.click(await screen.findByRole('button', { name: /照参校字/ }));
        await waitFor(() => expect(screen.getByText('已提交')).toBeTruthy());
        const post = (global.fetch as jest.Mock).mock.calls.find((c) => c[1]?.method === 'POST')!;
        const b = JSON.parse(post[1].body);
        expect(b).toMatchObject({ kind: 'ref_review', book: '995ejelvk0', vol: '01', a: '3:1:2', u: 11, choice: 'ref', ref_c: '𫝊', book_c: '傳' });
        expect(b.item).toBeUndefined();
    });
    it('另写一字：必须恰好一字才能提交，带 char', async () => {
        render(<RefReviewClient book="995ejelvk0" vol="01" />);
        const ok = await screen.findByRole('button', { name: '用这个字' });
        expect((ok as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(screen.getByLabelText('另写一字'), { target: { value: '傳' } });
        fireEvent.click(ok);
        await waitFor(() => expect(screen.getByText('已提交')).toBeTruthy());
        const post = (global.fetch as jest.Mock).mock.calls.find((c) => c[1]?.method === 'POST')!;
        expect(JSON.parse(post[1].body)).toMatchObject({ choice: 'char', char: '傳' });
    });
    it('没有数据时提示', async () => {
        (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 404, json: async () => null });
        render(<RefReviewClient book="x" vol="09" />);
        expect((await screen.findByRole('alert')).textContent).toContain('还没有');
    });
});
