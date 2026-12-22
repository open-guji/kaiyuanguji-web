/**
 * @jest-environment jsdom
 *
 * 登录提示：匿名读者不再每页打 /api/auth/me；有登录提示、或没查过的老读者照常查。
 */
import { ANON_TTL_MS, ANON_UNTIL_KEY, canSkipMemberCheck, clearAnonymousMark, hasLoginHint, markAnonymous, setLoginHint } from '../member-hint';
import { __resetMemberCache, useMember } from '../use-member';
import { renderHook, waitFor } from '@testing-library/react';

beforeEach(() => {
    setLoginHint(false);
    clearAnonymousMark();
    __resetMemberCache();
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn();
});

describe('member-hint', () => {
    it('没提示也没匿名标记：不能跳过（老读者第一次）', () => {
        expect(canSkipMemberCheck()).toBe(false);
    });
    it('匿名标记未过期且没有登录提示：可以跳过；过期后不能', () => {
        markAnonymous(1_000);
        expect(canSkipMemberCheck(1_000 + ANON_TTL_MS - 1)).toBe(true);
        expect(canSkipMemberCheck(1_000 + ANON_TTL_MS + 1)).toBe(false);
    });
    it('有登录提示时，匿名标记不起作用（刚登录的人不会被挡住）', () => {
        markAnonymous();
        setLoginHint(true);
        expect(hasLoginHint()).toBe(true);
        expect(canSkipMemberCheck()).toBe(false);
    });
});

describe('useMember 对 /api/auth/me 的调用', () => {
    const fetchMock = () => (global as unknown as { fetch: jest.Mock }).fetch;

    it('第一次（没标记）查一次；401 后写匿名标记，同一浏览器下次不再查', async () => {
        fetchMock().mockResolvedValue({ status: 401, json: async () => ({ success: false }) });
        const a = renderHook(() => useMember());
        await waitFor(() => expect(a.result.current.state.status).toBe('anon'));
        expect(fetchMock()).toHaveBeenCalledTimes(1);
        expect(Number(localStorage.getItem(ANON_UNTIL_KEY))).toBeGreaterThan(Date.now());
        // 模拟同一浏览器的下一次页面加载：内存缓存没了，localStorage／cookie 还在
        const mark = localStorage.getItem(ANON_UNTIL_KEY) as string;
        __resetMemberCache();
        localStorage.setItem(ANON_UNTIL_KEY, mark);
        const b = renderHook(() => useMember());
        await waitFor(() => expect(b.result.current.state.status).toBe('anon'));
        expect(fetchMock()).toHaveBeenCalledTimes(1);
    });

    it('200 登录：写登录提示、清匿名标记；之后每页照常查', async () => {
        markAnonymous(Date.now() - ANON_TTL_MS - 10); // 已过期
        fetchMock().mockResolvedValue({ status: 200, json: async () => ({ success: true, email: 'a@b.cn', role: 'reader' }) });
        const a = renderHook(() => useMember());
        await waitFor(() => expect(a.result.current.state.status).toBe('member'));
        expect(hasLoginHint()).toBe(true);
        expect(localStorage.getItem(ANON_UNTIL_KEY)).toBeNull();
        __resetMemberCache();
        setLoginHint(true); // 下一次页面加载：cookie 还在
        const b = renderHook(() => useMember());
        await waitFor(() => expect(b.result.current.state.status).toBe('member'));
        expect(fetchMock()).toHaveBeenCalledTimes(2);
    });
});
