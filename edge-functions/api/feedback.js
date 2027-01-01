// 用户反馈端点（EdgeOne Pages Function）
//
// 三条路，鉴权口径**故意不同**：
//   POST（提交反馈）      公开 —— 读者必须能匿名提
//   GET （列出反馈）      公开 —— 站内反馈 tab 靠它渲染；记录里只有
//                        type/content/pageUrl/resourceId，没有 IP、没有 UA。
//                        **公开读剔除**：已隐藏的（visibility=hidden）、测试数据（test=true）、
//                        以及 contact 字段（读者留的联系方式，只给站方看）。
//                        **公开读脱敏**（F1，Q1-01）：content/reply 正文里读者自己写的
//                        邮箱／手机号／QQ或微信号／身份证号会被替换，见 desensitizeText。
//                        存储原文不改，只改这一条 GET 的输出。
//                        带管理凭证（token 或成员 cookie）读时返回全量、原样、不脱敏（/admin/feedback 用）。
//   POST action:'update' 与 PATCH（改状态／类型／可见性／写回复／标重复）
//                        **必须带 FEEDBACK_ADMIN_TOKEN 或成员 cookie**，见 checkAdminAuth／checkMemberCookie。
//                        写入记 updatedBy（token 鉴权记 'token'，成员 cookie 记成员邮箱）
//
// 存储：中心库 D1 的网站收件箱 web_inbox（Worker /v1/web/inbox，见文件里 writeInboxStrict 等；11-23 起 EdgeOne KV 已退役）。
//   反馈记录在 kind=kv 下（d1Kv 沿用旧 KV 的 get/put/list 形状），读者改字／一段／专名在 kind=charfix（charfix.js），讨论在 kind=thread。
//   2026-12-04 删了 FEEDBACK_MODE=github（转 book-index-draft issue）旧路（仓里、工作流里都没有配它的地方）。
//
// 配置（EdgeOne Pages 控制台）：
//   - 环境变量  FEEDBACK_ADMIN_TOKEN  管理侧鉴权。**没配就一律拒绝（503）**；也是写收件箱的令牌（另可配 WEB_INBOX_TOKEN）
//
// 公开列表的缓存与超时（overview#304，当年监控发现 GET 要 4～16 秒、偶发 500）：
//   - 公开读要「列全部 key → 取值」两轮往返（原 EdgeOne KV，现为收件箱），往返本身慢；
//   - 公开读（不带管理凭证）走「新鲜 30 秒／过期 10 分钟内先给旧的再后台刷新」的缓存
//     （isolate 内存＋边缘 Cache API），同一个 key 的并发读合并成一次；读 KV 有 8 秒总预算，
//     超时／出错时有旧缓存就给旧的（X-Feedback-Cache: STALE），没有就回 503 + code（不是 500），前端与监控据此区分
//     「服务暂时读不到」和「代码坏了」；
//   - 带管理凭证的读（含 contact 等全量字段）永不进缓存，也不读缓存；
//   - 提交／更新成功后清本 isolate 的缓存；边缘缓存清不到，只在新鲜期内采用，所以其它 isolate 最长 30 秒内可能看不到新条目，
//     想立刻看到（例如刚提交完刷新列表）带 fresh=1 绕过缓存；
//   - 响应头 X-Feedback-Cache: HIT｜STALE｜MISS｜BYPASS 便于监控与排查。
//
// type 白名单：bug｜resource｜suggestion｜contact｜other（contact＝想参与/联系我们，永远不公开）
// status 白名单：pending｜in_progress｜resolved｜wontfix｜duplicate（duplicate 时应带 duplicateOf）

import { bindShieldEnv, shieldClientIp } from './shield.js';
import { memberStore } from './members-store.js';
import { opsMethods, ratePass } from './ops-store.js';
import { withFeedbackD1 } from './feedback-store.js';
import { classifyFeedback, legacyCategory, CATEGORIES, ASSIGNEES, SUBTYPES } from './feedback-classify.js';
import { SITE_ORIGINS } from './hosts.js';
import { extractAiToken, resolveAiTokenStore, verifyAiToken } from './auth/ai-token.js';

const ALLOWED_ORIGINS = [
  ...SITE_ORIGINS,
  'https://open-guji.github.io',
  'http://localhost:3000',
  'http://localhost:5173',
];

function getCorsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Content-Type': 'application/json',
  };
}

function generateId() {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 6);
  return `fb_${ts}_${rand}`;
}

// G-23 第二批 §一·6：类型与状态白名单。旧记录/旧前端只认 type=bug|resource、
// status=pending|resolved——这里只是放开新值，不改旧值的含义，向后兼容。
const ALLOWED_TYPES = ['bug', 'resource', 'suggestion', 'contact', 'other'];
const ALLOWED_STATUSES = ['pending', 'in_progress', 'resolved', 'wontfix', 'duplicate'];

// EdgeOne Pages 的环境变量既可能挂在 context.env 上，也可能被注入为全局标识符——两条路都试，谁读到用谁。
function getAdminToken(context) {
  if (context && context.env && context.env.FEEDBACK_ADMIN_TOKEN) return context.env.FEEDBACK_ADMIN_TOKEN;
  return (typeof FEEDBACK_ADMIN_TOKEN !== 'undefined') ? FEEDBACK_ADMIN_TOKEN : null;
}

/**
 * 管理侧鉴权（改状态 / 写回复）。**必须 fail-closed。**
 *
 * 2026-09-14 实测出的洞：`POST {action:'update'}` 这条路**一点鉴权都没有**——
 * 不是「配置缺失时被跳过」，是压根没写检查。而：
 *   · `fb_` id 从公开的 GET 里就能枚举；
 *   · `reply` 会被 book-index-ui 当作站方回复渲染到反馈列表上。
 * 合起来就是：任何人一条 curl 就能以站方口吻说话，并把任何反馈标成「已解决」。
 *
 * 读与提交仍然公开——那两条是这个功能存在的理由。只有「代表站方说话」要凭证。
 */
function checkAdminAuth(given, context) {
  const expected = getAdminToken(context);
  if (!expected) {
    return { ok: false, status: 503, error: '服务未配置 FEEDBACK_ADMIN_TOKEN，管理接口一律拒绝' };
  }
  if (typeof given !== 'string' || !constantTimeEqual(given, String(expected))) {
    return { ok: false, status: 401, error: '未授权' };
  }
  return { ok: true };
}

/** 定长比较：不因首字符对不上就提前返回。（长度本身仍可被测出，不是密码学级别，够用。） */
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// 字格永久编号 u（guji-char v0.6，CV0 11-24 定）：册内唯一正整数，发了永不改、永不复用。
// 双写期：票、意见照旧按格位 a（或条目）落键，u 只是值里多带一个字段；中心库 web_inbox 由生成列 u 从 value 取出来建索引。
// 单上／条目里没有 u 的（已作废格、老条目）不带，照收。
export const U_MAX = 99_999_999;
const RE_CELL_AT = /^\d{1,6}:\d{1,7}:-?\d{1,4}(?:[ab]{1,2})?(?:\.[1-9])?$/; // .n 是叠格后缀（char v0.8，圈十五＝.1 十、.2 五） // 与 cellreview／charfix 同一格位口径

/** 可选的 u：缺省（undefined／null／''）返回 { value: undefined }；带了就须是 1..U_MAX 的整数 */
export function optU(v, name = 'u') {
  if (v === undefined || v === null || v === '') return { value: undefined };
  if (!Number.isInteger(v) || v < 1 || v > U_MAX) return { error: `${name} 须为正整数（字格永久编号）` };
  return { value: v };
}

/** 一对可选的 u（起止）：两个都带或都不带 */
export function optUPair(start, end, names = ['u_start', 'u_end']) {
  const s = optU(start, names[0]);
  if (s.error) return s;
  const e = optU(end, names[1]);
  if (e.error) return e;
  if ((s.value === undefined) !== (e.value === undefined)) return { error: `${names[0]}／${names[1]} 须同时给出` };
  return { value: s.value === undefined ? undefined : { [names[0]]: s.value, [names[1]]: e.value } };
}

// ---- 网站收件箱（A20 Worker /v1/web/inbox，中心库 D1；11-22 起是唯一真源，EdgeOne KV 已退役）----
// 地址默认 https://data.open-guji.com（可用 WEB_INBOX_URL 覆盖）；令牌默认用 FEEDBACK_ADMIN_TOKEN（web 角色，可用 WEB_INBOX_TOKEN 覆盖）。
// 一次请求只调有限几次（EdgeOne 单次函数对外 fetch 约 64 次后 502）。
const INBOX_KINDS = ['cellreview', 'charfix', 'thread', 'fixstate', 'kv']; // 12-12 去掉 feedback（反馈已在 Worker feedback 表） // released_wrong／ref_review／cluster_vote：Worker 须先认该 kind； pending（整张待审单）11-28 退役，不再写
const INBOX_KEY_RE = /^[A-Za-z0-9:_.|~-]{1,200}$/;
function envVar(context, name) {
  if (context && context.env && context.env[name]) return String(context.env[name]);
  try { return (typeof globalThis[name] !== 'undefined' && globalThis[name]) ? String(globalThis[name]) : ''; } catch { return ''; }
}

export function inboxBaseToken(context) {
  return {
    base: (envVar(context, 'WEB_INBOX_URL') || 'https://data.open-guji.com').replace(/\/+$/, ''),
    token: envVar(context, 'WEB_INBOX_TOKEN') || envVar(context, 'FEEDBACK_ADMIN_TOKEN'),
  };
}

/** 必须写成：等 Worker 回 2xx，失败重试 1 次再抛错（要么成要么 500）。成功返回贡献分（0＝没有）。 */
export async function writeInboxStrict(context, kind, key, value, ts) {
  return writeInboxStrictMany(context, kind, [{ key, value, ts }]);
}

/** Worker 一次最多收 100 条（manager doc/数据库/网站收件箱.md） */
const INBOX_WRITE_BATCH = 100;

/** 同一类多条一起写（阅读页「编辑正文」一次交几十处）：每 100 条一个请求，各自失败重试 1 次再抛错。 */
export async function writeInboxStrictMany(context, kind, entries) {
  const { base, token } = inboxBaseToken(context);
  if (!token) throw new Error('D1 收件箱没有令牌（WEB_INBOX_TOKEN／FEEDBACK_ADMIN_TOKEN）');
  const items = entries.map(({ key, value, ts }) => {
    if (!INBOX_KINDS.includes(kind) || !INBOX_KEY_RE.test(key) || key.length > 200 || !value || typeof value !== 'object') throw new Error(`D1 收件箱键或类型不合法：${kind} ${String(key).slice(0, 80)}`);
    return { kind, key, value, ...(ts ? { ts } : {}) };
  });
  let awarded = 0; // 贡献分：Worker 回包里的 award.points（没有＝不计分），只用来给读者弹「+N」，不影响写入成败
  for (let i = 0; i < items.length; i += INBOX_WRITE_BATCH) {
    const body = JSON.stringify({ items: items.slice(i, i + INBOX_WRITE_BATCH) });
    let lastErr;
    let ok = false;
    const attempts = []; // 每次尝试的诊断：{n, ms, status 或 err}，失败时挂在错误上，成功的由调用方用 lastWriteDiag 取
    for (let attempt = 1; attempt <= 2 && !ok; attempt += 1) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4000);
      const t0 = Date.now();
      try {
        const res = await fetch(`${base}/v1/web/inbox`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body,
          signal: ctl.signal,
        });
        attempts.push({ n: attempt, ms: Date.now() - t0, status: res.status });
        if (res.ok) { ok = true; awarded += await awardOf(res); break; }
        lastErr = new Error(`D1 收件箱写入 HTTP ${res.status}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      } catch (e) {
        lastErr = e;
        attempts.push({ n: attempt, ms: Date.now() - t0, err: (e && e.name === 'AbortError') ? 'timeout4s' : String((e && e.message) || e).slice(0, 60) });
      } finally { clearTimeout(timer); }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 250));
    }
    lastWriteDiag = attempts;
    if (!ok) { if (lastErr && typeof lastErr === 'object') lastErr.attempts = attempts; throw lastErr; }
  }
  return awarded;
}

/** Worker 写入回包里的贡献分（award.points）；读不出来按 0。只读回包，不多发请求。 */
async function awardOf(res) {
  try {
    const p = (await res.json())?.award?.points;
    return Number.isInteger(p) && p > 0 && p < 1000 ? p : 0;
  } catch { return 0; }
}

/** 精校票（普通单格票）直接存 text_decision：POST Worker /v1/web/vote {vote}，失败重试 1 次再抛错（同票同 ts 幂等）。成功返回这票得的贡献分（0＝没有）。 */
export async function writeBallotStrict(context, vote) {
  const { base, token } = inboxBaseToken(context);
  if (!token) throw new Error('Worker 没有令牌（WEB_INBOX_TOKEN／FEEDBACK_ADMIN_TOKEN）');
  const body = JSON.stringify({ vote });
  let lastErr;
  const attempts = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const t0 = Date.now();
    try {
      const res = await fetch(`${base}/v1/web/vote`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body, signal: ctl.signal });
      attempts.push({ n: attempt, ms: Date.now() - t0, status: res.status });
      if (res.ok) { lastWriteDiag = attempts; return awardOf(res); }
      lastErr = new Error(`Worker 投票写入 HTTP ${res.status}`);
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (e) {
      lastErr = e;
      attempts.push({ n: attempt, ms: Date.now() - t0, err: (e && e.name === 'AbortError') ? 'timeout4s' : String((e && e.message) || e).slice(0, 60) });
    } finally { clearTimeout(timer); }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 250));
  }
  lastWriteDiag = attempts;
  if (lastErr && typeof lastErr === 'object') lastErr.attempts = attempts;
  throw lastErr;
}

/** 最近一次 writeInboxStrictMany 的各次尝试（isolate 内最后一次，仅供日志；并发时可能串，只作参考） */
let lastWriteDiag = [];
export function getLastWriteDiag() { return lastWriteDiag; }

/** 读一页：kind、可选 prefix／book、after（seq）、limit。返回 { items:[{seq,key,value,...}], next, hasMore }；失败抛错。 */
export async function readInboxPage(context, { kind, prefix = '', book = '', after = 0, limit = 200 }) {
  const { base, token } = inboxBaseToken(context);
  if (!token) throw new Error('D1 收件箱没有令牌');
  const q = new URLSearchParams({ kind, limit: String(limit), after: String(after) });
  if (prefix) q.set('prefix', prefix);
  if (book) q.set('book', book);
  // 上游（Worker／D1）偶发 5xx、超时或断连：重试 1 次再抛错；4xx 不重试。
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(`${base}/v1/web/inbox?${q}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
      if (res.ok) return await res.json();
      lastErr = new Error(`D1 收件箱读取 HTTP ${res.status}`);
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (e) {
      lastErr = e;
    } finally { clearTimeout(timer); }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 300));
  }
  throw lastErr;
}

/** 读某前缀下全部行（翻页读完，最多 max 行）：返回 [{key,value,ts,seq}]；失败抛错。 */
export async function readInboxAll(context, { kind, prefix = '', book = '', max = 5000 }) {
  const out = [];
  let after = 0;
  for (;;) {
    const page = await readInboxPage(context, { kind, prefix, book, after, limit: 500 });
    out.push(...(page.items || []));
    if (!page.hasMore || out.length >= max) return out;
    after = page.next;
  }
}

/** 一章待审格直接由条目现拼（Worker GET /v1/web/pending-doc，2026-11-27 去 rev）：`{found, cells[], released[], items, live, at}`，没有 rev。
 *  只有「Worker 明确说没有这章」（404 或 found:false）才返回 null（调用方给 404）；
 *  超时、网络错、Worker 5xx／429 是暂时读不到，重试 1 次仍不行就抛错（调用方给 503、不缓存）——
 *  不能把「暂时读不到」当成「这章没有待审」回给读者：12-07 史記有整章待审一过性显示成空（逐册相加 20/25，实为 26）。 */
export async function readPendingDocItems(context, book, vol) {
  const { base, token } = inboxBaseToken(context);
  if (!token) throw new Error('pending-doc: no inbox token');
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 300));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch(`${base}/v1/web/pending-doc?${new URLSearchParams({ book, vol })}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
      if (res.status === 404) return null;
      if (!res.ok) { lastErr = new Error(`pending-doc: worker HTTP ${res.status}`); continue; }
      const doc = await res.json();
      return doc && doc.found && Array.isArray(doc.cells) ? doc : null;
    } catch (e) {
      lastErr = e;
    } finally { clearTimeout(timer); }
  }
  throw lastErr || new Error('pending-doc: unavailable');
}

/** 一本书各章现算后还剩几格待审（Worker GET /v1/web/pending-live-index）：`{book, at, counts:{章:格数}}`；读不到返回 null。 */
export async function readPendingLiveCounts(context, book) {
  const { base, token } = inboxBaseToken(context);
  if (!token) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(`${base}/v1/web/pending-live-index?${new URLSearchParams({ book })}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    if (!res.ok) return null;
    const out = await res.json();
    return out && out.counts && typeof out.counts === 'object' ? out : null;
  } catch {
    return null;
  } finally { clearTimeout(timer); }
}

/** 读 Worker 上一个公开读口（如 /v1/web/discuss）：`path` 以 /v1/web/ 开头，`params` 是已校验的查询参数；读不到返回 null。 */
/** 往 Worker 的 /v1/web/<名> 发一次 POST（JSON），返回 { status, data }；连不上 status=0。不重试：回复要用户自己再点，免得重复。 */
export async function workerPost(context, path, body) {
  const { base, token } = inboxBaseToken(context);
  if (!token || !/^\/v1\/web\/[a-z-]+$/.test(path)) return { status: 0, data: null };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: ctl.signal });
    let data = null;
    try { data = await res.json(); } catch { /* 无正文 */ }
    return { status: res.status, data };
  } catch {
    return { status: 0, data: null };
  } finally { clearTimeout(timer); }
}
export async function readWorkerGet(context, path, params) {
  const { base, token } = inboxBaseToken(context);
  if (!token || !/^\/v1\/web\/[a-z-]+$/.test(path)) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(`${base}${path}?${params}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally { clearTimeout(timer); }
}

/** 读单键；没有返回 null。 */
export async function readInboxOne(context, kind, key) {
  const page = await readInboxPage(context, { kind, prefix: key, limit: 20 });
  return (page.items || []).find((r) => r.key === key) || null;
}

/** 删单键；失败抛错。 */
export async function deleteInboxStrict(context, kind, key) {
  const { base, token } = inboxBaseToken(context);
  if (!token) throw new Error('D1 收件箱没有令牌');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetch(`${base}/v1/web/inbox?${new URLSearchParams({ kind, key })}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    if (!res.ok) throw new Error(`D1 收件箱删除 HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

// ---------- KV 的 D1 替身（11-22：网站 KV 全搬 D1）----------
// getKV／getAuthKV 等返回这个对象：get/put/delete/list 的形状沿用旧 EdgeOne KV（11-23 起 EdgeOne KV 已退役，只剩这一个后端），
// 数据落在中心库 web_inbox 的 kind=kv（键里 KEY_RE 不收的字符转成 ~xxxx~，值原样存字符串 s，expirationTtl 存成 exp）。
const KV_ENC_RE = /[^A-Za-z0-9:_.|-]/g;
const kvEnc = (k) => String(k).replace(KV_ENC_RE, (c) => `~${c.charCodeAt(0).toString(16).padStart(4, '0')}~`);
const kvDec = (k) => String(k).replace(/~([0-9a-f]{4})~/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
export const kvEncKey = kvEnc;
// legacyName 只给单测用：jest 下（有 JEST_WORKER_ID）若 env／全局里放了同名的内存 KV 替身就用它，免得几十个测试都改成走假 fetch；
// 线上（EdgeOne 无 process.env.JEST_WORKER_ID）永远走 D1，不再读任何 EdgeOne KV 绑定。
function testKvStub(context, legacyName) {
  try {
    if (!legacyName || typeof process === 'undefined' || !process.env || !process.env.JEST_WORKER_ID) return null;
    if (context && context.env && context.env[legacyName]) return context.env[legacyName];
    return globalThis[legacyName] || null;
  } catch { return null; }
}
export function d1Kv(context, legacyName) {
  const stub = testKvStub(context, legacyName);
  if (stub) return stub;
  const live = (row) => row && row.value && typeof row.value.s === 'string' && !(row.value.exp && row.value.exp < Date.now());
  const { base, token } = inboxBaseToken(context);
  return {
    ...opsMethods({ base, token }),
    async get(key, type) {
      const row = await readInboxOne(context, 'kv', kvEnc(key));
      if (!live(row)) return null;
      return type === 'json' ? JSON.parse(row.value.s) : row.value.s;
    },
    async put(key, text, opts = {}) {
      const value = { s: typeof text === 'string' ? text : String(text) };
      if (opts && opts.expirationTtl) value.exp = Date.now() + opts.expirationTtl * 1000;
      await writeInboxStrict(context, 'kv', kvEnc(key), value);
    },
    async delete(key) { await deleteInboxStrict(context, 'kv', kvEnc(key)); },
    async list({ prefix = '', limit = 256, cursor = '' } = {}) {
      const rows = (await readInboxAll(context, { kind: 'kv', prefix: kvEnc(prefix), max: 20000 })).filter(live)
        .map((r) => ({ key: kvDec(r.key) })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const start = /^\d+$/.test(cursor) ? parseInt(cursor, 10) : 0;
      const keys = rows.slice(start, start + limit);
      const done = start + limit >= rows.length;
      return { keys, complete: done, cursor: done ? '' : String(start + limit) };
    },
  };
}

function getKV(context) {
  // fb_／fbimg: 两类键固定读写 Worker 的 feedback 表（见 feedback-store.js），其它键（限速、成员…）走 KV 替身。
  // 单测里有内存 KV 替身时直接用替身（同 d1Kv 的口径），不走 Worker。
  const stub = testKvStub(context, 'FEEDBACK_KV');
  if (stub) return stub;
  const { base, token } = inboxBaseToken(context);
  return withFeedbackD1(d1Kv(context, 'FEEDBACK_KV'), { base, token, sha256Hex });
}
function getJwtSecret(context) {
  if (context && context.env && context.env.AUTH_JWT_SECRET) return context.env.AUTH_JWT_SECRET;
  return (typeof AUTH_JWT_SECRET !== 'undefined') ? AUTH_JWT_SECRET : null;
}
function getCookie(request, name) {
  const c = request.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function b64urlEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function b64urlDecode(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = str.length % 4;
  if (pad) str += '===='.slice(pad);
  const bin = atob(str);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return arr;
}
async function hmacSign(data, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return b64urlEncode(new Uint8Array(sig));
}
async function verifyJWT(token, secret) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const data = `${parts[0]}.${parts[1]}`;
  const expect = await hmacSign(data, secret);
  if (!constantTimeEqual(expect, parts[2])) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}
// H1（SEC overview#134）：令牌的 tv 必须等于成员记录的 tokenVersion（join／改角色／删除时 +1）。
// 旧令牌没有 tv、旧记录没有 tokenVersion 的一律视为失效。
function tokenVersionOk(payload, member) {
  const v = member && member.tokenVersion;
  return Number.isInteger(v) && v > 0 && !!payload && payload.tv === v;
}
/** Authorization: Bearer <token>；没带返回 undefined。M1：不再认 ?token= 查询串（会进访问日志／Referer）。 */
function bearerToken(request) {
  const h = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  return h || undefined;
}
/**
 * 验 AI 固定 token 用的只读 KV，和 getKV 读的是同一份（`ai_token:` 不是 fb_ 键，getKV 也只是转给 d1Kv）。
 * 不用 getKV：它会把整套反馈读写代码（feedback-store.js、d1Kv 的写入与限速）打进每个查登录的接口，
 * 2026-12-31 因此 /api/auth/me 从 11 KB 涨到 34 KB、全部边缘函数从 643 KB 涨到 842 KB。
 */
export function aiTokenKv(context) {
  const stub = testKvStub(context, 'FEEDBACK_KV');
  if (stub) return stub;
  return {
    async get(key, type) {
      const v = (await readInboxOne(context, 'kv', kvEnc(key)))?.value;
      if (!v || typeof v.s !== 'string' || (v.exp && v.exp < Date.now())) return null;
      return type === 'json' ? JSON.parse(v.s) : v.s;
    },
  };
}
async function checkMemberCookie(request, context, allowedRoles) {
  const aiToken = extractAiToken(request);
  if (aiToken) {
    const aiMember = await verifyAiToken(resolveAiTokenStore(context, aiTokenKv(context)), aiToken, context);
    if (!aiMember || !aiMember.role) return null;
    if (allowedRoles && !allowedRoles.includes(aiMember.role)) return null;
    return aiMember;
  }
  const secret = getJwtSecret(context);
  const token = getCookie(request, 'session');
  if (!secret || !token) return null;
  const payload = await verifyJWT(token, secret);
  if (!payload || !payload.sub) return null;
  const store = memberStore(context);
  if (!store) return null;
  let member = null;
  try { member = await store.get(payload.sub); } catch { return null; }
  if (!member || typeof member !== 'object' || member._deleted || !member.role) return null;
  if (!tokenVersionOk(payload, member)) return null;
  if (allowedRoles && !allowedRoles.includes(member.role)) return null;
  return { ...member, email: payload.sub };
}

// --- 会员身份（提交带 ID）---
// 会员号是整站唯一的会员 ID：8 位＝7 位随机＋1 位校验，Crockford Base32 字母表去掉易混的 I L O U，
// 存储用紧凑形式（K7QM2XR9），给人看写成 K7QM-2XR9。随机、不由邮箱推出，改邮箱也不变；
// 全站唯一由认证库 member.code 的主键保证（Worker 发号）。校验位只防抄错念错，不是密码，也不防猜号。
// 身份只从已验签的 session cookie（或经校验的 AI 固定 token）来，永不采信请求体里的任何「我是谁」。
// 老成员记录里若有 uid（11-27 短暂用过 UUIDv7），原样保留当旧别名，供迁移旧票用。
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_WEIGHTS = [1, 3, 5, 7, 9, 11, 13]; // 奇数权重：单字符错必被发现
function codeCheckChar(body) {
  let sum = 0;
  for (let i = 0; i < 7; i += 1) sum += CODE_WEIGHTS[i] * CODE_ALPHABET.indexOf(body[i]);
  return CODE_ALPHABET[sum % 32];
}
/** 用户输入（可带横线、空格、小写、O/I/L 写错）→ 紧凑会员号；形状或校验位不对返回 null。 */
function normalizeMemberCode(input) {
  if (typeof input !== 'string') return null;
  const c = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(c)) return null;
  return codeCheckChar(c.slice(0, 7)) === c[7] ? c : null;
}
const formatMemberCode = (c) => (typeof c === 'string' && c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : '');
/** 成员的紧凑会员号（Worker 登录时发号并保存，边缘不再发号）；记录里没有合法号返回 null。 */
function ensureMemberId(member) {
  return member && normalizeMemberCode(member.code) === member.code ? member.code : null;
}
/** 已登录会员（任意角色）→ { id, code, email, role, nickname? }；id 紧凑、code 带横线给人看。匿名或 cookie 无效 → null。 */
async function memberFromRequest(request, context) {
  const m = await checkMemberCookie(request, context, null);
  if (!m) return null;
  const id = ensureMemberId(m);
  if (!id) return null;
  return {
    id,
    code: formatMemberCode(id),
    email: m.email,
    role: m.role,
    ...(typeof m.nickname === 'string' && m.nickname ? { nickname: m.nickname } : {}),
    ...(m.isBot ? { isBot: true } : {}),
    ...(m.authType ? { authType: m.authType } : {}),
  };
}
/** 提交的投票人：登录会员＝会员号（跨设备同一票）；匿名＝sha256(aid|ip) 前 16 位（旧规则）。 */
async function submitterVoter(request, context, aid, ip) {
  const member = await memberFromRequest(request, context);
  if (member) return { voter: member.id, member };
  return { voter: (await sha256Hex(`${aid}|${ip}`)).slice(0, 16), member: null };
}


// --- M3（SEC overview#134）：公开提交的输入约束与按 IP 限速 ---

const MAX_REF_LEN = 500; // pageUrl／resourceId 上限：两者会原样进公开读，不许塞大段文本
/** 可选字符串字段：缺省给 ''，非字符串返回 null（调用方回 400），超长截断。 */
function optionalRef(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') return null;
  return v.slice(0, MAX_REF_LEN);
}

// 同一 IP 每 RATE_LIMIT_WINDOW_SECONDS 最多 RATE_LIMIT_MAX 条，超了回 429。
// 计数放收件箱（kind=kv），key 用 IP 的 sha256（反馈记录本身不存 IP，这里也不存明文 IP）。
// 固定窗口：窗口从该 IP 本窗口第一条算起。KV 最终一致，并发下可能多放过一两条，够用。
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_SECONDS = 10 * 60;
const RATE_LIMIT_PREFIX = 'ratelimit:feedback:'; // 不以 fb_ 开头

// 只认 EdgeOne 挂在 request.eo.clientIp 上的客户端 IP（FX3b，overview#196）。
// 不回落到请求头：X-Forwarded-For 之类由客户端可随意填写，拿来当限速键等于让人每次换一个
// 名额；也不回落到 'unknown'：那会让所有取不到 IP 的读者挤同一个名额、互相误伤。
// 取不到就返回 null，由 checkRateLimit 跳过限速并记 warn。
function getClientIp(request) {
  // 经缓存层回源时，真实访客 IP 在 eo-connecting-ip，仅当带对 X-Kyg-Shield 密钥才采用（见 shield.js）
  const viaShield = shieldClientIp(request);
  if (viaShield) return viaShield;
  const ip = request && request.eo && request.eo.clientIp;
  return typeof ip === 'string' && ip.trim() ? ip.trim() : null;
}
async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
/**
 * 记一笔并判断是否超限：{ ok:true } 或 { ok:false, retryAfter }。
 * KV 出错时放行（记日志）：限速是防刷的增强项，不因它坏了挡住正常读者。
 */
async function checkRateLimit(kv, request, cost = 1) {
  if (!kv) return { ok: true };
  const ip = getClientIp(request);
  if (!ip) {
    console.warn('反馈限速：取不到 request.eo.clientIp，本条跳过限速');
    return { ok: true };
  }
  const nowS = Math.floor(Date.now() / 1000);
  try {
    return await ratePass(kv, RATE_LIMIT_PREFIX + (await sha256Hex(ip)), { limit: RATE_LIMIT_MAX, windowS: RATE_LIMIT_WINDOW_SECONDS, cost });
  } catch (e) {
    console.error('反馈限速计数失败（放行）:', e);
    return { ok: true };
  }
}

// --- 截图（读者可选，最多 3 张；公开反馈的截图公开）---
// 存放：每张单独一条 KV（key `fbimg:<反馈id>:<序号>`，不以 fb_ 开头，列反馈扫不到），值 {type,data(base64)}。
// 反馈记录里只存 images:[{type,size}]。公开读（toPublic）剔除 images 数组，只露 imageCount；
// 取图只走 GET ?image=<id>.<n>：管理凭证（token 或成员 cookie）都能取；
// 其余人只能取「公开可见」反馈（isPubliclyVisible）的截图（12-12 Sheldon 定：截图公开）。
const IMAGE_PREFIX = 'fbimg:';
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 700 * 1024; // 解码后单张上限（浏览器端先压到 ~400KB 内）
const MAX_IMAGES_TOTAL_BYTES = 1800 * 1024;

/** 看文件头判类型，不信客户端声明与后缀；认不出返回 null */
function sniffImageType(b) {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/** 校验并解析请求里的 images（data URL 数组）。返回 { items:[{type,size,data}] } 或 { error } */
function parseImages(raw) {
  if (raw === undefined || raw === null) return { items: [] };
  if (!Array.isArray(raw)) return { error: 'images 须为数组' };
  if (raw.length > MAX_IMAGES) return { error: `最多上传 ${MAX_IMAGES} 张截图` };
  const items = [];
  let total = 0;
  for (const s of raw) {
    const m = typeof s === 'string' ? /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(s) : null;
    if (!m) return { error: '截图格式不对（只收 jpeg／png／webp）' };
    const b64 = m[1];
    if (b64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) return { error: '单张截图过大' };
    let bytes;
    try { bytes = b64urlDecode(b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')); } catch { return { error: '截图数据损坏' }; }
    if (bytes.length > MAX_IMAGE_BYTES) return { error: '单张截图过大' };
    const type = sniffImageType(bytes);
    if (!type) return { error: '截图格式不对（只收 jpeg／png／webp）' };
    total += bytes.length;
    if (total > MAX_IMAGES_TOTAL_BYTES) return { error: '截图总大小过大' };
    items.push({ type, size: bytes.length, data: b64 });
  }
  return { items };
}

// --- KV 模式 ---

/** 读者改／删／评论自己那条反馈的凭据（随机 24 位 base36，只在提交响应里给一次） */
function newEditKey() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => (x % 36).toString(36)).join('');
}
/** editKey → 库里存的哈希（sha256 前 32 位十六进制） */
export async function hashEditKey(key) {
  return (await sha256Hex(String(key))).slice(0, 32);
}

async function kvPost(kv, type, content, pageUrl, resourceId, contact, test, subtype, images = [], at = undefined, memberId = '', authorName = '') {
  const id = generateId();
  const record = {
    id,
    type,
    content: content.trim(),
    pageUrl: pageUrl || '',
    resourceId: resourceId || '',
    createdAt: new Date().toISOString(),
    status: 'pending',
    reply: '',
  };
  // 分块 A：入口分类（只写 category，不写 assignee——认领是站方的动作）
  record.category = classifyFeedback({ type, pageUrl, content: record.content });
  if (subtype) record.subtype = subtype; // 已在入口校验过；不传则不写，读时按 unspecified
  if (at?.cell) record.cell = at.cell;
  if (at?.u) record.u = at.u;
  if (contact) record.contact = contact;
  if (memberId) record.member = memberId;
  if (memberId && authorName) record.authorName = String(authorName).slice(0, 40); // 提交时的昵称快照，公开读当作者名
  // 读者自己改／删／追加评论的凭据：editKey 只在提交响应里给一次（前端记在本机），库里只存它的哈希；
  // 登录会员另可凭会员号（record.member）操作，见 feedback-owner.js
  const editKey = newEditKey();
  record.ownerHash = await hashEditKey(editKey);
  if (test) record.test = true;
  // contact 类型（想参与/联系我们）永远不公开：与 isPubliclyVisible 的 type 判断互为
  // 双保险，这里顺手把 visibility 也标成 hidden，admin 列表上看得出「已隐藏」
  if (type === 'contact') record.visibility = 'hidden';
  if (images.length) {
    // 先写图再写记录：图写失败整条提交失败，不留「有记录没图」的半成品
    for (let i = 0; i < images.length; i += 1) {
      await kv.put(`${IMAGE_PREFIX}${id}:${i}`, JSON.stringify({ type: images[i].type, data: images[i].data }));
    }
    record.images = images.map((im) => ({ type: im.type, size: im.size }));
  }
  await kv.put(id, JSON.stringify(record));
  invalidateListCache();
  return { id, editKey };
}

/**
 * 公开读要剔除的记录与字段（见文件头）。旧记录没有 visibility 字段，按公开处理。
 * type==='contact'（想参与/联系我们）永远不公开——这是唯一判据，不依赖 visibility
 * 是否被正确设置（哪怕将来某处代码手滑把它设成了 public，这里仍然拦得住）。
 */
function isPubliclyVisible(rec) {
  return rec && rec.visibility !== 'hidden' && rec.test !== true && rec.type !== 'contact';
}

// --- F1（Q1-01）：公开读自由文本脱敏 ---
// `contact` 字段整个剔除（见下）拦不住读者把联系方式**写在 content/reply 正文里**——
// 32 卡 Q1 巡检查出真实一例（一条邮箱）。这里对公开读的 content/reply 做模式脱敏；
// 存储原文不动（不回写 KV），管理读（token/成员 cookie）原样返回。
// 顺序：先证件号（18 位，最长，避免被手机号正则截头咬掉一段）→ 手机号 → QQ/微信 → 邮箱。
const RE_ID_CARD = /(?<!\d)[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;
// 中国大陆手机号：11 位，1[3-9] 开头，可带 +86／0086／86 前缀与常见分隔；前后不挨其他数字
// （避免咬中更长数字串里的一段，例如证件号、书号）。
const RE_PHONE = /(?<![\w])(?:\+?86[-\s]?|0086[-\s]?)?1[3-9]\d{9}(?!\d)/g;
const RE_EMAIL = /[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// QQ／微信：提示词后面紧跟着的号码/账号才算——「微信读书」「QQ音乐」这类提示词后面
// 没有号码的，不动。vx／wx 是英文缩写，容易撞上英文单词（如 wxWidgets），要求提示词与
// 账号之间至少有一个分隔符（冒号/空格/中文字样），不允许零间隔直接接字母。
const RE_QQ_WX_ZH = /(QQ|微信)([\s:：号是为]{0,4})([0-9A-Za-z_-]{5,20})/gi;
const RE_VX_WX_EN = /\b(vx|wx)([\s:：号是为-]{1,4})([0-9A-Za-z_-]{5,20})/gi;

function desensitizeText(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  out = out.replace(RE_ID_CARD, '***');
  out = out.replace(RE_PHONE, '1**********');
  out = out.replace(RE_QQ_WX_ZH, '$1$2***');
  out = out.replace(RE_VX_WX_EN, '$1$2***');
  out = out.replace(RE_EMAIL, '***@***');
  return out;
}

/**
 * 公开读剔除 contact（读者联系方式）与 updatedBy（G-23 第二批新加——是成员邮箱或
 * 'token'，公开返回会把处置反馈的站方成员邮箱泄露出去，不能带出去），并对
 * content/reply 做脱敏（见 desensitizeText）。
 */
function toPublic(rec) {
  // routedIssue 是内部转办的 issue 号、resolvedRef 是内部处理凭据（commit／issue），都不公开
  const { contact, updatedBy, routedIssue, resolvedRef, images, member, authorName, ownerHash, revisions, comments, ...rest } = rec; // eslint-disable-line no-unused-vars
  // 作者：会员有昵称显示昵称，没有就显示会员号前 4 位（会员号本身不公开）；匿名不带
  if (typeof member === 'string' && member) rest.author = (typeof authorName === 'string' && authorName) || member.slice(0, 4);
  // 读者追加的评论公开（同样脱敏）；ownerHash 是读者凭据的哈希、revisions 是改前的旧稿（只给站方看）
  if (Array.isArray(comments) && comments.length) {
    rest.comments = comments.map((c) => ({ id: c.id, at: c.at, text: desensitizeText(c.text) }));
  }
  // 旧记录没有 subtype：读时按 unspecified，不回写
  if (!rest.subtype) rest.subtype = 'unspecified';
  // 截图公开：只露张数（图本身走 ?image=<id>.<n>）
  if (Array.isArray(images) && images.length) rest.imageCount = Math.min(images.length, 3);
  // 旧记录没有 category：读时按 type 推，不回写
  if (!rest.category) rest.category = legacyCategory(rest.type);
  if (typeof rest.content === 'string') rest.content = desensitizeText(rest.content);
  if (typeof rest.reply === 'string') rest.reply = desensitizeText(rest.reply);
  return rest;
}

async function listAllKeys(kv) {
  const names = [];
  let cursor = '';
  for (let i = 0; i < 100; i += 1) {
    const opts = { prefix: 'fb_', limit: 256 };
    if (cursor) opts.cursor = cursor;
    const r = await kv.list(opts);
    for (const k of r.keys || []) names.push(k.key);
    if (r.complete || !r.cursor) break;
    cursor = r.cursor;
  }
  return names;
}

/**
 * 按时间倒序取反馈。
 *
 * 2026-09-24 查出的坑（G-23 A2）：KV 按 key 升序返回，key 是 `fb_<毫秒>_…`，
 * 旧写法 `kv.list({limit})` 取到的是**最旧**的一页，再在页内倒序——
 * 反馈一多，首页只剩最早那批；按 resourceId 过滤只扫前 256 个 key，更新的书页反馈直接看不见。
 * 现在先列全部 key（只是 key，便宜），按 key 倒序（毫秒位数固定，字典序即时间序），
 * 再从新往旧取值、过滤，够数即停。
 *
 * cursor 语义改为「上一页扫到的最后一个 key」，下一页从比它更旧的开始。
 *
 * 代价：每次读都列一遍全部 key；按 resourceId 过滤时最坏要读遍所有值。
 * 现在只有十几条，无所谓；到上千条再给 resourceId 建索引 key。
 */
async function kvGet(kv, limit, cursor, resourceId, full, stats) {
  // 公开读：存储能直接列出公开可见的 id 就只读这些（隐藏／测试的不必逐条白读，反馈一多列表就超 8 秒预算）；管理读（full）仍列全部
  const all = (!full && typeof kv.listPublicIds === 'function') ? await kv.listPublicIds() : await listAllKeys(kv);
  const names = all.sort().reverse();
  let start = 0;
  if (cursor) {
    const idx = names.indexOf(cursor);
    start = idx >= 0 ? idx + 1 : names.findIndex((n) => n < cursor);
    if (start < 0) start = names.length;
  }

  const items = [];
  let i = start;
  const BATCH = 20;
  while (i < names.length && items.length < limit) {
    const batch = names.slice(i, i + BATCH);
    const vals = await Promise.all(batch.map((k) => kv.get(k, 'json').catch(() => {
      // 单条读失败照旧跳过（一条坏记录不该拖垮整个列表），但记下来：带缓存的公开读不能把残缺列表缓存 30 秒
      if (stats) stats.failed += 1;
      return null;
    })));
    for (let j = 0; j < batch.length; j += 1) {
      i += 1;
      const val = vals[j];
      if (!val) continue;
      if (resourceId && val.resourceId !== resourceId) continue;
      if (!full && !isPubliclyVisible(val)) continue;
      items.push(full ? val : toPublic(val));
      if (items.length >= limit) break;
    }
  }

  // 游标取「最后扫过的一条」而非「最后返回的一条」：被过滤掉的也不必下一页再扫一遍
  const hasMore = i < names.length;
  return { items, cursor: hasMore ? names[i - 1] : '', hasMore };
}

// --- 分块 A：分流字段校验 ---
const RE_ROUTED_ISSUE = /^[\w.-]+\/[\w.-]+#\d+$/;
// resolvedRef：`owner/repo@sha`（7～40 位十六进制）或 `owner/repo#n`
const RE_RESOLVED_REF = /^[\w.-]+\/[\w.-]+(?:@[0-9a-f]{7,40}|#\d+)$/;

/** 返回错误文案；合法（含全部未传）返回 ''。assignee／routedIssue 传空串或 null 表示清除。 */
function validateTriage({ category, assignee, routedIssue, subtype, resolvedRef }) {
  if (category !== undefined && !CATEGORIES.includes(category)) return '无效的分类';
  if (assignee !== undefined && assignee !== null && assignee !== '' && !ASSIGNEES.includes(assignee)) return '无效的认领块';
  if (routedIssue !== undefined && routedIssue !== null && routedIssue !== ''
    && !(typeof routedIssue === 'string' && RE_ROUTED_ISSUE.test(routedIssue))) return '无效的转办 issue 号';
  if (subtype !== undefined && !SUBTYPES.includes(subtype)) return '无效的子类';
  if (resolvedRef !== undefined && resolvedRef !== null && resolvedRef !== ''
    && !(typeof resolvedRef === 'string' && RE_RESOLVED_REF.test(resolvedRef))) return '无效的处理凭据';
  return '';
}

// --- KV PATCH ---

/**
 * @param {{status?, reply?, visibility?, test?, type?, duplicateOf?, category?, assignee?, routedIssue?, subtype?, resolvedRef?, updatedBy?}} patch
 *   调用方已按 ALLOWED_STATUSES／ALLOWED_TYPES／['public','hidden'] 校验过合法值。
 */
async function kvPatch(kv, id, patch) {
  const record = await kv.get(id, 'json');
  if (!record) return null;
  if (patch.status) record.status = patch.status;
  if (patch.reply !== undefined) record.reply = patch.reply;
  if (patch.visibility) record.visibility = patch.visibility;
  if (patch.test !== undefined) record.test = patch.test === true;
  if (patch.type) record.type = patch.type;
  if (patch.duplicateOf) record.duplicateOf = patch.duplicateOf;
  if (patch.category) record.category = patch.category;
  if (patch.routedIssue !== undefined) {
    if (patch.routedIssue) record.routedIssue = patch.routedIssue; else delete record.routedIssue;
  }
  if (patch.subtype) record.subtype = patch.subtype;
  if (patch.resolvedRef !== undefined) {
    if (patch.resolvedRef) record.resolvedRef = patch.resolvedRef; else delete record.resolvedRef;
  }
  // assignee：'' 或 null 表示取消认领。claimedAt 只在「首次出现非空 assignee」时由服务端写，
  // 之后换人不改；取消认领则清掉
  if (patch.assignee !== undefined) {
    if (patch.assignee) {
      record.assignee = patch.assignee;
      if (!record.claimedAt) record.claimedAt = new Date().toISOString();
    } else {
      delete record.assignee;
      delete record.claimedAt;
    }
  }
  // contact 类型永远不公开：改成 contact 类型时顺手把 visibility 拨回 hidden
  // （公开读的真正拦截点是 isPubliclyVisible 的 type 判断，这里只是让 admin 显示一致）
  if (record.type === 'contact') record.visibility = 'hidden';
  record.updatedAt = new Date().toISOString();
  if (patch.updatedBy) record.updatedBy = patch.updatedBy;
  await kv.put(id, JSON.stringify(record));
  invalidateListCache();
  return record;
}

// --- 请求处理 ---

export async function onRequestPost(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);

  try {
    const body = await context.request.json();

    // action: "update" → 更新反馈状态/回复/类型/可见性（替代 PATCH，双轨：token 或 member cookie）
    if (body.action === 'update') {
      let auth = checkAdminAuth(body.token, context);
      let updatedBy = 'token';
      if (!auth.ok) {
        const member = await checkMemberCookie(context.request, context, ['reviewer', 'editor', 'admin']);
        if (member) { auth = { ok: true }; updatedBy = member.email; }
      }
      if (!auth.ok) {
        return new Response(JSON.stringify({ success: false, error: auth.error }), {
          status: auth.status, headers,
        });
      }
      const { id, status, reply, visibility, test, type, duplicateOf, category, assignee, routedIssue, subtype, resolvedRef } = body;
      if (!id || !id.startsWith('fb_')) {
        return new Response(JSON.stringify({ success: false, error: '无效的反馈 ID' }), {
          status: 400, headers,
        });
      }
      if (status && !ALLOWED_STATUSES.includes(status)) {
        return new Response(JSON.stringify({ success: false, error: '无效的状态值' }), {
          status: 400, headers,
        });
      }
      if (visibility !== undefined && !['public', 'hidden'].includes(visibility)) {
        return new Response(JSON.stringify({ success: false, error: '无效的可见性' }), {
          status: 400, headers,
        });
      }
      if (test !== undefined && typeof test !== 'boolean') {
        return new Response(JSON.stringify({ success: false, error: 'test 须为布尔值' }), {
          status: 400, headers,
        });
      }
      if (type !== undefined && !ALLOWED_TYPES.includes(type)) {
        return new Response(JSON.stringify({ success: false, error: '无效的反馈类型' }), {
          status: 400, headers,
        });
      }
      if (duplicateOf !== undefined && (typeof duplicateOf !== 'string' || !duplicateOf.startsWith('fb_'))) {
        return new Response(JSON.stringify({ success: false, error: '无效的重复目标 ID' }), {
          status: 400, headers,
        });
      }
      const triageErr = validateTriage({ category, assignee, routedIssue, subtype, resolvedRef });
      if (triageErr) {
        return new Response(JSON.stringify({ success: false, error: triageErr }), {
          status: 400, headers,
        });
      }
      const kv = getKV(context);
      if (!kv) {
        return new Response(JSON.stringify({ success: false, error: 'KV 未绑定' }), {
          status: 500, headers,
        });
      }
      if (duplicateOf !== undefined) {
        const target = await kv.get(duplicateOf, 'json');
        if (!target) {
          return new Response(JSON.stringify({ success: false, error: '目标反馈不存在' }), {
            status: 400, headers,
          });
        }
      }
      const updated = await kvPatch(kv, id, { status, reply, visibility, test, type, duplicateOf, category, assignee, routedIssue, subtype, resolvedRef, updatedBy });
      if (!updated) {
        return new Response(JSON.stringify({ success: false, error: '反馈不存在' }), {
          status: 404, headers,
        });
      }
      return new Response(JSON.stringify({ success: true, item: updated }), {
        status: 200, headers,
      });
    }

    // 默认：提交新反馈
    const { type, content } = body;
    const pageUrl = optionalRef(body.pageUrl);
    const resourceId = optionalRef(body.resourceId);
    if (pageUrl === null || resourceId === null) {
      return new Response(JSON.stringify({ success: false, error: 'pageUrl／resourceId 须为字符串' }), {
        status: 400, headers,
      });
    }
    // 联系方式：选填，只给站方看（公开读剔除）。只做长度与去空白，不校验格式——读者可能留微信号
    const contact = typeof body.contact === 'string' ? body.contact.trim().slice(0, 200) : '';
    // 测试数据：本地开发（Origin 是 localhost，条目页 BookDetailContent 的反馈表单在 localhost 下直连正式站）或探针显式带 test:true。
    // 照常落库（便于排查），但公开读看不到（G-23 A3）
    const origin = context.request.headers.get('origin') || '';
    const test = body.test === true || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

    if (!ALLOWED_TYPES.includes(type)) {
      return new Response(JSON.stringify({ success: false, error: '无效的反馈类型' }), {
        status: 400, headers,
      });
    }
    // 子类：可选，只在提交时校验取值；null／缺省＝不选
    const subtype = body.subtype == null ? undefined : body.subtype;
    if (subtype !== undefined && (typeof subtype !== 'string' || !SUBTYPES.includes(subtype))) {
      return new Response(JSON.stringify({ success: false, error: '无效的子类' }), {
        status: 400, headers,
      });
    }
    // 阅读页选字报错（可选）：选区首格的格位与字格永久编号 u（guji-char v0.6）。只记下来给整理组定位，不参与分类
    const cellAt = body.cell == null || body.cell === '' ? undefined : body.cell;
    if (cellAt !== undefined && (typeof cellAt !== 'string' || !RE_CELL_AT.test(cellAt))) {
      return new Response(JSON.stringify({ success: false, error: 'cell 不是合法格位' }), { status: 400, headers });
    }
    const uv = optU(body.u);
    if (uv.error) return new Response(JSON.stringify({ success: false, error: uv.error }), { status: 400, headers });
    const at = cellAt || uv.value ? { ...(cellAt ? { cell: cellAt } : {}), ...(uv.value ? { u: uv.value } : {}) } : undefined;
    if (!content || typeof content !== 'string' || content.trim().length === 0) {
      return new Response(JSON.stringify({ success: false, error: '反馈内容不能为空' }), {
        status: 400, headers,
      });
    }
    if (content.length > 2000) {
      return new Response(JSON.stringify({ success: false, error: '反馈内容不能超过2000字' }), {
        status: 400, headers,
      });
    }

    const parsedImages = parseImages(body.images);
    if (parsedImages.error) {
      return new Response(JSON.stringify({ success: false, error: parsedImages.error }), {
        status: 400, headers,
      });
    }

    // M3：按 IP 限速（只管公开提交；action:'update' 在上面已经分流，要凭证，不限）。带图的每张多算 1 条
    const limited = await checkRateLimit(getKV(context), context.request, 1 + parsedImages.items.length);
    if (!limited.ok) {
      return new Response(JSON.stringify({ success: false, error: '提交太频繁，请稍后再试' }), {
        status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) },
      });
    }

    const kv = getKV(context);
    const who = await memberFromRequest(context.request, context);
    const result = await kvPost(kv, type, content, pageUrl, resourceId, contact, test, subtype, parsedImages.items, at, who ? who.id : '', who ? who.nickname || '' : '');

    return new Response(JSON.stringify({ success: true, ...result }), {
      status: 200, headers,
    });
  } catch (e) {
    console.error('Feedback POST error:', e);
    return new Response(JSON.stringify({ success: false, error: e.message || '服务器错误' }), {
      status: 500, headers,
    });
  }
}

// --- 公开列表的缓存与超时（overview#304，说明见文件头）---

const LIST_FRESH_MS = 30 * 1000;
const LIST_STALE_MS = 10 * 60 * 1000;
const LIST_CACHE_MAX = 100;
const KV_READ_BUDGET_MS = 8000;
const EDGE_CACHE_URL = 'https://feedback-cache.invalid/v1?k=';

// 状态挂在 globalThis 上（isolate 内共享）：本文件按 EdgeOne 约定只导出 onRequest* 处理函数，
// 不为测试多导出别的；单测通过删这个全局来复位。
function listCacheState() {
  if (!globalThis.__kygFeedbackListCache) {
    globalThis.__kygFeedbackListCache = { entries: new Map(), inflight: new Map() };
  }
  return globalThis.__kygFeedbackListCache;
}

function invalidateListCache() {
  const st = listCacheState();
  st.entries.clear();
  // 在途的读不再往缓存里写（它读的是写入之前的数据）
  st.inflight.clear();
}

function listCacheKey(limit, cursor, resourceId) {
  return JSON.stringify([limit, cursor, resourceId]);
}

function listCacheSet(st, key, body, now) {
  st.entries.set(key, { t: now, body });
  while (st.entries.size > LIST_CACHE_MAX) st.entries.delete(st.entries.keys().next().value);
}

function edgeListCache() {
  try {
    return (typeof caches !== 'undefined' && caches && caches.default) ? caches.default : null;
  } catch {
    return null;
  }
}

async function edgeListGet(key) {
  const cache = edgeListCache();
  if (!cache) return null;
  try {
    const res = await cache.match(new Request(EDGE_CACHE_URL + encodeURIComponent(key)));
    if (!res) return null;
    const v = JSON.parse(await res.text());
    return v && typeof v.t === 'number' && typeof v.body === 'string' ? v : null;
  } catch {
    return null;
  }
}

async function edgeListPut(key, entry) {
  const cache = edgeListCache();
  if (!cache) return;
  try {
    await cache.put(new Request(EDGE_CACHE_URL + encodeURIComponent(key)), new Response(JSON.stringify(entry), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${Math.floor(LIST_STALE_MS / 1000)}` },
    }));
  } catch {
    // 缓存失败不影响结果
  }
}

/** 给一个 Promise 加总预算；超时抛 BudgetError（底层 KV 调用取消不了，任它自己结束） */
class BudgetError extends Error {}
function withBudget(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new BudgetError(`KV 读取超过 ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function listResponse(bodyText, headers, cacheState, status = 200) {
  return new Response(bodyText, { status, headers: { ...headers, 'X-Feedback-Cache': cacheState } });
}

function unavailableResponse(headers, e) {
  const code = e instanceof BudgetError ? 'upstream_timeout' : 'upstream_error';
  console.error('Feedback GET upstream failure:', code, e && e.message);
  return new Response(JSON.stringify({ success: false, error: '反馈列表暂时读不到，请稍后再试', code }), {
    status: 503, headers: { ...headers, 'Cache-Control': 'no-store', 'Retry-After': '10' },
  });
}

/**
 * 公开读（KV 模式）：带缓存与预算。返回 Response。
 * 新鲜期内直接给；过期但在 10 分钟内先给旧的、后台刷新；否则同步读，读不到回 503。
 */
async function publicKvList(context, kv, headers, limit, cursor, resourceId, bypass) {
  const st = listCacheState();
  const key = listCacheKey(limit, cursor, resourceId);
  const now = Date.now();

  const load = () => {
    let p = st.inflight.get(key);
    if (!p) {
      const stats = { failed: 0 };
      p = withBudget(kvGet(kv, limit, cursor, resourceId, false, stats), KV_READ_BUDGET_MS).then(async (result) => {
        const body = JSON.stringify({ success: true, ...result });
        // 写入前确认这条在途读没被清过（清过说明其间有写入，它读到的可能已经旧了）；
        // 有单条读失败时结果可能残缺，照给但不进缓存
        if (st.inflight.get(key) === p && stats.failed === 0) {
          listCacheSet(st, key, body, Date.now());
          await edgeListPut(key, { t: Date.now(), body });
        }
        return body;
      }).finally(() => {
        if (st.inflight.get(key) === p) st.inflight.delete(key);
      });
      st.inflight.set(key, p);
    }
    return p;
  };

  if (!bypass) {
    let entry = st.entries.get(key);
    if (!entry) {
      const edge = await edgeListGet(key);
      // 边缘缓存的条目写入后无法主动失效（别的 isolate 写入时清不到它），所以只在新鲜期内采用，
      // 过了新鲜期就同步重读，不当「过期旧数据」用
      if (edge && Date.now() - edge.t < LIST_FRESH_MS) {
        entry = edge;
        listCacheSet(st, key, edge.body, edge.t);
      }
    }
    if (entry) {
      const age = now - entry.t;
      if (age < LIST_FRESH_MS) return listResponse(entry.body, headers, 'HIT');
      if (age < LIST_STALE_MS) {
        // 先给旧的，后台刷新；刷新失败不影响这次响应（旧的还能再撑到 10 分钟）
        const refresh = load().catch((e) => console.error('Feedback list refresh failed:', e && e.message));
        if (context && typeof context.waitUntil === 'function') context.waitUntil(refresh);
        return listResponse(entry.body, headers, 'STALE');
      }
    }
  }

  try {
    const body = await load();
    return listResponse(body, headers, bypass ? 'BYPASS' : 'MISS');
  } catch (e) {
    // 读不到：有能撑的旧数据（例如 fresh=1 或过期后第一次读）就给旧的
    const old = st.entries.get(key);
    if (old && Date.now() - old.t < LIST_STALE_MS) return listResponse(old.body, headers, 'STALE');
    return unavailableResponse(headers, e);
  }
}

async function imageResponse(context, ref, headers) {
  let ok = checkAdminAuth(bearerToken(context.request), context).ok;
  if (!ok) ok = !!(await checkMemberCookie(context.request, context, ['reviewer', 'editor', 'admin']));
  const m = /^(fb_[0-9]+_[a-z0-9]{1,8})\.([0-2])$/.exec(ref);
  const kv = getKV(context);
  if (!ok) {
    // 非管理：只给公开可见的反馈的截图（隐藏／测试／想参与一律不给）
    const owner = m && kv ? await kv.get(m[1], 'json') : null;
    if (!isPubliclyVisible(owner)) {
      return new Response(JSON.stringify({ success: false, error: '截图不存在' }), { status: 404, headers });
    }
  }
  const rec = m && kv ? await kv.get(`${IMAGE_PREFIX}${m[1]}:${m[2]}`, 'json') : null;
  if (!rec || typeof rec.data !== 'string' || !['image/jpeg', 'image/png', 'image/webp'].includes(rec.type)) {
    return new Response(JSON.stringify({ success: false, error: '截图不存在' }), { status: 404, headers });
  }
  const bytes = b64urlDecode(rec.data.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  return new Response(bytes, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': headers['Access-Control-Allow-Origin'],
      'Content-Type': rec.type,
      'Cache-Control': ok ? 'private, no-store' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function onRequestGet(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);

  try {
    const url = new URL(context.request.url);
    // MON：监控用的计数汇总（?summary=1&window=1h）。只返回条数，不返回任何反馈内容；
    // 仍要管理 token（与管理读同一把），缺配置一样 fail-closed 回 503
    if (url.searchParams.get('summary') === '1') {
      return summaryResponse(context, url, headers);
    }

    // 取截图：?image=<反馈id>.<序号>。只给管理凭证；no-store，不进任何缓存
    const imageRef = url.searchParams.get('image');
    if (imageRef !== null) return await imageResponse(context, imageRef, headers);

    const limit = Math.min(parseInt(url.searchParams.get('limit') || '20', 10), 100);
    const cursor = url.searchParams.get('cursor') || '';
    const resourceId = url.searchParams.get('resourceId') || '';
    // 管理读：带 token（Authorization: Bearer）或成员 cookie 时返回全量原样；否则按公开规则过滤。
    // 没凭证不是错误，照常返回公开结果（不回 401，站内反馈 tab 靠它）
    let full = checkAdminAuth(bearerToken(context.request), context).ok;
    if (!full) full = !!(await checkMemberCookie(context.request, context, ['reviewer', 'editor', 'admin']));

    const kv = getKV(context);
    if (!full) {
      return await publicKvList(context, kv, headers, limit, cursor, resourceId, url.searchParams.get('fresh') === '1');
    }
    // 管理读：全量字段，不进缓存；也加读取预算，超时回 503 而不是等平台掐断变 500
    let result;
    try {
      result = await withBudget(kvGet(kv, limit, cursor, resourceId, true), KV_READ_BUDGET_MS);
    } catch (e) {
      return unavailableResponse(headers, e);
    }

    return new Response(JSON.stringify({ success: true, ...result }), {
      status: 200, headers,
    });
  } catch (e) {
    console.error('Feedback GET error:', e);
    return new Response(JSON.stringify({ success: false, error: e.message || '查询失败' }), {
      status: 500, headers,
    });
  }
}

/**
 * 监控汇总：最近 window 小时（1～24，默认 1）与最近 24 小时的新反馈条数。
 * key 是 `fb_<13 位毫秒>_…`，从 key 名就能读出时间——只列 key、不取值，
 * 既便宜，也保证这个接口碰不到任何反馈正文与联系方式。
 * token 只取 Authorization: Bearer（M1：不认 ?token=，免得进访问日志的 URL）。
 */
async function summaryResponse(context, url, headers) {
  const auth = checkAdminAuth(bearerToken(context.request), context);
  if (!auth.ok) {
    return new Response(JSON.stringify({ success: false, error: auth.error }), { status: auth.status, headers });
  }
  const kv = getKV(context);
  if (!kv) {
    return new Response(JSON.stringify({ success: false, error: '服务配置错误：KV 未绑定' }), { status: 500, headers });
  }
  const windowHours = parseWindowHours(url.searchParams.get('window'));
  const now = Date.now();
  const names = await listAllKeys(kv);
  let count = 0;
  let count24h = 0;
  for (const n of names) {
    const m = /^fb_(\d{13})_/.exec(n);
    if (!m) continue;
    const age = now - Number(m[1]);
    if (age < 0) continue;
    if (age <= windowHours * 3600000) count += 1;
    if (age <= 24 * 3600000) count24h += 1;
  }
  return new Response(JSON.stringify({
    success: true, windowHours, count, count24h, total: names.length, now: new Date(now).toISOString(),
  }), { status: 200, headers: { ...headers, 'Cache-Control': 'no-store' } });
}

/** "1h" / "6" → 1..24 的整数小时，非法值回落 1 */
function parseWindowHours(v) {
  const n = parseInt(String(v || '1').replace(/h$/i, ''), 10);
  return Number.isFinite(n) && n >= 1 && n <= 24 ? n : 1;
}

/**
 * EdgeOne 实测不路由 PATCH（所以上面的 POST action:'update' 才是活着的那条路）。
 * 但「现在到不了」不等于「以后也到不了」——平台哪天支持了，这里就是第二个入口。
 * 故同样上闸，且与 action:'update' 用同一个 checkAdminAuth。
 */
export async function onRequestPatch(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);

  try {
    const url = new URL(context.request.url);

    const body0 = await context.request.clone().json().catch(() => ({}));
    const auth = checkAdminAuth(
      body0.token ?? (context.request.headers.get('authorization') || '').replace(/^Bearer /, ''),
      context,
    );
    if (!auth.ok) {
      return new Response(JSON.stringify({ success: false, error: auth.error }), {
        status: auth.status, headers,
      });
    }

    // 路径：/api/feedback/:id
    const id = url.pathname.split('/').pop();
    if (!id || !id.startsWith('fb_')) {
      return new Response(JSON.stringify({ success: false, error: '无效的反馈 ID' }), {
        status: 400, headers,
      });
    }

    const { status, reply, category, assignee, routedIssue, subtype, resolvedRef } = await context.request.json();
    if (status && !ALLOWED_STATUSES.includes(status)) {
      return new Response(JSON.stringify({ success: false, error: '无效的状态值' }), {
        status: 400, headers,
      });
    }
    const triageErr = validateTriage({ category, assignee, routedIssue, subtype, resolvedRef });
    if (triageErr) {
      return new Response(JSON.stringify({ success: false, error: triageErr }), {
        status: 400, headers,
      });
    }

    const kv = getKV(context);
    if (!kv) {
      return new Response(JSON.stringify({ success: false, error: 'KV 未绑定' }), {
        status: 500, headers,
      });
    }

    const updated = await kvPatch(kv, id, { status, reply, category, assignee, routedIssue, subtype, resolvedRef, updatedBy: 'token' });
    if (!updated) {
      return new Response(JSON.stringify({ success: false, error: '反馈不存在' }), {
        status: 404, headers,
      });
    }

    return new Response(JSON.stringify({ success: true, item: updated }), {
      status: 200, headers,
    });
  } catch (e) {
    console.error('Feedback PATCH error:', e);
    return new Response(JSON.stringify({ success: false, error: e.message || '更新失败' }), {
      status: 500, headers,
    });
  }
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];

  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}

// 导出给离线核对脚本用（例如拿线上公开数据跑一遍看会改动哪些条目），不供边缘运行时使用
export { desensitizeText };

// 供 /api/cellreview（GUJI-551）沿用同一套 CORS、管理鉴权、KV 绑定、取 IP，不在那边再抄一份
export { ALLOWED_ORIGINS, getCorsHeaders, checkAdminAuth, checkMemberCookie, bearerToken, getKV, getClientIp, sha256Hex, constantTimeEqual, invalidateListCache, IMAGE_PREFIX, MAX_IMAGES };
export { normalizeMemberCode, formatMemberCode, ensureMemberId, memberFromRequest, submitterVoter };
