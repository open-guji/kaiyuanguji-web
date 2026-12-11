// 讨论历史读口（12-11）：登录会员看自己提交过的全部意见（判字投票、改字／一段类、条目讨论表态与回复、反馈）。
//
//   GET /api/my-history[?offset=&limit=]   需登录；未登录 401
//
// 身份只认服务端从 session cookie 验出来的会员号，不收前端传的任何 voter／member；转 Worker /v1/web/my-history。
// 回包私有，不缓存（不进边缘缓存、不进共享缓存）。

import { getCorsHeaders, ALLOWED_ORIGINS, memberFromRequest, readWorkerGet } from './feedback.js';

const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Cache-Control': 'private, no-store' } });

export async function onRequestGet(context) {
  const headers = getCorsHeaders(context.request);
  const sp = new URL(context.request.url).searchParams;
  const out = new URLSearchParams();
  for (const [k, max] of [['offset', 1000000], ['limit', 100]]) {
    const v = sp.get(k);
    if (v === null || v === '') continue;
    if (!/^\d{1,7}$/.test(v) || Number(v) > max) return json(headers, 400, { success: false, error: `${k} 无效` });
    out.set(k, v);
  }
  const member = await memberFromRequest(context.request, context);
  if (!member) return json(headers, 401, { success: false, error: '请先登录' });
  out.set('voter', member.id);
  const data = await readWorkerGet(context, '/v1/web/my-history', out);
  if (!data) return json(headers, 503, { success: false, error: '讨论历史暂时读不到' });
  return json(headers, 200, { success: true, ...data });
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: { 'Access-Control-Allow-Origin': corsOrigin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' },
  });
}
