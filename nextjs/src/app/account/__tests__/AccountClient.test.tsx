import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountClient from '../AccountClient';
import { __resetMemberCache } from '../../../lib/use-member';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));

const calls: { url: string; body?: string }[] = [];
function mockFetch(nickResult: { status: number; body: unknown }, me: unknown = { success: true, email: 'a@b.c', role: 'reader', joinedAt: 1700000000, nickname: '旧名', code: 'K7QM-2XR9' }) {
  calls.length = 0;
  (global as any).fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body });
    if (url === '/api/auth/nickname') return { ok: nickResult.status < 400, status: nickResult.status, json: async () => nickResult.body };
    return { ok: true, status: 200, json: async () => me };
  });
}
beforeEach(() => __resetMemberCache());

describe('/account 昵称设置', () => {
  it('显示当前昵称，改了才能点保存，保存成功提示「已保存」并提交新昵称', async () => {
    mockFetch({ status: 200, body: { success: true, nickname: '新名' } });
    render(<AccountClient />);
    const input = (await screen.findByLabelText('昵称')) as HTMLInputElement;
    expect(input.value).toBe('旧名');
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '新名' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText('已保存');
    expect(JSON.parse(calls.find((c) => c.url === '/api/auth/nickname')!.body!)).toEqual({ nickname: '新名' });
  });

  it('服务端拒绝时显示原因', async () => {
    mockFetch({ status: 400, body: { success: false, error: '昵称不能像邮箱或网址' } });
    render(<AccountClient />);
    const input = await screen.findByLabelText('昵称');
    fireEvent.change(input, { target: { value: 'a@b.com' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('不能像邮箱'));
  });
});

describe('/account 会员号', () => {
  it('显示会员号，点复制写入剪贴板并提示「已复制」', async () => {
    mockFetch({ status: 200, body: { success: true } });
    const writeText = jest.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AccountClient />);
    expect(await screen.findByText('K7QM-2XR9')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await screen.findByText('已复制');
    expect(writeText).toHaveBeenCalledWith('K7QM-2XR9');
  });
});

describe('/account 我的贡献', () => {
  const ME = {
    success: true, hidden: false, kinds: [{ id: 'vote_cell', label: '判字', points: 1 }], all: { points: 12, rank: 3, by_kind: { vote_cell: 12 } },
    month: { period: '2026-12', points: 5, rank: 2, by_kind: {} }, recent: [{ kind: 'vote_cell', points: 1, book: null, vol: null, ts: 1798716000 }],
  };
  const authMe = { success: true, email: 'a@b.c', role: 'reader', joinedAt: 1700000000, nickname: '旧名', code: 'K7QM-2XR9' };
  function mock(hiddenAfter = true) {
    calls.length = 0; sessionStorage.clear();
    (global as any).fetch = jest.fn(async (url: string, init?: { body?: string; method?: string }) => {
      calls.push({ url, body: init?.body });
      if (url.startsWith('/api/contrib-me')) {
        if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true, hidden: hiddenAfter }) };
        return { ok: true, status: 200, json: async () => ({ ...ME, hidden: calls.some((c) => c.body === '{"hidden":true}') }) };
      }
      return { ok: true, status: 200, json: async () => authMe };
    });
  }
  it('打开账号页自动取一次，显示累计与本月分数；取消勾选「在贡献榜显示我」会提交 hidden', async () => {
    mock();
    render(<AccountClient />);
    const card = await screen.findByTestId('account-contrib');
    expect(card.textContent).toContain('12');
    expect(card.textContent).toContain('第 3 名');
    expect(calls.filter((c) => c.url.startsWith('/api/contrib-me'))).toHaveLength(1);
    const box = screen.getByLabelText('在貢獻榜顯示我') as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(calls.some((c) => c.body === '{"hidden":true}')).toBe(true));
    await waitFor(() => expect((screen.getByLabelText('在貢獻榜顯示我') as HTMLInputElement).checked).toBe(false));
  });
});
