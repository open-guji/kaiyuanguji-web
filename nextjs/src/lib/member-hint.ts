// 「这个浏览器可能登录过」的提示，只用来决定要不要打 /api/auth/me（边缘函数，每次都计一次调用、不能缓存）。
// 它不含任何凭据，也不代表已登录——真正的登录态仍然只看 HttpOnly 的 session cookie 与 /api/auth/me 的结果。
//
//   - kyg_in cookie（非 HttpOnly）：登录成功（/api/ba-session）时由服务端写，同 session 的寿命；/api/auth/me 返回 200 时客户端补写；
//     登出或 /api/auth/me 返回 401 时清掉。有它就照常查 /api/auth/me。
//   - 没有 kyg_in 时：localStorage 里的 kyg_anon_until 没过期＝最近查过是匿名，这段时间内不再查（匿名读者每个页面一次调用就省下了）；
//     过期或没有（老读者第一次、清过存储）就查一次，结果再写回这两处。
// 登录要经过 /api/ba-session，它会写 kyg_in，所以匿名标记不会把刚登录的人挡在门外。

export const MEMBER_HINT_COOKIE = 'kyg_in';
export const ANON_UNTIL_KEY = 'kyg_anon_until';
export const ANON_TTL_MS = 7 * 24 * 3600 * 1000;
const HINT_MAX_AGE_S = 180 * 24 * 3600;

export function hasLoginHint(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie.split(';').some((c) => c.trim() === `${MEMBER_HINT_COOKIE}=1`);
}

export function setLoginHint(on: boolean): void {
  if (typeof document === 'undefined') return;
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = on
    ? `${MEMBER_HINT_COOKIE}=1; Path=/; Max-Age=${HINT_MAX_AGE_S}; SameSite=Lax${secure}`
    : `${MEMBER_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

function readAnonUntil(): number {
  try { return Number(localStorage.getItem(ANON_UNTIL_KEY)) || 0; } catch { return 0; }
}

export function markAnonymous(now = Date.now()): void {
  try { localStorage.setItem(ANON_UNTIL_KEY, String(now + ANON_TTL_MS)); } catch { /* 存不了就每页查一次，行为同以前 */ }
}

export function clearAnonymousMark(): void {
  try { localStorage.removeItem(ANON_UNTIL_KEY); } catch { /* 同上 */ }
}

/** 最近查过是匿名、且没有登录提示：这次不必再打 /api/auth/me */
export function canSkipMemberCheck(now = Date.now()): boolean {
  return !hasLoginHint() && readAnonUntil() > now;
}
