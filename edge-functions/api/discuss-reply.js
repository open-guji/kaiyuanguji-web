// 讨论回复（12-11）：判字条目、一段类意见、用户反馈下的回复，统一存 Worker 的 discuss_reply 表。
//
//   GET  /api/discuss-reply?ref_kind=&ref_id=            一个对象下的回复
//   GET  /api/discuss-reply?ref_kind=&book=              一本书里各对象的回复数与最近回复
//   POST /api/discuss-reply {op:"add", ref_kind, ref_id, book_id?, volume?, name, text, editKey}
//                           {op:"edit", id, text, editKey}   {op:"delete", id, editKey}
//
// 本人改删：匿名者用浏览器里存的 editKey（一条回复一把，随机串；这里只取 sha256 前 32 位转给 Worker，editKey 本身不存）；
// 登录会员另外带上服务端从 session cookie 验出的会员号，前端传的 member 一律不认。回复的称呼：会员用昵称，匿名者自己填。
// 站方回复（staff）：只按服务端验出的会员角色（reviewer／editor／admin）判，前端传的不算；公开读不返回凭据哈希。删＝Worker 硬删。读到不到回 503。

import { bindShieldEnv } from './shield.js';
import { getCorsHeaders, ALLOWED_ORIGINS, readWorkerGet, workerPost, memberFromRequest, getKV, hashEditKey } from './feedback.js';
import { checkRateLimit } from './cellreview.js';

const REF_KINDS = ['item', 'span', 'feedback', 'entity', 'page', 'meta'];
const RE_REF_ID = /^[A-Za-z0-9:_.~|-]{1,120}$/;
const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;
const RE_ID = /^dr_[0-9a-f]{12}$/;
const RE_EDIT_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const NAME_MAX = 20;
const TEXT_MAX = 500;
const RATE_OPTS = { max: 30, prefix: 'ratelimit:dr:' };

const json = (headers, status, body, cache = 'no-store') => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache } });
const bad = (headers, error, field) => json(headers, 400, { success: false, error, ...(field ? { field } : {}) });

const cleanName = (v) => {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  return !s || [...s].length > NAME_MAX || /[\p{Cc}\p{Cf}]/u.test(s) ? '' : s;
};

export async function onRequestGet(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  const sp = new URL(context.request.url).searchParams;
  const kind = sp.get('ref_kind') || '';
  if (!REF_KINDS.includes(kind)) return bad(headers, 'ref_kind 无效', 'ref_kind');
  const out = new URLSearchParams({ ref_kind: kind });
  const refId = sp.get('ref_id') || '';
  const book = sp.get('book') || '';
  if (refId) {
    if (!RE_REF_ID.test(refId)) return bad(headers, 'ref_id 无效', 'ref_id');
    out.set('ref_id', refId);
  } else if (book) {
    if (!RE_BOOK.test(book)) return bad(headers, 'book 无效', 'book');
    out.set('book', book);
  } else return bad(headers, '要给 ref_id 或 book');
  const data = await readWorkerGet(context, '/v1/web/discuss-reply', out);
  if (!data) return json(headers, 503, { success: false, error: '回复暂时读不到' });
  return json(headers, 200, { success: true, ...data }, 'public, max-age=10');
}

export async function onRequestPost(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  try {
    let b;
    try { b = await context.request.json(); } catch { return bad(headers, '请求体不是合法 JSON'); }
    if (!b || typeof b !== 'object') return bad(headers, '请求体须为 JSON 对象');
    const op = b.op;
    if (!['add', 'edit', 'delete'].includes(op)) return bad(headers, 'op 无效', 'op');
    const editKey = typeof b.editKey === 'string' ? b.editKey : '';
    if (editKey && !RE_EDIT_KEY.test(editKey)) return bad(headers, 'editKey 无效', 'editKey');
    const member = await memberFromRequest(context.request, context);
    if (!editKey && !member) return bad(headers, '匿名回复需要 editKey（本人改删凭据）', 'editKey');
    const kv = getKV(context);
    if (!kv) return json(headers, 500, { success: false, error: '服务配置错误：KV 未绑定' });
    const limited = await checkRateLimit(kv, context.request, RATE_OPTS);
    if (!limited.ok) return new Response(JSON.stringify({ success: false, error: '提交太频繁，请稍后再试' }), { status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) } });
    const who = { ...(member ? { member: member.id } : {}), ...(editKey ? { cred_hash: await hashEditKey(editKey) } : {}) };
    let body;
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (op !== 'delete' && (!text || [...text].length > TEXT_MAX)) return bad(headers, `回复须 1～${TEXT_MAX} 字`, 'text');
    if (op === 'add') {
      if (!REF_KINDS.includes(b.ref_kind)) return bad(headers, 'ref_kind 无效', 'ref_kind');
      if (typeof b.ref_id !== 'string' || !RE_REF_ID.test(b.ref_id)) return bad(headers, 'ref_id 无效', 'ref_id');
      if (b.book_id !== undefined && b.book_id !== '' && !(typeof b.book_id === 'string' && RE_BOOK.test(b.book_id))) return bad(headers, 'book_id 无效', 'book_id');
      if (b.volume !== undefined && b.volume !== '' && !(typeof b.volume === 'string' && RE_VOL.test(b.volume))) return bad(headers, 'volume 无效', 'volume');
      const name = member ? (member.nickname || member.code || '') : cleanName(b.name);
      if (!name) return bad(headers, `称呼必填，不超过 ${NAME_MAX} 字`, 'name');
      const staff = !!(member && ['reviewer', 'editor', 'admin'].includes(member.role));
      body = { op, staff, ref_kind: b.ref_kind, ref_id: b.ref_id, book: b.book_id || '', vol: b.volume || '', name: cleanName(name) || name.slice(0, NAME_MAX), text, ...who };
    } else {
      if (typeof b.id !== 'string' || !RE_ID.test(b.id)) return bad(headers, 'id 无效', 'id');
      body = op === 'edit' ? { op, id: b.id, text, ...who } : { op, id: b.id, ...who };
    }
    const r = await workerPost(context, '/v1/web/discuss-reply', body);
    if (r.status === 403) return json(headers, 403, { success: false, error: '只有本人能改删这条回复' });
    if (r.status === 404) return json(headers, 404, { success: false, error: '这条回复不存在或已删除' });
    if (r.status < 200 || r.status >= 300) return json(headers, r.status >= 400 && r.status < 500 ? 400 : 503, { success: false, error: '提交失败，请稍后再试' });
    return json(headers, 200, { success: true, ...(r.data && r.data.reply ? { reply: r.data.reply } : {}) });
  } catch (e) {
    console.error('discuss-reply POST error:', e);
    return json(headers, 500, { success: false, error: '服务器错误' });
  }
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': corsOrigin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Max-Age': '86400' } });
}
