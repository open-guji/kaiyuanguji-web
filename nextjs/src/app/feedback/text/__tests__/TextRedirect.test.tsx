import { render, screen } from '@testing-library/react';
import TextRedirect from '../TextRedirect';

let search = '';
const replace = jest.fn();
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search), useRouter: () => ({ replace }) }));

describe('旧整册意见页 /feedback/text 跳转到讨论区', () => {
    beforeEach(() => replace.mockReset());

    it('带着书号与册号跳到讨论区该书该册', () => {
        search = 'book=96mid1ogzk&vol=002';
        render(<TextRedirect />);
        expect(replace).toHaveBeenCalledWith('/discuss?book=96mid1ogzk&vol=002');
        expect(screen.getByRole('link', { name: /沒有跳轉請點這裏/ })).toHaveAttribute('href', '/discuss?book=96mid1ogzk&vol=002');
    });
    it('只有书号：跳到该书；缺书号或书号不合格：跳讨论区首页', () => {
        search = 'book=96mid1ogzk';
        render(<TextRedirect />);
        expect(replace).toHaveBeenLastCalledWith('/discuss?book=96mid1ogzk');
        search = 'vol=002';
        render(<TextRedirect />);
        expect(replace).toHaveBeenLastCalledWith('/discuss');
        search = 'book=../x';
        render(<TextRedirect />);
        expect(replace).toHaveBeenLastCalledWith('/discuss');
    });
});
