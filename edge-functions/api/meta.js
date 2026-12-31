// 目录修改（book-index 元数据纠错）的讨论与裁决（12-13，Sheldon 定；设计：项目文件 web/目录修改的讨论与裁决-设计-v2.md）。
// 存 Worker 的 meta_item／meta_decision 两张表；规则（谁能裁、什么算采纳）只在 Worker service/metadecision.ts，这里只验身份、过滤字段、脱敏。
//
//   GET  /api/meta?record=<条目 id>             这条记录的全部讨论（主张、裁决）
//   GET  /api/meta?status=&team=&before=&limit=  讨论列表（reviewer 以上：待裁队列）
//   GET  /api/meta?mine=1                       登录会员自己提过主张的讨论
//   POST /api/meta {op:"propose", record, field, action, value?, basis?, note?, title?, contact?, seenValue?, seenCommit?, editKey?}
//   POST /api/meta {op:"edit"|"withdraw", id, value?, basis?, note?, editKey?}      本人改／撤自己未裁决的主张（硬删）
//   POST /api/meta {op:"decide", item, kind, ref?, value?, basis?, note?, to?}       reviewer 以上裁决（会员角色由 session 验出，前端传的不算）
//   POST /api/meta {op:"confirm", id}                                                editor／admin 按原值采纳一条读者主张
//
// 身份：会员号与角色只认 session cookie 验出的；匿名提交须带 editKey，只转它的 sha256 前 32 位。环境变量 META_TEAM_MEMBERS（逗号分隔会员号，可空）
// 非空时，裁决／确认只许名单内的会员或 admin（目录团队名单；空＝只看角色）。公开读不返回提交人全号、联系方式、凭据。

import { bindShieldEnv } from './shield.js';
import { getCorsHeaders, ALLOWED_ORIGINS, inboxBaseToken, workerPost, memberFromRequest, getKV, hashEditKey } from './feedback.js';
import { checkRateLimit } from './cellreview.js';

const RE_RECORD = /^[0-9a-z]{8,13}$/;
const RE_ITEM = /^mi_[0-9a-f]{12}$/;
const RE_DEC = /^md_[0-9a-f]{12}$/;
const RE_EDIT_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const RE_COMMIT = /^[0-9a-f]{7,40}$/;
const STATUSES = ['open', 'accepted', 'rejected', 'deferred', 'routed'];
const TEAMS = ['catalog', 'resource', 'entity'];
const RATE_OPTS = { max: 20, prefix: 'ratelimit:meta:' };
const STAFF = ['reviewer', 'editor', 'admin'];

const json = (headers, status, body, cache = 'no-store') => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache } });
const bad = (headers, error, field) => json(headers, 400, { success: false, error, ...(field ? { field } : {}) });

function envVar(context, name) {
  if (context && context.env && context.env[name]) return String(context.env[name]);
  try { return (typeof globalThis[name] !== 'undefined' && globalThis[name]) ? String(globalThis[name]) : ''; } catch { return ''; }
}

/** 目录团队名单：META_TEAM_MEMBERS 非空时，裁决只许名单内会员或 admin */
function onTeam(context, member) {
  if (!member) return false;
  const list = envVar(context, 'META_TEAM_MEMBERS').split(',').map((s) => s.trim()).filter(Boolean);
  return !list.length || member.role === 'admin' || list.includes(member.id);
}

async function workerCall(context, method, path, payload) {
  const { base, token } = inboxBaseToken(context);
  if (!token || !/^\/v1\/meta\/[a-z-]+$/.test(path)) return { status: 0, data: null };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const url = method === 'GET' ? `${base}${path}?${payload}` : `${base}${path}`;
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(payload) } : {}), signal: ctl.signal });
    let data = null;
    try { data = await res.json(); } catch { /* 无正文 */ }
    return { status: res.status, data };
  } catch { return { status: 0, data: null }; } finally { clearTimeout(timer); }
}

const short = (by) => String(by || '').replace(/^(member|anon):/, '').slice(0, 6);
const shortKind = (by) => (String(by).startsWith('member:') ? 'member' : 'anon');

/** Worker 的讨论（item＋rows）→ 公开形：同一人只留最新一条主张，裁决人不露号，不带联系方式、凭据 */
export function toPublic({ item, rows }, opts = {}) {
  const latest = new Map();
  for (const r of rows) if (r.kind === 'propose') latest.set(r.submittedBy, r); // rows 按落库先后：后到的覆盖前面的
  const proposals = [...latest.values()].map((r) => ({
    id: r.id, action: r.action, value: r.value, basis: r.basis, note: r.note, ts: r.ts, who: short(r.submittedBy), whoKind: shortKind(r.submittedBy),
    adopted: r.confirmed, edited: !!(r.extra && r.extra.edited_at),
    ...(opts.viewer && opts.viewer === r.submittedBy ? { mine: true } : {}),
    ...(opts.staff ? { seenValue: r.seenValue, seenCommit: r.seenCommit, contact: r.contact } : {}),
  }));
  const decisions = rows.filter((r) => r.level === 'human').map((r) => ({
    id: r.id, kind: r.kind, ref: r.ref, value: r.value, note: r.note, ts: r.ts, to: r.extra && r.extra.to ? r.extra.to : undefined,
    landed: r.consumed === true, ...(opts.staff ? { by: short(r.submittedBy), commit: r.consumedCommit } : {}),
  }));
  return { id: item.id, recordId: item.recordId, recordType: item.recordType, field: item.field, category: item.category, title: item.title, team: item.team, status: item.status, createdAt: item.createdAt, updatedAt: item.updatedAt, proposals, decisions };
}

export async function onRequestGet(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  const sp = new URL(context.request.url).searchParams;
  const out = new URLSearchParams();
  const record = sp.get('record') || '';
  const member = await memberFromRequest(context.request, context);
  const staff = !!(member && STAFF.includes(member.role));
  if (record) {
    if (!RE_RECORD.test(record)) return bad(headers, 'record 无效', 'record');
    out.set('record', record);
  } else if (sp.get('mine') === '1') {
    if (!member) return json(headers, 401, { success: false, error: '请先登录' });
    out.set('member', member.id);
  } else {
    if (!staff) return json(headers, 403, { success: false, error: '只有站方能看讨论队列' });
    const status = sp.get('status') || '', team = sp.get('team') || '', before = sp.get('before') || '';
    if (status && !STATUSES.includes(status)) return bad(headers, 'status 无效', 'status');
    if (team && !TEAMS.includes(team)) return bad(headers, 'team 无效', 'team');
    if (before && !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(before)) return bad(headers, 'before 无效', 'before');
    if (status) out.set('status', status);
    if (team) out.set('team', team);
    if (before) out.set('before', before);
    if (sp.get('limit')) out.set('limit', String(Math.min(Math.max(Number(sp.get('limit')) || 50, 1), 100)));
  }
  const r = await workerCall(context, 'GET', '/v1/meta/list', out);
  if (r.status !== 200 || !r.data) return json(headers, 503, { success: false, error: '纠错讨论暂时读不到' });
  const viewer = member ? `member:${member.id}` : '';
  const items = (r.data.items || []).map((x) => toPublic(x, { staff: staff && onTeam(context, member), viewer }));
  // 有本人身份才可能有 mine，所以带身份的响应不进共享缓存
  return json(headers, 200, { success: true, items, next: r.data.next || null, canDecide: staff && onTeam(context, member), canConfirm: !!(member && ['editor', 'admin'].includes(member.role) && onTeam(context, member)) }, member ? 'private, no-store' : 'public, max-age=10');
}

export async function onRequestPost(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  try {
    let b;
    try { b = await context.request.json(); } catch { return bad(headers, '请求体不是合法 JSON'); }
    if (!b || typeof b !== 'object') return bad(headers, '请求体须为 JSON 对象');
    const op = b.op;
    if (!['propose', 'edit', 'withdraw', 'decide', 'confirm'].includes(op)) return bad(headers, 'op 无效', 'op');
    const kv = getKV(context);
    if (!kv) return json(headers, 500, { success: false, error: '服务配置错误：KV 未绑定' });
    const limited = await checkRateLimit(kv, context.request, RATE_OPTS);
    if (!limited.ok) return new Response(JSON.stringify({ success: false, error: '提交太频繁，请稍后再试' }), { status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) } });
    const member = await memberFromRequest(context.request, context);

    let r;
    if (op === 'decide' || op === 'confirm') {
      if (!member) return json(headers, 401, { success: false, error: '请先登录' });
      if (!STAFF.includes(member.role) || !onTeam(context, member)) return json(headers, 403, { success: false, error: '你没有裁决权限' });
      const caller = { kind: 'member', id: member.id, role: member.role };
      if (op === 'confirm') {
        if (typeof b.id !== 'string' || !RE_DEC.test(b.id)) return bad(headers, 'id 无效', 'id');
        r = await workerCall(context, 'POST', '/v1/meta/confirm', { caller, id: b.id });
      } else {
        if (typeof b.item !== 'string' || !RE_ITEM.test(b.item)) return bad(headers, 'item 无效', 'item');
        const body = { caller, item: b.item, kind: b.kind };
        for (const k of ['ref', 'value', 'basis', 'note', 'to', 'refs']) if (b[k] !== undefined) body[k] = b[k];
        r = await workerCall(context, 'POST', '/v1/meta/decide', body);
      }
    } else {
      const editKey = typeof b.editKey === 'string' ? b.editKey : '';
      if (editKey && !RE_EDIT_KEY.test(editKey)) return bad(headers, 'editKey 无效', 'editKey');
      if (!editKey && !member) return bad(headers, '匿名提交需要 editKey（本人改删凭据）', 'editKey');
      const credHash = editKey ? await hashEditKey(editKey) : undefined;
      if (op === 'propose') {
        if (typeof b.record !== 'string' || !RE_RECORD.test(b.record)) return bad(headers, 'record 无效', 'record');
        const seenCommit = typeof b.seenCommit === 'string' && RE_COMMIT.test(b.seenCommit) ? b.seenCommit : undefined;
        const body = {
          caller: member ? { kind: 'member', id: member.id, role: member.role } : { kind: 'anon', id: (credHash || '').slice(0, 16) },
          record: b.record, field: b.field, action: b.action, value: b.value, basis: b.basis, note: typeof b.note === 'string' ? b.note : '',
          title: typeof b.title === 'string' ? b.title.slice(0, 120) : '', contact: typeof b.contact === 'string' ? b.contact.slice(0, 200) : '',
          seenValue: b.seenValue, seenCommit, ...(credHash ? { credHash } : {}),
        };
        r = await workerPost(context, '/v1/web/meta-propose', body);
      } else {
        if (typeof b.id !== 'string' || !RE_DEC.test(b.id)) return bad(headers, 'id 无效', 'id');
        r = await workerPost(context, '/v1/web/meta-edit', { op, id: b.id, ...(member ? { member: member.id } : {}), ...(credHash ? { credHash } : {}), value: b.value, basis: b.basis, note: b.note });
      }
    }
    if (r.status === 409) return json(headers, 409, { success: false, error: (r.data && r.data.message) || '已有裁决，操作未生效' });
    if (r.status === 404) return json(headers, 404, { success: false, error: '这条主张不存在或不是你的' });
    if (r.status === 403) return json(headers, 403, { success: false, error: '没有权限' });
    if (r.status === 400) return json(headers, 400, { success: false, error: (r.data && r.data.message) || '提交内容不合要求' });
    if (r.status < 200 || r.status >= 300) return json(headers, 503, { success: false, error: '提交失败，请稍后再试' });
    const d = r.data || {};
    const staffView = !!(member && STAFF.includes(member.role) && onTeam(context, member));
    return json(headers, 200, { success: true, ...(d.item ? { item: { id: d.item.id, status: d.item.status } } : {}), ...(d.proposal ? { proposal: { id: d.proposal.id } } : {}), ...(d.decision && staffView ? { decision: { id: d.decision.id, kind: d.decision.kind } } : {}), ...(d.award && d.award.points > 0 ? { award: { points: d.award.points } } : {}) });
  } catch (e) {
    console.error('meta POST error:', e);
    return json(headers, 500, { success: false, error: '服务器错误' });
  }
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': corsOrigin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Max-Age': '86400' } });
}
