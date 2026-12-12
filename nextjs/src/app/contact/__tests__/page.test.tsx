jest.mock('next/navigation', () => ({
    permanentRedirect: jest.fn(() => {
        throw new Error('NEXT_REDIRECT');
    }),
}));

import { permanentRedirect } from 'next/navigation';
import ContactPage, { dynamic } from '../page.ssr';

// 9-30 反馈（overview#322）：联系页并进关于页，旧地址 308 到 /about#contact
describe('/contact', () => {
    it('永久跳转到关于页的「联系我们」一节', () => {
        expect(() => ContactPage()).toThrow('NEXT_REDIRECT');
        expect(permanentRedirect).toHaveBeenCalledWith('/about#contact');
    });

    it('按请求渲染（force-dynamic），否则构建期预渲染成静态页、线上回 200 不回 308', () => {
        expect(dynamic).toBe('force-dynamic');
    });
});
