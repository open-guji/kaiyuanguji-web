/** @jest-environment node */
import { cleanNickname, decideMember, loginMember, readMember, safeNext, signSession } from '../ba-members.ssr';

const ROW = { code: 'K7QM2XR9', role: 'editor', token_version: 3, verified: 1, nickname: '子云', uid_alias: null, joined_at: 5, invited_by: 'adm', removed_at: null };
function mockFetch(handler: (url: string, init?: RequestInit) => { status: number; body?: unknown }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return calls;
}
beforeEach(() => { process.env.WEB_INBOX_TOKEN = 't'; process.env.WEB_INBOX_URL = 'https://w.test'; });

describe('ba-members 桥接', () => {
  test('活成员：登录；非成员：注册关则拒绝，开则注册；被移除不能自助回来', () => {
    expect(decideMember({ role: 'editor', tokenVersion: 3 }, false).action).toBe('login');
    expect(decideMember(null, false).action).toBe('blocked');
    expect(decideMember(null, true).action).toBe('register');
    expect(decideMember({ role: '', _deleted: true, tokenVersion: 2 }, true).action).toBe('blocked');
  });
  test('readMember：Worker 行转成旧记录形状；没有 404 → null；被移除带 _deleted', async () => {
    const calls = mockFetch((url) => (url.includes('email=a%40x.cn') ? { status: 200, body: { member: ROW } } : url.includes('email=gone') ? { status: 200, body: { member: { ...ROW, removed_at: 9 } } } : { status: 404 }));
    expect(await readMember('a@x.cn')).toEqual({ role: 'editor', tokenVersion: 3, verified: true, code: 'K7QM2XR9', joinedAt: 5, nickname: '子云', invitedBy: 'adm' });
    expect(await readMember('none@x.cn')).toBeNull();
    expect(await readMember('gone@x.cn')).toMatchObject({ _deleted: true });
    expect(calls[0].url).toBe('https://w.test/v1/members?email=a%40x.cn');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer t');
  });
  test('loginMember：POST op=login，带 allow_register 与昵称；Worker 出错就抛', async () => {
    const calls = mockFetch(() => ({ status: 200, body: { action: 'register', member: ROW } }));
    const r = await loginMember('a@x.cn', true, '子云');
    expect(r.action).toBe('register');
    expect(r.member).toMatchObject({ tokenVersion: 3, code: 'K7QM2XR9' });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ op: 'login', email: 'a@x.cn', allow_register: true, nickname: '子云' });
    mockFetch(() => ({ status: 503 }));
    await expect(loginMember('a@x.cn', true)).rejects.toThrow('503');
  });
  test('昵称清洗与限长，邮箱形态不收', () => {
    expect(cleanNickname('  子 \n 云  ')).toBe('子 云');
    expect(cleanNickname('一二三四五六七八九十一二三四五六七八九十廿')).toBe('一二三四五六七八九十一二三四五六七八九十');
    expect(cleanNickname('a@b.com')).toBeUndefined();
    expect(cleanNickname('   ')).toBeUndefined();
    expect(cleanNickname(null)).toBeUndefined();
  });
  test('safeNext 只收站内相对路径', () => {
    expect(safeNext('/read/x?a=1')).toBe('/read/x?a=1');
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil', null, '']) expect(safeNext(bad as string | null)).toBe('/');
  });
  test('JWT 结构', async () => {
    const t = await signSession('a@b.com', 2, 's', 1000);
    const p = JSON.parse(Buffer.from(t.split('.')[1], 'base64').toString());
    expect(p).toEqual({ sub: 'a@b.com', iat: 1000, exp: 1000 + 180 * 24 * 3600, tv: 2 });
  });
});
