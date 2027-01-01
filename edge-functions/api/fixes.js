// 整册读者意见的公开读（GUJI-597）：直接读中心库（`/v1/web/inbox` 的 charfix／thread／fixstate，Worker 存在 feedback／discuss_reply），刚提的意见、刚发的回复马上能看到。
//
//   GET /api/fixes?book=<书>&volume=<册>
//   → { success, book, volumes: {<册>: [条目]}, threads?: {<册>: {<target>: {agree, disagree, replies}}} }
//
// 形状与每日 proofing-sync 发到 COS 的 proof/fixes/<书>.json 一致（nextjs/scripts/lib/fixes-sync.mjs 的 toPublicFix／buildPublicFixes），
// 网站同一套解析、同一个页面；这条是实时的，COS 清单是兜底（本接口取不到时页面退回它）。
// 公开口径与清单相同：voter 只给 6 位、正文脱敏、不带 aid／IP。写入仍走 /api/charfix、/api/thread，本接口只读。
// 站方「隐藏单」（hidden.txt）在中心库的文件里，这里不读，所以直读不应用它；真有要藏的条目，先在中心库里删。

import { getCorsHeaders, ALLOWED_ORIGINS, checkAdminAuth, checkMemberCookie, bearerToken, desensitizeText, readInboxAll, writeInboxStrict } from './feedback.js';
import { RE_TARGET } from './thread.js';

const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;
const MAX_KEYS = 1000; // 一册一类的上限：超过就截断，免得一次读太多
export const STATES = ['open', 'confirmed', 'adopted', 'rejected', 'discussing'];
export const CANONICAL_STATE = (s) => (s === 'adopted' ? 'confirmed' : s);
const TEAM_NAME = '整理组';
const REASON_MAX = 200;
const RE_VERSION = /^[A-Za-z0-9._-]{1,16}$/;
const CELL_ORDER = /^(\d+):(\d+):(-?\d+)([ab]{0,2})(?:\.([1-9]))?$/; // .n 是叠格后缀（char v0.8）

const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers });
const clean = (s) => (typeof s === 'string' && s ? desensitizeText(s) : undefined);

// 与中心库 manager 的 voter_tag 对齐：UUID（会员）取去连字符后的后 16 位（前段是时间戳，同时段注册会撞），匿名原样
function voterTag(v) {
  const s = String(v);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(s) ? s.replace(/-/g, '').slice(-16) : s;
}

function cellOrder(a, b) {
  const pa = String(a).match(CELL_ORDER);
  const pb = String(b).match(CELL_ORDER);
  if (!pa || !pb) return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  for (let i = 1; i <= 3; i++) if (+pa[i] !== +pb[i]) return +pa[i] - +pb[i];
  if (pa[4] !== pb[4]) return pa[4] < pb[4] ? -1 : 1;
  return +(pa[5] || 0) - +(pb[5] || 0); // 同格号：整格在前，叠格按 .1、.2 自上而下
}

export function fixAt(r) {
  if (r.kind === 'char') return r.cell_id;
  if (r.kind === 'span') return r.start;
  return r.anchor && r.anchor.start ? r.anchor.start : '';
}

/** 公开形（每日发 COS 的清单 nextjs/scripts/lib/fixes-sync.mjs 也用这一份） */
export function toPublicFix(r) {
  // by：会员的会员号（voter 是 8 位会员号时才有；匿名是 16 位哈希，不出）。2026-12-31 起「xx 提出」显示它
  const o = { kind: r.kind, at: fixAt(r), who: voterTag(r.voter).slice(0, 6), by: /^[0-9A-HJKMNP-TV-Z]{8}$/.test(String(r.voter)) ? String(r.voter) : undefined, ts: typeof r.ts === 'number' ? r.ts : undefined };
  if (r.kind === 'char') Object.assign(o, { tv: r.text_version, old: r.old_char || undefined, new: r.new_char, note: clean(r.basis), fig: r.figure ? 1 : undefined, alt: r.figure ? clean(r.alt) : undefined });
  else if (r.kind === 'span') Object.assign(o, { tv: r.text_version, pv: r.punct_version, end: r.end, sub: r.sub, old: r.old_text || undefined, new: r.new_text || undefined, note: clean(r.note) });
  else Object.assign(o, { end: r.anchor && r.anchor.end, ev: r.entity_version, eid: r.entity_id, old: r.text, note: clean(r.note) });
  // 字格永久编号（guji-char v0.6）：改字 u；一段、专名 u＝首格、ue＝末格。老记录没有就不出
  Object.assign(o, r.kind === 'char' ? { u: r.u } : { u: r.u_start, ue: r.u_end });
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === '') delete o[k];
  return o;
}

/** 一处意见的 target（与 /api/thread、网站 lib/fixes、fixes-sync.mjs 同口径） */
export function targetOf(r) {
  const sub = r.kind === 'span' ? (r.sub || '') : '';
  const end = r.kind === 'char' ? '' : (r.kind === 'span' ? r.end : (r.anchor && r.anchor.end)) || '';
  return `${r.kind}~${fixAt(r)}~${end}~${sub}`;
}

/** 收件箱记录 → 公开清单形状（单册） */
export function buildLive(book, volume, fixRecs, voteRecs, replyRecs, stateRecs = []) {
  const fixes = fixRecs
    .filter((r) => r && r.book_id === book && r.volume === volume && typeof r.voter === 'string' && fixAt(r))
    .sort((x, y) => cellOrder(fixAt(x), fixAt(y)) || (x.ts || 0) - (y.ts || 0))
    .map(toPublicFix);
  const threads = {};
  const slot = (target) => (threads[target] ||= { agree: 0, disagree: 0, replies: [] });
  for (const r of voteRecs) {
    if (!r || r.book_id !== book || r.volume !== volume || typeof r.target !== 'string') continue;
    if (r.stance === 'agree') slot(r.target).agree++;
    else if (r.stance === 'disagree') slot(r.target).disagree++;
  }
  for (const r of [...replyRecs].filter(Boolean).sort((x, y) => (x.ts || 0) - (y.ts || 0))) {
    if (r.book_id !== book || r.volume !== volume || typeof r.target !== 'string' || r.stance !== 'reply') continue;
    slot(r.target).replies.push({ name: clean(r.name) || '', text: clean(r.text) || '', ts: r.ts, ...(r.team === true ? { team: true } : {}) });
  }
  for (const r of stateRecs) {
    if (!r || r.book_id !== book || r.volume !== volume || typeof r.target !== 'string' || !STATES.includes(r.state) || r.state === 'open') continue;
    slot(r.target).status = { state: r.state, ...(r.version ? { version: r.version } : {}), ...(r.reason ? { reason: clean(r.reason) } : {}), ts: r.ts };
  }
  const out = { book, volumes: { [volume]: fixes } };
  if (Object.keys(threads).length) out.threads = { [volume]: threads };
  return out;
}

/** 收件箱记录 → 公开清单形状（整书，省略 volume 或传 _all 时使用） */
export function buildLiveBook(book, fixRecs, voteRecs, replyRecs, stateRecs = []) {
  const vols = new Set();
  for (const r of [...fixRecs, ...voteRecs, ...replyRecs, ...stateRecs]) {
    if (r && r.book_id === book && typeof r.volume === 'string' && RE_VOL.test(r.volume)) vols.add(r.volume);
  }
  const volumes = {};
  const threads = {};
  for (const v of [...vols].sort()) {
    const part = buildLive(book, v, fixRecs, voteRecs, replyRecs, stateRecs);
    if (part.volumes[v]?.length) volumes[v] = part.volumes[v];
    if (part.threads?.[v]) threads[v] = part.threads[v];
  }
  const out = { book, volumes };
  if (Object.keys(threads).length) out.threads = threads;
  return out;
}

async function listAll(context, kind, prefix, max = MAX_KEYS) {
  const rows = await readInboxAll(context, { kind, prefix, max });
  return rows.map((r) => r.value).filter(Boolean);
}

export async function onRequestGet(context) {
  const headers = { ...getCorsHeaders(context.request), 'Cache-Control': 'no-store' };
  try {
    const url = new URL(context.request.url);
    const book = url.searchParams.get('book') || '';
    const volume = url.searchParams.get('volume') || '';
    if (!RE_BOOK.test(book)) return json(headers, 400, { success: false, error: 'book 无效' });
    const allVols = !volume || volume === '_all';
    if (!allVols && !RE_VOL.test(volume)) return json(headers, 400, { success: false, error: 'volume 无效' });
    const pfx = allVols ? `${book}:` : `${book}:${volume}:`;
    const max = allVols ? MAX_KEYS * 2 : MAX_KEYS;
    const [cf, cs, ce, tv, tm, fs] = await Promise.all([
      listAll(context, 'charfix', `cf:${pfx}`, max),
      listAll(context, 'charfix', `cs:${pfx}`, max),
      listAll(context, 'charfix', `ce:${pfx}`, max),
      listAll(context, 'thread', `tv:${pfx}`, max),
      listAll(context, 'thread', `tm:${pfx}`, max),
      listAll(context, 'fixstate', `fs:${pfx}`, max),
    ]);
    const body = allVols
      ? buildLiveBook(book, [...cf, ...cs, ...ce], tv, tm, fs)
      : buildLive(book, volume, [...cf, ...cs, ...ce], tv, tm, fs);
    return json(headers, 200, { success: true, ...body });
  } catch (e) {
    console.error('Fixes GET error:', e);
    return json(headers, 500, { success: false, error: '服务器错误' });
  }
}

/** 整理组回写：校验并规整；失败返回 { error } */
export function validateTeamWrite(body) {
  if (!body || typeof body !== 'object') return { error: '请求体须为 JSON 对象' };
  const { book_id: book, volume, target, state } = body;
  if (typeof book !== 'string' || !RE_BOOK.test(book)) return { error: 'book_id 无效' };
  if (typeof volume !== 'string' || !RE_VOL.test(volume)) return { error: 'volume 无效' };
  if (typeof target !== 'string' || !RE_TARGET.test(target)) return { error: 'target 无效' };
  if (state !== undefined && !STATES.includes(state)) return { error: 'state 无效' };
  const version = body.version === undefined ? '' : body.version;
  if (version !== '' && (typeof version !== 'string' || !RE_VERSION.test(version))) return { error: 'version 无效' };
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if ([...reason].length > REASON_MAX) return { error: `理由不超过 ${REASON_MAX} 字` };
  const reply = typeof body.reply === 'string' ? body.reply.trim() : '';
  if ([...reply].length > 500) return { error: '回复不超过 500 字' };
  if (state === undefined && !reply) return { error: 'state 与 reply 至少要有一项' };
  return { value: { book_id: book, volume, target, state, version, reason, reply } };
}

export async function onRequestPost(context) {
  const headers = { ...getCorsHeaders(context.request), 'Cache-Control': 'no-store' };
  try {
    let authed = checkAdminAuth(bearerToken(context.request), context);
    if (!authed.ok && authed.status === 401) {
      const member = await checkMemberCookie(context.request, context, ['reviewer', 'editor', 'admin']);
      if (member) authed = { ok: true };
    }
    if (!authed.ok) return json(headers, authed.status, { success: false, error: authed.error });
    let body;
    try { body = await context.request.json(); } catch { return json(headers, 400, { success: false, error: '请求体不是合法 JSON' }); }
    const v = validateTeamWrite(body);
    if (v.error) return json(headers, 400, { success: false, error: v.error });
    const { book_id, volume, target, state, version, reason, reply } = v.value;
    const ts = Date.now();
    if (state !== undefined) {
      const nextState = CANONICAL_STATE(state);
      const key = `fs:${book_id}:${volume}:${target}`;
      // 状态机硬约束：confirmed（已落书文，含旧名 adopted）是最终状态，不允许退回；rejected 可以退回 discussing
      const curRows = await readInboxAll(context, { kind: 'fixstate', prefix: key, max: 5 });
      const cur = curRows.find((r) => r && r.key === key)?.value;
      const curState = cur ? CANONICAL_STATE(cur.state) : 'open';
      if (curState === 'confirmed' && nextState !== 'confirmed') {
        return json(headers, 409, { success: false, error: '已确认（已落书文）是最终状态，不能退回；如需修改请重开新讨论' });
      }
      // open＝撤回状态：写一条 open 记录顶掉旧的（读取时跳过），不删行
      await writeInboxStrict(context, 'fixstate', key, { v: 1, book_id, volume, target, state: nextState, ...(version ? { version } : {}), ...(reason ? { reason } : {}), ts }, ts);
    }
    if (reply) {
      await writeInboxStrict(context, 'thread', `tm:${book_id}:${volume}:${target}:${ts.toString(36)}-team`,
        { v: 1, book_id, volume, target, stance: 'reply', name: TEAM_NAME, text: reply, team: true, voter: 'team', ts }, ts);
    }
    return json(headers, 200, { success: true });
  } catch (e) {
    console.error('Fixes POST error:', e);
    return json(headers, 500, { success: false, error: '服务器错误' });
  }
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}
