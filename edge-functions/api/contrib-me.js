// 我的贡献（12-31）：登录会员看自己的积分、名次、最近得分，并切换「在贡献榜上显示我」。
//
//   GET  /api/contrib-me[?book=<书号>]   需登录；没有 session cookie 直接 401（不验签、不读库、不转 Worker）
//   POST /api/contrib-me  {hidden: bool}  需登录；改自己的「是否在榜上显示」
//
// 边缘调用要省（Sheldon 12-23／12-31）：榜单本身由浏览器直接向 Worker 取，不经这里；本接口只有
// 「登录过（kyg_in）的人在账号页或点『看我的名次』」才会被调用，页面和爬虫打开普通页面不会调。
// 身份只认服务端从 session cookie 验出来的会员号，不收前端传的任何 voter；每个会员每分钟最多 6 次（isolate 内计数，尽力而为）。
// 回包私有，不缓存。

import { getCorsHeaders, ALLOWED_ORIGINS, memberFromRequest, readWorkerGet, workerPost } from './feedback.js';

const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Cache-Control': 'private, no-store' } });
const LIMIT = 6;
const WINDOW_MS = 60_000;
const hits = new Map();

function memberLimited(id, now = Date.now()) {
  const arr = (hits.get(id) || []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= LIMIT) { hits.set(id, arr); return Math.max(1, Math.ceil((WINDOW_MS - (now - arr[0])) / 1000)); }
  arr.push(now);
  hits.set(id, arr);
  if (hits.size > 2000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] >= WINDOW_MS) hits.delete(k);
  return 0;
}

/** 没有 session cookie 的请求（匿名读者、爬虫）一律在这里挡掉：什么都不查 */
const hasSessionCookie = (request) => /(?:^|;\s*)session=[^;]/.test(request.headers.get('cookie') || '');

export async function onRequestGet(context) {
  const headers = getCorsHeaders(context.request);
  if (!hasSessionCookie(context.request)) return json(headers, 401, { success: false, error: '请先登录' });
  const sp = new URL(context.request.url).searchParams;
  const out = new URLSearchParams();
  const book = sp.get('book') || '';
  if (book) {
    if (!/^[0-9a-z]{4,24}$/.test(book)) return json(headers, 400, { success: false, error: 'book 无效' });
    out.set('book', book);
  }
  const member = await memberFromRequest(context.request, context);
  if (!member) return json(headers, 401, { success: false, error: '请先登录' });
  const wait = memberLimited(member.id);
  if (wait) return new Response(JSON.stringify({ success: false, error: '查得太频繁，请稍后再试' }), { status: 429, headers: { ...headers, 'Retry-After': String(wait), 'Cache-Control': 'private, no-store' } });
  out.set('voter', member.id);
  const data = await readWorkerGet(context, '/v1/web/contrib-me', out);
  if (!data) return json(headers, 503, { success: false, error: '貢獻榜暫時讀不到' });
  return json(headers, 200, { ...data, success: true });
}

export async function onRequestPost(context) {
  const headers = getCorsHeaders(context.request);
  if (!hasSessionCookie(context.request)) return json(headers, 401, { success: false, error: '请先登录' });
  let body;
  try { body = await context.request.json(); } catch { return json(headers, 400, { success: false, error: '请求体不是合法 JSON' }); }
  if (!body || typeof body.hidden !== 'boolean') return json(headers, 400, { success: false, error: 'hidden 须是布尔值' });
  const member = await memberFromRequest(context.request, context);
  if (!member) return json(headers, 401, { success: false, error: '请先登录' });
  const wait = memberLimited(member.id);
  if (wait) return new Response(JSON.stringify({ success: false, error: '操作太频繁，请稍后再试' }), { status: 429, headers: { ...headers, 'Retry-After': String(wait), 'Cache-Control': 'private, no-store' } });
  const r = await workerPost(context, '/v1/web/contrib-me-hide', { voter: member.id, hidden: body.hidden });
  if (r.status < 200 || r.status >= 300) return json(headers, 503, { success: false, error: '暫時改不了，請稍後再試' });
  return json(headers, 200, { success: true, hidden: body.hidden });
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: { 'Access-Control-Allow-Origin': corsOrigin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' },
  });
}
