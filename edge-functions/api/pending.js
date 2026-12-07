// 待审单直读端点（A31 11-10；2026-11-28 清理：整张单路径已删）
//
//   GET  公开 —— ?book=<书>&vol=<章> 返回该章当前待审格，由条目现拼（Worker /v1/web/pending-doc：无 rev，落定与 AI 摘要已算好），
//        边缘短缓存 15 秒。Worker 读不到或这章没有条目给 404；页面不再退回 COS 上发站时的静态整张单（已删）。
//        Worker 暂时读不到（超时、5xx；已自动重试 1 次）给 503、不缓存，不当作「这章没有待审」（12-07 史記整章一过性显示成空）。
//        整张单（KV／web_inbox `pending` 行、POST put／hide／unhide／delete）已退役：land 停导整张单，manager `guji pending --kv` 同日删除。
//        撤下／放回请用 `guji pending withdraw／restore`（改条目，经中心库生效）。
//
// 图仍在 COS（文件名带内容哈希、不可变）。

import { getCorsHeaders, ALLOWED_ORIGINS, readPendingDocItems } from './feedback.js';

const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;

const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers });

export async function onRequestGet(context) {
  const headers = { ...getCorsHeaders(context.request), 'Content-Type': 'application/json; charset=utf-8' };
  try {
    const url = new URL(context.request.url);
    const book = url.searchParams.get('book') || '';
    const vol = url.searchParams.get('vol') || '';
    if (!RE_BOOK.test(book) || !RE_VOL.test(vol)) return json({ ...headers, 'Cache-Control': 'no-store' }, 400, { success: false, error: 'book／vol 无效' });
    const fresh = await readPendingDocItems(context, book, vol);
    if (fresh) return json({ ...headers, 'Cache-Control': 'public, max-age=15' }, 200, fresh);
    return json({ ...headers, 'Cache-Control': 'public, max-age=15' }, 404, { success: false, error: '无' });
  } catch (e) {
    console.error('Pending GET error:', e && e.message ? e.message : e);
    return json({ ...headers, 'Cache-Control': 'no-store' }, 503, { success: false, error: '待审单暂时读不到', detail: String((e && e.message) || e).slice(0, 200) });
  }
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}
