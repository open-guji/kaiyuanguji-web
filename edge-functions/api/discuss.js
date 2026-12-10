// 讨论区读口（反馈与校对合并，12-10）：公开读，转 Worker /v1/web/discuss 与 /v1/web/discuss-books，边缘缓存 15 秒。
//
//   GET /api/discuss?book=<书>[&vol=&src=&cat=&state=&q=&offset=&limit=]   一本书的待审条目（机器、AI 自检、读者提出合一），带分面计数
//   GET /api/discuss?book=<书>&threads=1  这本书里所有条目下的讨论（同意／不同看法人数与回复）
//   GET /api/discuss?books=<id,id…>｜无 book  各书待处理汇总（按待处理数倒序，按页取）
//
// 参数在这里先校验一遍再转，Worker 读不到回 503、不缓存。写入仍走 /api/cellreview、/api/charfix。

import { getCorsHeaders, ALLOWED_ORIGINS, readWorkerGet } from './feedback.js';

const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;
const RE_CAT = /^[a-z_]{1,40}$/;
const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers });
const bad = (headers, error) => json({ ...headers, 'Cache-Control': 'no-store' }, 400, { success: false, error });

export async function onRequestGet(context) {
  const headers = { ...getCorsHeaders(context.request), 'Content-Type': 'application/json; charset=utf-8' };
  const sp = new URL(context.request.url).searchParams;
  const out = new URLSearchParams();
  const int = (k, max) => {
    const v = sp.get(k);
    if (v === null || v === '') return true;
    if (!/^\d{1,6}$/.test(v) || Number(v) > max) return false;
    out.set(k, v);
    return true;
  };
  if (!int('offset', 1000000) || !int('limit', 100)) return bad(headers, 'offset／limit 无效');
  const book = sp.get('book') || '';
  let path = '/v1/web/discuss-books';
  if (book && sp.get('threads') === '1') {
    // 一本书里所有条目下的讨论（校对页卡片显示同意／回复数用）
    path = '/v1/web/discuss-threads';
    if (!RE_BOOK.test(book)) return bad(headers, 'book 无效');
    out.set('book', book);
  } else if (book) {
    path = '/v1/web/discuss';
    if (!RE_BOOK.test(book)) return bad(headers, 'book 无效');
    out.set('book', book);
    const vol = sp.get('vol') || '';
    if (vol) { if (!RE_VOL.test(vol)) return bad(headers, 'vol 无效'); out.set('vol', vol); }
    const src = sp.get('src') || '';
    if (src) { if (!['all', 'machine', 'ai', 'reader'].includes(src)) return bad(headers, 'src 无效'); out.set('src', src); }
    const cat = sp.get('cat') || '';
    if (cat) { if (!RE_CAT.test(cat)) return bad(headers, 'cat 无效'); out.set('cat', cat); }
    const state = sp.get('state') || '';
    if (state) { if (!['open', 'done', 'all'].includes(state)) return bad(headers, 'state 无效'); out.set('state', state); }
    const q = (sp.get('q') || '').slice(0, 40);
    if (q) out.set('q', q);
  } else {
    const books = sp.get('books') || '';
    if (books) {
      const ids = books.split(',');
      if (ids.length > 100 || ids.some((x) => !RE_BOOK.test(x))) return bad(headers, 'books 无效');
      out.set('books', books);
    }
  }
  const data = await readWorkerGet(context, path, out);
  if (!data) return json({ ...headers, 'Cache-Control': 'no-store' }, 503, { success: false, error: '讨论区暂时读不到' });
  return json({ ...headers, 'Cache-Control': 'public, max-age=15' }, 200, { success: true, ...data });
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: { 'Access-Control-Allow-Origin': corsOrigin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' },
  });
}
