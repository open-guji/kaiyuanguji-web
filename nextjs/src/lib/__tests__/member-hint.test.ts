/**
 * @jest-environment jsdom
 *
 * 登录提示：没有登录提示（kyg_in）的浏览器不打 /api/auth/me；要核实的页面与顶栏「登录」点开前才查。
 */
import { hasLoginHint, setLoginHint } from '../member-hint';
import { __resetMemberCache, useMember } from '../use-member';
import { act, renderHook, waitFor } from '@testing-library/react';

const fetchMock = () => (global as unknown as { fetch: jest.Mock }).fetch;

beforeEach(() => {
    __resetMemberCache();
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn();
});

describe('member-hint', () => {
    it('提示读写：写入后读得到，清除后读不到', () => {
        expect(hasLoginHint()).toBe(false);
        setLoginHint(true);
        expect(hasLoginHint()).toBe(true);
        setLoginHint(false);
        expect(hasLoginHint()).toBe(false);
    });
});

describe('useMember 对 /api/auth/me 的调用', () => {
    it('没有登录提示：当匿名，一次都不打 /api/auth/me', async () => {
        const a = renderHook(() => useMember());
        await waitFor(() => expect(a.result.current.state.status).toBe('anon'));
        expect(fetchMock()).not.toHaveBeenCalled();
    });

    it('有登录提示：照常查；200 时仍是会员', async () => {
        setLoginHint(true);
        fetchMock().mockResolvedValue({ status: 200, json: async () => ({ success: true, email: 'a@b.cn', role: 'reader' }) });
        const a = renderHook(() => useMember());
        await waitFor(() => expect(a.result.current.state.status).toBe('member'));
        expect(fetchMock()).toHaveBeenCalledTimes(1);
        expect(hasLoginHint()).toBe(true);
    });

    it('有登录提示但会话已失效（401）：清掉提示，之后不再查', async () => {
        setLoginHint(true);
        fetchMock().mockResolvedValue({ status: 401, json: async () => ({ success: false }) });
        const a = renderHook(() => useMember());
        await waitFor(() => expect(a.result.current.state.status).toBe('anon'));
        expect(hasLoginHint()).toBe(false);
        __resetMemberCache();
        const b = renderHook(() => useMember());
        await waitFor(() => expect(b.result.current.state.status).toBe('anon'));
        expect(fetchMock()).toHaveBeenCalledTimes(1);
    });

    it('verify：没有提示也查一次；200 时写回提示（12-22 前登录的老成员恢复）', async () => {
        fetchMock().mockResolvedValue({ status: 200, json: async () => ({ success: true, email: 'a@b.cn', role: 'reader' }) });
        const a = renderHook(() => useMember({ verify: true }));
        await waitFor(() => expect(a.result.current.state.status).toBe('member'));
        expect(fetchMock()).toHaveBeenCalledTimes(1);
        expect(hasLoginHint()).toBe(true);
    });

    it('先在顶栏当匿名、再站内跳到要核实的页面：会补查一次，不沿用没查过的结果', async () => {
        fetchMock().mockResolvedValue({ status: 200, json: async () => ({ success: true, email: 'a@b.cn', role: 'reader' }) });
        const bar = renderHook(() => useMember());
        await waitFor(() => expect(bar.result.current.state.status).toBe('anon'));
        expect(fetchMock()).not.toHaveBeenCalled();
        const page = renderHook(() => useMember({ verify: true }));
        await waitFor(() => expect(page.result.current.state.status).toBe('member'));
        expect(fetchMock()).toHaveBeenCalledTimes(1);
    });

    it('recheck：顶栏没提示时点「登录」才查，查到会员就换成会员态', async () => {
        fetchMock().mockResolvedValue({ status: 200, json: async () => ({ success: true, email: 'a@b.cn', role: 'reader' }) });
        const a = renderHook(() => useMember());
        await waitFor(() => expect(a.result.current.state.status).toBe('anon'));
        await act(async () => { await a.result.current.recheck(); });
        expect(a.result.current.state.status).toBe('member');
        expect(fetchMock()).toHaveBeenCalledTimes(1);
    });
});
