// 一段类意见的票（12-19，Web）：读者在讨论区对「读者提出的一处意见」（标点、分段、缺衍序、注文、专名，见 charfix 的 cs:／ce:）投
// 「采纳读者建议／保持原文／另有写法」。只做到投票，不落 book-text。
//
//   POST /api/span-vote   {book, vol, sub, u, u2, choice: adopt|keep|other, text?, note?, aid}   公开、限速；同人同处再投覆盖（读时取最新）
//   GET  /api/span-vote?book=<书>&vol=<册>   这一册各处的票数 {spans: {"<u>~<u2>~<子类>": {adopt, keep, other, texts:[{text,n}]}}}，公开读，边缘缓存 15 秒
//
// 票存 Worker text_decision（unit=span，未确定的读者意见，规则在 Worker service/webvote.ts）：这里验参数、验身份（会员号与角色只认 session cookie）、限速，
// 再整张票交 Worker POST /v1/web/vote。u、u2 是意见组的首末字格永久编号（没有 u 的老意见不能投）。

import { bindShieldEnv } from './shield.js';
import { getCorsHeaders, ALLOWED_ORIGINS, getClientIp, submitterVoter, writeBallotStrict, readWorkerGet, optUPair, getLastWriteDiag } from './feedback.js';
import { memRateLimit, normalizeVol } from './cellreview.js';

export const SPAN_SUBS = ['punct', 'para', 'heading', 'missing', 'extra', 'order', 'wrong', 'note', 'entity'];
export const SPAN_CHOICES = ['adopt', 'keep', 'other'];
const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;
const RE_AID = /^[A-Za-z0-9_-]{8,64}$/;
const TEXT_MAX = 200;
const NOTE_MAX = 500;
const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers });

/** 校验并规整一张票；失败返回 { error } */
export function validateSpanVote(body) {
  if (!body || typeof body !== 'object') return { error: '请求体须为 JSON 对象' };
  const { book, vol, sub, choice } = body;
  if (typeof book !== 'string' || !RE_BOOK.test(book)) return { error: 'book 无效' };
  if (typeof vol !== 'string' || !RE_VOL.test(vol)) return { error: 'vol 无效' };
  if (typeof sub !== 'string' || !SPAN_SUBS.includes(sub)) return { error: 'sub 无效' };
  if (typeof choice !== 'string' || !SPAN_CHOICES.includes(choice)) return { error: 'choice 无效' };
  const pair = optUPair(body.u, body.u2, ['u', 'u2']);
  if (pair.error) return { error: pair.error };
  if (!pair.value) return { error: '没有字格永久编号 u、u2 的意见不能投票' };
  if (pair.value.u2 < pair.value.u) return { error: 'u2 不能小于 u' };
  if (typeof body.aid !== 'string' || !RE_AID.test(body.aid)) return { error: 'aid 无效' };
  let text = '';
  if (body.text !== undefined && body.text !== null && body.text !== '') {
    if (typeof body.text !== 'string') return { error: 'text 须为字符串' };
    if ([...body.text].length > TEXT_MAX) return { error: `text 不能超过 ${TEXT_MAX} 字` };
    text = body.text;
  }
  if (choice === 'keep' && text) return { error: '保持原文不带 text' };
  if (choice === 'other' && !text.trim()) return { error: '另有写法须写出来' };
  let note = '';
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') return { error: 'note 须为字符串' };
    if ([...body.note].length > NOTE_MAX) return { error: `note 不能超过 ${NOTE_MAX} 字` };
    note = body.note.trim();
  }
  return { value: { kind: 'span', book, vol: normalizeVol(vol), sub, u: pair.value.u, u2: pair.value.u2, choice, ...(text ? { text } : {}), note, aid: body.aid } };
}

export async function onRequestPost(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  try {
    let body;
    try { body = await context.request.json(); } catch { return json(headers, 400, { success: false, error: '请求体不是合法 JSON' }); }
    const v = validateSpanVote(body);
    if (v.error) return json(headers, 400, { success: false, error: v.error });
    const limited = memRateLimit(context.request);
    if (!limited.ok) {
      return new Response(JSON.stringify({ success: false, error: '提交太频繁，请稍后再试' }), { status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) } });
    }
    const { aid, ...rest } = v.value;
    const ip = getClientIp(context.request) || '';
    const { voter, member } = await submitterVoter(context.request, context, aid, ip);
    // role 由 session cookie 验出，不采信请求体；匿名写 'anon'
    const record = { v: 1, ...rest, voter, role: member ? String(member.role || 'reader') : 'anon', ts: Date.now() };
    await writeBallotStrict(context, record);
    return json(headers, 200, { success: true });
  } catch (e) {
    console.error('SpanVote POST error:', e, getLastWriteDiag());
    return json(headers, 500, { success: false, error: '服务器错误' });
  }
}

export async function onRequestGet(context) {
  bindShieldEnv(context);
  const headers = { ...getCorsHeaders(context.request), 'Content-Type': 'application/json; charset=utf-8' };
  const sp = new URL(context.request.url).searchParams;
  const book = sp.get('book') || '', vol = sp.get('vol') || '';
  if (!RE_BOOK.test(book) || !RE_VOL.test(vol)) return json({ ...headers, 'Cache-Control': 'no-store' }, 400, { success: false, error: 'book／vol 无效' });
  const data = await readWorkerGet(context, '/v1/web/span-votes', new URLSearchParams({ book, vol: normalizeVol(vol) }));
  if (!data) return json({ ...headers, 'Cache-Control': 'no-store' }, 503, { success: false, error: '票数暂时读不到' });
  return json({ ...headers, 'Cache-Control': 'public, max-age=15' }, 200, { success: true, ...data });
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: { 'Access-Control-Allow-Origin': corsOrigin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' },
  });
}
