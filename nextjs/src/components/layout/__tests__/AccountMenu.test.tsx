import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountMenu from '../AccountMenu';
import { __resetMemberCache } from '../../../lib/use-member';
import { setLoginHint } from '../../../lib/member-hint';

function mockMe(status: number, body: unknown) {
  (global as any).fetch = jest.fn(async () => ({ status, json: async () => body }));
}
let mockPath = '/';
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }));
beforeEach(() => { __resetMemberCache(); mockPath = '/'; });

describe('AccountMenu（顶栏账号入口）', () => {
  it('未登录：显示「登录」按钮，点开在下方弹出邮箱框，Esc 关闭', async () => {
    mockMe(401, { success: false });
    render(<AccountMenu />);
    const btn = await screen.findByRole('button', { name: '登录' });
    expect((global as any).fetch).not.toHaveBeenCalled(); // 没有登录提示：打开页面不查 /api/auth/me
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(screen.getByRole('dialog', { name: '登录' })).toBeTruthy();
    expect(screen.getByLabelText('邮箱')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('已登录（有登录提示）：换成人形图标，指向 /account', async () => {
    setLoginHint(true);
    mockMe(200, { success: true, email: 'a@b.c', role: 'reader' });
    render(<AccountMenu />);
    const link = await waitFor(() => screen.getByRole('link', { name: '我的账号' }));
    expect(link.getAttribute('href')).toBe('/account');
    expect(screen.queryByRole('button', { name: '登录' })).toBeNull();
  });

  it('老成员没有登录提示：显示「登录」，点它先核实一次，会话还在就恢复成登录态', async () => {
    mockMe(200, { success: true, email: 'a@b.c', role: 'reader' });
    render(<AccountMenu />);
    const btn = await screen.findByRole('button', { name: '登录' });
    expect((global as any).fetch).not.toHaveBeenCalled();
    fireEvent.click(btn);
    await waitFor(() => screen.getByRole('link', { name: '我的账号' }));
    expect((global as any).fetch).toHaveBeenCalledTimes(1);
  });

  it('校对／讨论等页面：没有登录提示也核实一次，老成员直接显示登录态', async () => {
    mockPath = '/proofing/96mid1ogzk';
    mockMe(200, { success: true, email: 'a@b.c', role: 'reviewer' });
    render(<AccountMenu />);
    await waitFor(() => screen.getByRole('link', { name: '我的账号' }));
    expect((global as any).fetch).toHaveBeenCalledTimes(1);
  });
});
