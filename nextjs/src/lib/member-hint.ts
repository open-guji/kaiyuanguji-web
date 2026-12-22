// 「这个浏览器可能登录过」的提示，只用来决定要不要打 /api/auth/me（边缘函数，每次都计一次调用）。
// 它不含任何凭据，也不代表已登录——真正的登录态仍然只看 HttpOnly 的 session cookie 与 /api/auth/me 的结果。
//
//   - kyg_in cookie（非 HttpOnly）：登录成功（/api/ba-session）时由服务端写，同 session 的寿命；/api/auth/me 返回 200 时客户端补写；
//     登出或 /api/auth/me 返回 401 时清掉。
//   - 顶栏等普通页面：**有 kyg_in 才查** /api/auth/me，没有就当匿名、不打接口（12-22 Sheldon 定：绝大多数访问不需要登录；
//     爬虫每次都是全新环境，旧的「没记过就查一次」挡不住，每开一页一次调用）。
//   - 要看会员身份的页面（我的账号、讨论区）传 verify，无论有没有提示都查一次；顶栏的「登录」按钮点开前也查一次，
//     所以 12-22 之前登录、没有 kyg_in 的老成员，打开账号页或点「登录」就恢复，不用重新登录。
// 登录要经过 /api/ba-session，它会写 kyg_in，所以刚登录的人不会被挡住。

export const MEMBER_HINT_COOKIE = 'kyg_in';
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
