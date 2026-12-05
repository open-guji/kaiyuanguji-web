/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import UnkDescClient from '../UnkDescClient';

describe('补描述卡', () => {
    beforeEach(() => { global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) })) as unknown as typeof fetch; });
    it('每格一张卡；选「认不出」写描述后提交 kind=unk_desc，带 a、u，不带 item', async () => {
        render(<UnkDescClient />);
        const cards = screen.getAllByTestId('unk-card');
        expect(cards.length).toBe(44);
        const first = cards[0];
        fireEvent.click(first.querySelector('input[type=radio]')!);
        fireEvent.change(first.querySelector('input[type=text], input:not([type])')!, { target: { value: '左王右旦' } });
        fireEvent.click(first.querySelector('button')!);
        await waitFor(() => expect(first.querySelector('button')!.textContent).toBe('已提交'));
        const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
        expect(body).toMatchObject({ kind: 'unk_desc', choice: 'unrec', unk: '左王右旦' });
        expect(body.u).toBeGreaterThan(0);
        expect(body.a).toMatch(/:/);
        expect(body.item).toBeUndefined();
    });
});
