// Better Auth ↔ 现有成员体系的桥：成员记录在认证库 openguji-auth 的 member 表（12-13 起，经 Worker /v1/members；原先是中心库 web_inbox kind=kv 的 member:<邮箱>）。
// 会话仍是现有的 HS256 JWT cookie（session），所以 /api/auth/me、/admin、/oauth 都不用改，老成员邮箱相同即「平移」。
// 注册／验证／发会员号／tokenVersion 都在 Worker 里一次原子完成（login），这里只做读和判断。
import { inboxBaseToken } from './ba-config.ssr';

export const COOKIE_MAX_AGE = 180 * 24 * 3600;
export type Member = { role: string; joinedAt?: number; invitedBy?: string; tokenVersion?: number; verified?: boolean; uid?: string; code?: string; nickname?: string; _deleted?: boolean };

type Row = { role: string; token_version: number; verified: number; code: string; nickname?: string | null; uid_alias?: string | null; joined_at: number; invited_by?: string | null; removed_at?: number | null };
// Worker 行 → 旧记录形状（被移除的带 _deleted），调用方的判断不用改
const toMember = (r: Row): Member => ({
  role: r.role, tokenVersion: r.token_version, verified: !!r.verified, code: r.code, joinedAt: r.joined_at,
  ...(r.nickname ? { nickname: r.nickname } : {}), ...(r.uid_alias ? { uid: r.uid_alias } : {}), ...(r.invited_by ? { invitedBy: r.invited_by } : {}),
  ...(r.removed_at ? { _deleted: true } : {}),
});

async function membersFetch(qs: string, init?: RequestInit) {
  const { base, token } = inboxBaseToken();
  if (!token) throw new Error('成员库没有令牌');
  const res = await fetch(`${base}/v1/members${qs}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init?.headers || {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`成员库 HTTP ${res.status}`);
  return res.json();
}

export async function readMember(email: string): Promise<Member | null> {
  const out = await membersFetch(`?${new URLSearchParams({ email })}`);
  return out?.member ? toMember(out.member) : null;
}

/** 魔法链接验证通过后登录：已有且未移除→标已验证；没有且开放注册→新建为 reader 并发会员号；被移除→blocked。一次调用原子完成。 */
export async function loginMember(email: string, allowRegister: boolean, nickname?: string): Promise<{ action: 'login' | 'register' | 'blocked'; member?: Member }> {
  const out = await membersFetch('', { method: 'POST', body: JSON.stringify({ op: 'login', email, allow_register: allowRegister, ...(nickname ? { nickname } : {}) }) });
  if (!out) throw new Error('成员库没有响应');
  return { action: out.action, ...(out.member ? { member: toMember(out.member) } : {}) };
}

/** 已存在且未被移除＝活成员；被管理员移除（墓碑）的邮箱不允许自助注册回来，要管理员重新邀请。 */
export type Decision = { action: 'login' | 'register' | 'blocked'; member?: Member };
export function decideMember(existing: Member | null, registrationIsOpen: boolean): Decision {
  if (existing && existing._deleted) return { action: 'blocked' };
  if (existing && existing.role) return { action: 'login', member: existing };
  if (!registrationIsOpen) return { action: 'blocked' };
  return { action: 'register' };
}

/** 昵称清洗：去首尾空白与控制字符，折叠连续空白，最长 20 个字；空则不设。邮箱形态的不收（公开处绝不显示邮箱）。 */
export function cleanNickname(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = Array.from(raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 20).join('').trim();
  if (!s || /@/.test(s)) return undefined;
  return s;
}

import { createHmac } from 'node:crypto';
const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
export async function signSession(email: string, tokenVersion: number, secret: string, now = Math.floor(Date.now() / 1000)) {
  const part = (o: unknown) => b64url(Buffer.from(JSON.stringify(o)));
  const data = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: email, iat: now, exp: now + COOKIE_MAX_AGE, tv: tokenVersion })}`;
  return `${data}.${b64url(createHmac('sha256', secret).update(data).digest())}`;
}
/** 非 HttpOnly 的「登录过」提示，客户端据此决定要不要打 /api/auth/me（见 lib/member-hint.ts），不含凭据 */
export const loginHintCookie = () => `kyg_in=1; Path=/; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
export const sessionCookie = (token: string) => `session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
/** next 只收站内相对路径，防开放重定向 */
export function safeNext(raw: string | null): string {
  return raw && /^\/(?!\/)[^\\\r\n]*$/.test(raw) ? raw : '/';
}
