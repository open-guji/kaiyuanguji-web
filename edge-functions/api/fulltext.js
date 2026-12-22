// 全文搜索代理（EdgeOne Pages Function）：浏览器 → /api/fulltext → 上海搜索机上的 Manticore 全文搜索服务
//（open-guji/guji-text-search 的 engines/manticore，接口规范 api/spec.md 0.3.x，2026-12-06 起；原 Tantivy 版 F1 契约停用）。
//
// 为什么要这层：
//   - 源站地址与令牌只在服务端：浏览器看不到搜索机 IP／端口，也拿不到令牌；
//   - 参数白名单与范围校验在边缘先做一遍，不合法的不打上游；
//   - 全局开关（见下「开关」）：服务出问题时一下子把前后端一起关掉、入口隐藏，不必重新构建发布；
//   - 按 IP 限流、结果缓存（isolate 内存＋边缘 Cache API），护住只有 2 核的搜索机；
//   - 给结果补书名（引擎只给书 id）：读数据站 current/read/titles.json（构建期 build-read-index 产出），isolate 内缓存。
//
// 接口（只读，GET）：
//   GET /api/fulltext?op=status
//   GET /api/fulltext?op=health   （后台状态页用；头 X-Monitor-Token 转成上游令牌读 /v1/health，不缓存）
//       → 200 { enabled: bool, reason?: string }，Cache-Control: public, max-age=30。前端先查它，enabled 为真才显示入口。
//   GET /api/fulltext?q=學而時習之&mode=plain&group=book&limit=10&per_book=3&books=<id,id>&cursor=<上页 next_cursor>
//       → 上游 /v1/search 的响应（规范 4.2），每个 group 补 title、byline（查不到书名就不补），平铺时每条 hit 补 title。
//       参数白名单（其余一律丢弃）：
//         q         必填、去掉首尾空白后不能为空；只截到 65 个码点（上游 64 字以上截断并回 truncated:true）
//         mode      plain|exact|near（旧值 fuzzy 当 plain）
//         group     book|none        limit 1..50        per_book 1..20
//         books     书 id 逗号分隔，最多 20 个（「本书内搜索」用）      cursor  上游给的不透明游标，原样传
//         sort default|order   period 12 个时代键逗号分隔   year_from／year_to 整数 −3000…2100（引擎 0.5.0 起，规范 §4.1／§4.6）
//         author／title 书目筛选（≤64 字，引擎 0.8.0 起，§4.8）   target passages|headings（引擎 0.9.0 起，§4.9）
//       不合法 → 400 { error: 'bad_query', message }。
//   GET /api/fulltext?op=fetch&id=<段落 id>&context=0..3
//       → 上游 /v1/fetch（规范 4.3），看上下文用。
//   上游的错误 { error: { code, message } } 摊平成 { error: code, message }（与本函数自己的错误同形）。
//
// 开关（全局，不用重新构建）：
//   1) 环境变量 FULLTEXT_ENABLED === '0' → 硬关，压过开关文件（EdgeOne 的环境变量构建时烘进去，改了要重新部署，只作兜底）。
//   2) 环境变量 FULLTEXT_ORIGIN 没配 → 当关（没有上游可打）。
//   3) 开关文件：COS 上的公开 JSON（默认 DEFAULT_SWITCH_URL，环境变量 FULLTEXT_SWITCH_URL 可覆盖），
//      内容 { "enabled": true|false, "reason": "...", "updatedAt": "<ISO>", "by": "<谁>" }；
//      由 .github/workflows/fulltext-switch.yml（fulltext/build/switch_cos.mjs）写，改完最多 SWITCH_TTL_SECONDS 秒＋浏览器 30 秒生效。
//      isolate 内存缓存 SWITCH_TTL_SECONDS 秒；读失败（网络错、非 200、不是合法 JSON、enabled 不是布尔）沿用上次读到的值，
//      失败后 SWITCH_RETRY_SECONDS 秒再试；本 isolate 从没读到过 → 当开（12-07 起；原为当关，冷启动碰上 COS 抖动时读者会偶尔看到「已关闭」）。
//   关时：status 回 enabled:false（带 reason）；搜索回 503 { error: 'disabled' }、no-store，不打上游、不查缓存。
//
// 上游：GET ${FULLTEXT_ORIGIN}/api/fulltext?<校验后的白名单参数>，请求头 X-FT-Token: ${FULLTEXT_TOKEN}，超时 UPSTREAM_TIMEOUT_MS。
//   2xx JSON → 200 给浏览器并进缓存；上游 4xx／5xx 且带 JSON → 原样透传状态码与 JSON（400 bad_query、503 busy／warming／index_unavailable、504 timeout…），
//   no-store，Retry-After 一并透传。例外：上游 401／403／404 是令牌或地址配错（搜索机对令牌不符一律回 404），
//   对浏览器统一成 503 { error: 'upstream' }，只在函数日志里记一笔。
//   网络错 → 503 { error: 'upstream' }；超时 → 504 { error: 'timeout' }；上游 2xx 但不是 JSON → 503 { error: 'upstream' }。
//   任何响应都不带源站地址与令牌（报错只给代码）。
//
// 限流：按客户端 IP（只认 request.eo.clientIp，与 feedback.js 同理，不信 X-Forwarded-For），isolate 内存固定窗口，
//   每分钟 RATE_PER_MINUTE 次、每小时 RATE_PER_HOUR 次（只算搜索请求，status 不算）；超了 429 { error: 'rate_limited' } ＋ Retry-After。
//   取不到 IP 时不限（不让所有人挤一个名额）。isolate 多个、各算各的，只是粗闸。
//
// 缓存：索引最多每晚换一次，成功结果在 isolate 内存（LRU）与边缘 Cache API 各存 CACHE_SECONDS 秒；同一 isolate 同一查询并发只打一次上游。
//   浏览器 max-age=BROWSER_MAX_AGE_SECONDS。响应头 X-Fulltext-Cache：HIT／MISS。
// 观测：Server-Timing：parse、switch、cache、upstream、total。
//
// 配置（EdgeOne 项目环境变量，经 context.env 读）：
//   FULLTEXT_ORIGIN       上游 base，如 http://124.223.58.113:8765（不配＝关）
//   FULLTEXT_TOKEN        发给上游的 X-FT-Token（搜索机上配的同一把；不配就不带这个头）
//   FULLTEXT_ENABLED      '0' ＝ 硬关；其余值不起作用
//   FULLTEXT_SWITCH_URL   开关文件地址（不配用 DEFAULT_SWITCH_URL）

import { bindShieldEnv, shieldClientIp } from './shield.js';
import { DATA_ORIGIN } from './hosts.js';

// 请求数据域名时带 UA：EdgeOne 规则「无 UA 请求引到 GitHub 提示页」会拦空 UA（ops/edgeone_rule_noua.py）。
const EDGE_UA = 'openguji-edge/1.0';

import { observe } from './metrics.js';

const DEFAULT_SWITCH_URL = 'https://book-index-data-1394555822.cos.ap-shanghai.myqcloud.com/fulltext/switch.json';

const MAX_Q_CODEPOINTS = 64; // 与规范 MAX_Q 一致
const MAX_LIMIT = 50;
const MAX_PER_BOOK = 20;
const BOOK_RE = /^[0-9a-z]{8,16}$/;
const MAX_BOOKS = 20;
const CURSOR_RE = /^[A-Za-z0-9_\-=.~]{1,512}$/;
const MODES = ['plain', 'exact', 'near'];
const MAX_ID_CHARS = 300;
const TITLES_PATH = '/current/read/titles.json';
const TITLES_TTL_SECONDS = 1800;
const TITLES_RETRY_SECONDS = 60;

const UPSTREAM_TIMEOUT_MS = 10000; // 上游复核预算 7 秒（上海机 --budget 7；近似冷查询 4–6 秒），再加读盘与排队；浏览器等 13 秒
const SWITCH_TIMEOUT_MS = 2000;
const SWITCH_TTL_SECONDS = 30;
const SWITCH_RETRY_SECONDS = 10;
const STATUS_MAX_AGE_SECONDS = 30;
const REASON_MAX_CHARS = 200;

const RATE_PER_MINUTE = 30;
const RATE_PER_HOUR = 600;
const RATE_TABLE_MAX = 5000;

const CACHE_SECONDS = 600;
const BROWSER_MAX_AGE_SECONDS = 60;
const MEMORY_CACHE_MAX = 300;

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };
const NO_STORE = { 'Cache-Control': 'no-store' };

// 与 search.js / feedback.js 同样：先 context.env，再全局标识符
function readEnv(context, name) {
  if (context && context.env && context.env[name]) return String(context.env[name]);
  const g = globalThis[name];
  return g ? String(g) : '';
}

function getConfig(context) {
  const origin = readEnv(context, 'FULLTEXT_ORIGIN').trim().replace(/\/+$/, '');
  return {
    origin: /^https?:\/\/[^/\s]+$/i.test(origin) ? origin : '',
    token: readEnv(context, 'FULLTEXT_TOKEN').trim(),
    hardOff: readEnv(context, 'FULLTEXT_ENABLED').trim() === '0',
    switchUrl: readEnv(context, 'FULLTEXT_SWITCH_URL').trim() || DEFAULT_SWITCH_URL,
    titlesUrl: readEnv(context, 'FULLTEXT_TITLES_URL').trim() || `${DATA_ORIGIN}${TITLES_PATH}`,
  };
}

function json(status, obj, extraHeaders = {}) {
  return new Response(typeof obj === 'string' ? obj : JSON.stringify(obj), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function clock() {
  return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
    ? performance.now() : Date.now();
}

function serverTiming() {
  const start = clock();
  const items = [];
  return {
    add(name, t0) { items.push({ name, dur: clock() - t0 }); },
    header() {
      return [...items, { name: 'total', dur: clock() - start }]
        .map((m) => `${m.name};dur=${Math.round(m.dur * 10) / 10}`).join(', ');
    },
  };
}

// ─── 开关 ───

/** isolate 内的开关状态：value 为 null 表示从没读到过 */
const switchState = { value: null, nextCheck: 0, url: '', inflight: null };

function parseSwitch(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.enabled !== 'boolean') return null;
  const reason = typeof raw.reason === 'string' ? raw.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, REASON_MAX_CHARS) : '';
  return { enabled: raw.enabled, reason };
}

async function fetchSwitch(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SWITCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', 'User-Agent': EDGE_UA } });
    if (!res.ok) return null;
    return parseSwitch(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 开关文件当前值（带 isolate 缓存）；返回 null ＝ 从没读到过 */
async function readSwitch(url) {
  const now = Date.now();
  if (switchState.url !== url) {
    // 地址换了（测试里会换）：旧值作废
    switchState.url = url;
    switchState.value = null;
    switchState.nextCheck = 0;
    switchState.inflight = null;
  }
  if (now < switchState.nextCheck) return switchState.value;
  if (!switchState.inflight) {
    switchState.inflight = fetchSwitch(url).then((v) => {
      if (switchState.url === url) {
        if (v) switchState.value = v; // 读失败沿用上次的值
        switchState.nextCheck = Date.now() + (v ? SWITCH_TTL_SECONDS : SWITCH_RETRY_SECONDS) * 1000;
        switchState.inflight = null;
      }
      return v;
    });
  }
  await switchState.inflight;
  return switchState.value;
}

/** 综合判定：{ enabled, reason } */
async function currentSwitch(config) {
  if (config.hardOff) return { enabled: false, reason: 'disabled_by_env' };
  if (!config.origin) return { enabled: false, reason: 'not_configured' };
  const s = await readSwitch(config.switchUrl);
  // 从没读到过开关文件（冷 isolate 碰上 COS 抖动）：当开。当关会让读者偶尔看到「正文搜索已关闭」（12-07 每日抽检抓到一次），
  // 而上游有令牌与限流，真出事时搜索机自己会回 503；要关就写开关文件，读到了才算数。
  if (!s) { console.warn('全文搜索开关文件读不到，按开处理'); return { enabled: true }; }
  return s.enabled ? { enabled: true } : { enabled: false, reason: s.reason || 'disabled' };
}

// ─── 参数 ───

class BadQuery extends Error {}

/** 成书时代轴（12 值，规范 §4.6；与引擎 bookmeta.PERIODS 一致） */
const PERIODS = ['pre-qin', 'qin-han', 'three-kingdoms', 'jin', 'nanbeichao', 'sui-tang', 'five-dynasties', 'song', 'liao-jin-yuan', 'ming', 'qing', 'modern'];
const YEAR_MIN = -3000;
const YEAR_MAX = 2100;

function intParam(sp, name, def, lo, hi) {
  const raw = sp.get(name);
  if (raw === null || raw === '') return def;
  if (!/^-?\d+$/.test(raw)) throw new BadQuery(`${name} 必须是整数`);
  const v = Number(raw);
  if (!(v >= lo && v <= hi)) throw new BadQuery(`${name} 超出范围 [${lo}, ${hi}]`);
  return v;
}

/** 校验并规整成上游 /v1/search 参数（固定顺序，兼作缓存键） */
function parseSearchParams(sp) {
  const rawQ = sp.get('q') || '';
  if (!rawQ.trim()) throw new BadQuery('q 不能为空');
  const q = Array.from(rawQ).slice(0, MAX_Q_CODEPOINTS + 1).join('');
  let mode = sp.get('mode') || 'plain';
  if (mode === 'fuzzy') mode = 'plain';
  if (!MODES.includes(mode)) throw new BadQuery('mode 取值只能是 plain、exact 或 near');
  const group = sp.get('group') || 'book';
  if (group !== 'book' && group !== 'none') throw new BadQuery('group 取值只能是 book 或 none');
  const booksRaw = sp.get('books') || '';
  const books = booksRaw ? [...new Set(booksRaw.split(',').map((x) => x.trim()).filter(Boolean))].sort() : [];
  if (books.length > MAX_BOOKS) throw new BadQuery(`books 最多 ${MAX_BOOKS} 个`);
  if (books.some((b) => !BOOK_RE.test(b))) throw new BadQuery('books 里有格式非法的书 id');
  const cursor = sp.get('cursor') || '';
  if (cursor && !CURSOR_RE.test(cursor)) throw new BadQuery('cursor 格式非法');
  const p = new URLSearchParams();
  p.set('q', q);
  p.set('mode', mode);
  p.set('group', group);
  p.set('limit', String(intParam(sp, 'limit', 10, 1, MAX_LIMIT)));
  p.set('per_book', String(intParam(sp, 'per_book', 3, 1, MAX_PER_BOOK)));
  if (books.length) p.set('books', books.join(','));
  if (cursor) p.set('cursor', cursor);
  // 引擎 0.5.0 起的筛选与排序（规范 §4.1／§4.6）：sort 只认 default／order；period 取 12 个时代键（逗号分隔，去重按轴序）；
  // year_from／year_to 整数 −3000…2100（公元前用负数），from > to 报 bad_query。不带就不传，缓存键与旧版一致
  const sort = sp.get('sort') || '';
  if (sort && sort !== 'default' && sort !== 'order') throw new BadQuery('sort 取值只能是 default 或 order');
  if (sort === 'order') p.set('sort', 'order');
  const periodRaw = sp.get('period') || '';
  if (periodRaw) {
    const ks = [...new Set(periodRaw.split(',').map((x) => x.trim()).filter(Boolean))];
    if (ks.some((k) => !PERIODS.includes(k))) throw new BadQuery('period 里有未知时代键');
    if (ks.length) p.set('period', PERIODS.filter((k) => ks.includes(k)).join(','));
  }
  const yf = sp.get('year_from');
  const yt = sp.get('year_to');
  const from = yf ? intParam(sp, 'year_from', 0, YEAR_MIN, YEAR_MAX) : null;
  const to = yt ? intParam(sp, 'year_to', 0, YEAR_MIN, YEAR_MAX) : null;
  if (from !== null && to !== null && from > to) throw new BadQuery('year_from 不能大于 year_to');
  if (from !== null) p.set('year_from', String(from));
  if (to !== null) p.set('year_to', String(to));
  // 引擎 0.8.0／0.9.0 起：author／title 按书筛（题名、作者含这串字，≤64 字，规范 §4.8）；target=headings 只搜标题段（§4.9）。
  // 空值不传；响应里的 catalog／books／hit.path／section 原样透传
  for (const k of ['author', 'title']) {
    const v = (sp.get(k) || '').trim();
    if (!v) continue;
    if (Array.from(v).length > 64) throw new BadQuery(`${k} 最多 64 字`);
    p.set(k, v);
  }
  const target = sp.get('target') || '';
  if (target && target !== 'passages' && target !== 'headings') throw new BadQuery('target 取值只能是 passages 或 headings');
  if (target === 'headings') p.set('target', 'headings');
  return p.toString();
}

/** 校验 /v1/fetch 参数 */
function parseFetchParams(sp) {
  const id = sp.get('id') || '';
  // eslint-disable-next-line no-control-regex
  if (!id.startsWith('guji:') || id.length > MAX_ID_CHARS || /[\u0000-\u001f\u007f\s]/.test(id)) throw new BadQuery('id 格式非法');
  const p = new URLSearchParams();
  p.set('id', id);
  p.set('context', String(intParam(sp, 'context', 0, 0, 3)));
  return p.toString();
}

// ─── 书名（引擎只给书 id；titles.json 由 build-read-index 产出：{ <id>: [书名, 责任者行?] }） ───

const titlesState = { url: '', map: null, nextCheck: 0, inflight: null };

async function loadTitles(url) {
  const now = Date.now();
  if (titlesState.url !== url) Object.assign(titlesState, { url, map: null, nextCheck: 0, inflight: null });
  if (now < titlesState.nextCheck) return titlesState.map;
  if (!titlesState.inflight) {
    titlesState.inflight = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), SWITCH_TIMEOUT_MS * 2);
      try {
        const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': EDGE_UA } });
        const j = res.ok ? await res.json() : null;
        return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })().then((m) => {
      if (titlesState.url === url) {
        if (m) titlesState.map = m; // 读失败沿用旧的
        titlesState.nextCheck = Date.now() + (m ? TITLES_TTL_SECONDS : TITLES_RETRY_SECONDS) * 1000;
        titlesState.inflight = null;
      }
      return m;
    });
  }
  await titlesState.inflight;
  return titlesState.map;
}

function titleOf(map, id) {
  const v = map && Object.prototype.hasOwnProperty.call(map, id) ? map[id] : null;
  if (!Array.isArray(v) || typeof v[0] !== 'string') return null;
  // 第三项：这部书已并入别的条目（merged_into），站内阅读页在那个 id 下
  const to = typeof v[2] === 'string' && /^[0-9a-z]{6,32}$/.test(v[2]) && v[2] !== id ? v[2] : undefined;
  return { title: v[0], byline: typeof v[1] === 'string' && v[1] ? v[1] : undefined, to };
}

/** 阅读页链接里的书 id 换成并入后的 id（保留章号与 ?ft= 定位参数；站内 308 跳转会丢查询串，所以在这里直接换） */
function retarget(url, from, to) {
  if (typeof url !== 'string' || !to || !/^[0-9a-z]+$/.test(from)) return url;
  return url.replace(new RegExp(`/read/${from}(?=[/?#]|$)`), `/read/${to}`);
}

/**
 * 给 search 响应补书名；不认识的形状原样返回。
 * titles.json 只收站内能打开的书（有 manifest 的）。引擎索引的是 book-text 全部书，其中少数（12-06 约 405 部）站内阅读页 404，
 * 这些书的组／段在这里去掉，免得点进去打不开；total 不扣，保持引擎原值（12-13 Sheldon 定：否则 total 会随 limit 变，Search 对不上账；
 * 代价是总数可能含站内打不开的书，本页返回的组数也可能少于 limit）。
 * 书名表没读到或是空的时一概不去（宁可多出打不开的链接，也不把结果全吞了）。
 */
function withTitles(body, map) {
  if (!map || !body || typeof body !== 'object') return body;
  const strict = Object.keys(map).length > 0;
  if (Array.isArray(body.groups)) {
    const kept = [];
    for (const g of body.groups) {
      const t = g && titleOf(map, g.book_id);
      if (t) {
        g.title = t.title;
        if (t.byline) g.byline = t.byline;
        if (t.to && Array.isArray(g.hits)) for (const h of g.hits) if (h) h.url = retarget(h.url, g.book_id, t.to);
        kept.push(g);
        continue;
      }
      if (!strict) kept.push(g);
    }
    body.groups = kept;
  }
  if (Array.isArray(body.hits)) {
    const kept = [];
    for (const h of body.hits) {
      const t = h && titleOf(map, h.book_id);
      if (t) { h.title = t.title; if (t.to) h.url = retarget(h.url, h.book_id, t.to); kept.push(h); continue; }
      if (!strict) kept.push(h);
    }
    body.hits = kept;
  }
  return body;
}

// ─── 限流 ───

const rateTable = new Map(); // ip → { m, mc, h, hc }

/** 记一次；超限返回需要等待的秒数，否则 0 */
function rateCheck(ip, now = Date.now()) {
  const minute = Math.floor(now / 60000);
  const hour = Math.floor(now / 3600000);
  let r = rateTable.get(ip);
  if (!r) {
    if (rateTable.size >= RATE_TABLE_MAX) {
      for (const [k, v] of rateTable) if (v.h !== hour) rateTable.delete(k);
      while (rateTable.size >= RATE_TABLE_MAX) rateTable.delete(rateTable.keys().next().value);
    }
    r = { m: minute, mc: 0, h: hour, hc: 0 };
    rateTable.set(ip, r);
  }
  if (r.m !== minute) { r.m = minute; r.mc = 0; }
  if (r.h !== hour) { r.h = hour; r.hc = 0; }
  if (r.hc >= RATE_PER_HOUR) return Math.max(1, Math.ceil(((hour + 1) * 3600000 - now) / 1000));
  if (r.mc >= RATE_PER_MINUTE) return Math.max(1, Math.ceil(((minute + 1) * 60000 - now) / 1000));
  r.mc++;
  r.hc++;
  return 0;
}

function getClientIp(request) {
  const viaShield = shieldClientIp(request); // 经缓存层回源：见 shield.js
  if (viaShield) return viaShield;
  const ip = request && request.eo && request.eo.clientIp;
  return typeof ip === 'string' && ip.trim() ? ip.trim() : null;
}

// ─── 缓存（isolate 内存 LRU ＋ 边缘 Cache API；条目 { t, body }） ───

const memoryCache = new Map();
const inflight = new Map();

function memoryGet(key, now) {
  const hit = memoryCache.get(key);
  if (!hit) return null;
  memoryCache.delete(key);
  if (now - hit.t >= CACHE_SECONDS * 1000) return null;
  memoryCache.set(key, hit); // LRU：挪到末尾
  return hit;
}

function memorySet(key, entry) {
  memoryCache.set(key, entry);
  while (memoryCache.size > MEMORY_CACHE_MAX) memoryCache.delete(memoryCache.keys().next().value);
}

function edgeCache() {
  try {
    return (typeof caches !== 'undefined' && caches && caches.default) ? caches.default : null;
  } catch {
    return null;
  }
}

function edgeCacheRequest(key) {
  return new Request(`https://fulltext-cache.invalid/v2?${encodeURIComponent(key)}`);
}

async function edgeGet(key, now) {
  const cache = edgeCache();
  if (!cache) return null;
  try {
    const res = await cache.match(edgeCacheRequest(key));
    if (!res) return null;
    const entry = JSON.parse(await res.text());
    if (!entry || typeof entry.t !== 'number' || typeof entry.body !== 'string') return null;
    return now - entry.t < CACHE_SECONDS * 1000 ? entry : null;
  } catch {
    return null;
  }
}

async function edgePut(key, entry) {
  const cache = edgeCache();
  if (!cache) return;
  try {
    await cache.put(edgeCacheRequest(key), new Response(JSON.stringify(entry), {
      headers: { ...JSON_HEADERS, 'Cache-Control': `public, max-age=${CACHE_SECONDS}` },
    }));
  } catch {
    // 缓存失败不影响结果
  }
}

async function deferOrAwait(context, promise) {
  if (context && typeof context.waitUntil === 'function') {
    context.waitUntil(promise);
    return;
  }
  await promise;
}

// ─── 上游 ───

/** 上游错误 { error: { code, message } } → 本函数的错误形状 { error: code, message } */
function flattenError(parsed) {
  const e = parsed && parsed.error;
  if (e && typeof e === 'object' && typeof e.code === 'string') {
    return { error: e.code, ...(typeof e.message === 'string' ? { message: e.message.slice(0, 200) } : {}) };
  }
  return parsed;
}

const SLOW_UPSTREAM_MS = 3000; // 成功但慢于这个数也记一行，便于看变慢趋势

/** 上游失败／慢请求记一行 JSON（console.log → 边缘函数日志）。只记路径、模式、查询长度、状态、耗时、失败类型；不记查询词、令牌、源站地址。 */
function logUpstream(key, ms, status, kind, up, err) {
  try {
    const [path, query] = key.split('|');
    let mode = null;
    let qlen = null;
    try {
      const p = new URLSearchParams(query);
      mode = p.get('mode') || (path === '/v1/search' ? 'plain' : null);
      qlen = (p.get('q') || '').length || null;
    } catch { /* 日志不能影响请求 */ }
    const rec = { ts: new Date().toISOString(), path, mode, qlen, status, ms, kind };
    if (up != null) rec.up = up;
    if (err) rec.err = String(err).slice(0, 40);
    (status >= 500 ? console.error : console.log)('fulltext-log ' + JSON.stringify(rec));
  } catch { /* 日志不能影响请求 */ }
}

/** 打上游，返回 { status, body(string), headers, cacheable }；失败与慢请求经 logUpstream 留痕（kind：timeout／network／auth／bad_json／upstream_error／slow） */
async function callUpstream(config, key, ip, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const [path, query] = key.split('|');
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${config.origin}${path}?${query}`, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        ...(config.token ? { 'X-FT-Token': config.token } : {}),
        // 引擎 0.4.1 起按读者分层限流：把读者 IP（只取 request.eo.clientIp，不转发浏览器自带的 X-Forwarded-For）交给它
        ...(ip && /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? { 'X-Forwarded-For': ip } : {}),
      },
    });
  } catch {
    const timedOut = ctrl.signal.aborted;
    logUpstream(key, Date.now() - t0, timedOut ? 504 : 503, timedOut ? 'timeout' : 'network');
    return { status: timedOut ? 504 : 503, body: JSON.stringify({ error: timedOut ? 'timeout' : 'upstream' }), cacheable: false, errCode: timedOut ? 'timeout' : 'upstream' };
  } finally {
    clearTimeout(timer);
  }
  let parsed;
  let text;
  try {
    text = await res.text();
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const ms = Date.now() - t0;
  if (res.status === 401 || res.status === 403 || (res.status === 404 && !(path === '/v1/fetch' && parsed && parsed.error && parsed.error.code === 'not_found'))) {
    console.error(`全文搜索上游回 ${res.status}：多半是 FULLTEXT_TOKEN 或 FULLTEXT_ORIGIN 配错`);
    logUpstream(key, ms, 503, 'auth', res.status);
    return { status: 503, body: JSON.stringify({ error: 'upstream' }), cacheable: false, errCode: 'upstream' };
  }
  if (res.ok) {
    if (!parsed || typeof parsed !== 'object') {
      logUpstream(key, ms, 503, 'bad_json', res.status);
      return { status: 503, body: JSON.stringify({ error: 'upstream' }), cacheable: false, errCode: 'upstream' };
    }
    if (ms >= SLOW_UPSTREAM_MS) logUpstream(key, ms, 200, 'slow', res.status);
    if (path === '/v1/search') parsed = withTitles(parsed, await loadTitles(config.titlesUrl));
    return { status: 200, body: JSON.stringify(parsed), cacheable: true };
  }
  const retryAfter = res.headers && res.headers.get && res.headers.get('Retry-After');
  const headers = retryAfter && /^\d{1,5}$/.test(retryAfter) ? { 'Retry-After': retryAfter } : {};
  if (parsed && typeof parsed === 'object') {
    const flat = flattenError(parsed);
    logUpstream(key, ms, res.status, 'upstream_error', res.status, flat && flat.error);
    // 引擎自己说「排队满」或「复核超预算」：值得重试一次（超预算时后台已接着算并缓存，重试多半直接命中）
    const code = flat && typeof flat.error === 'string' ? flat.error : '';
    const retryable = (res.status === 503 && code === 'busy') || (res.status === 504 && code === 'timeout');
    return { status: res.status, body: JSON.stringify(flat), headers, cacheable: false, retryable, errCode: code };
  }
  const outStatus = res.status >= 500 ? res.status : 503;
  logUpstream(key, ms, outStatus, 'upstream_error', res.status);
  return { status: outStatus, body: JSON.stringify({ error: 'upstream' }), headers, cacheable: false, errCode: 'upstream' };
}

// 引擎并发只有 1～2、排队很短：503 busy（排队满）与 504 timeout（复核超预算）常是瞬时的，边缘自动重试一次。
// 总时长不超过 TOTAL_BUDGET_MS（浏览器等 13 秒）；自己超时（abort）、网络错、令牌错不重试。
const TOTAL_BUDGET_MS = 12500;
const RETRY_DELAY_MS = { busy: 500, timeout: 200 };

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function callUpstreamWithRetry(config, key, ip) {
  const t0 = Date.now();
  let r = await callUpstream(config, key, ip);
  if (!r.retryable) return r;
  const delay = r.errCode === 'busy' ? RETRY_DELAY_MS.busy : RETRY_DELAY_MS.timeout;
  const left = TOTAL_BUDGET_MS - (Date.now() - t0) - delay;
  if (left < 2000) return r;
  await sleep(delay);
  const first = r.errCode;
  r = await callUpstream(config, key, ip, Math.min(UPSTREAM_TIMEOUT_MS, left));
  logUpstream(key, Date.now() - t0, r.status, r.status === 200 ? 'retry_ok' : 'retry_failed', null, first);
  return { ...r, retried: first };
}

async function loadFromUpstream(context, config, key, ip) {
  const r = await callUpstreamWithRetry(config, key, ip);
  if (r.status === 200 && r.cacheable) {
    const entry = { t: Date.now(), body: r.body };
    memorySet(key, entry);
    await deferOrAwait(context, edgePut(key, entry));
  }
  return r;
}

function loadOnce(context, config, key, ip) {
  let p = inflight.get(key);
  if (!p) {
    p = loadFromUpstream(context, config, key, ip).finally(() => {
      if (inflight.get(key) === p) inflight.delete(key);
    });
    inflight.set(key, p);
  }
  return p;
}

// ─── 处理 ───

async function handleStatus(config) {
  const s = await currentSwitch(config);
  return json(200, s, { 'Cache-Control': `public, max-age=${STATUS_MAX_AGE_SECONDS}` });
}

/** op=health：给后台状态页读搜索机自检。调用方带 X-Monitor-Token，原样转成上游 X-FT-Token（引擎自己验）；不暴露源站地址，不缓存。 */
async function handleHealth(context, config) {
  const mt = (context.request.headers.get('x-monitor-token') || '').trim();
  if (!config.origin || !mt) return json(404, { error: 'not_found' }, NO_STORE);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(`${config.origin}/v1/health`, { signal: ctrl.signal, headers: { Accept: 'application/json', 'X-FT-Token': mt } });
    const text = await res.text();
    if (res.status !== 200) return json(res.status === 404 || res.status === 401 || res.status === 403 ? 404 : 503, { error: 'upstream' }, NO_STORE);
    return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE } });
  } catch {
    return json(ctrl.signal.aborted ? 504 : 503, { error: ctrl.signal.aborted ? 'timeout' : 'upstream' }, NO_STORE);
  } finally {
    clearTimeout(timer);
  }
}

async function handle(context) {
  const { request } = context;
  const url = new URL(request.url);
  const sp = url.searchParams;
  const config = getConfig(context);
  const op = sp.get('op');
  if (op === 'status') return handleStatus(config);
  if (op === 'health') return handleHealth(context, config);
  if (op !== null && op !== 'fetch') return json(400, { error: 'bad_query', message: 'op 只能是 status 或 fetch' }, NO_STORE);

  const timing = serverTiming();
  let t0 = clock();
  const s = await currentSwitch(config);
  timing.add('switch', t0);
  if (!s.enabled) return json(503, { error: 'disabled' }, { ...NO_STORE, 'Server-Timing': timing.header(), 'X-Fulltext-Err': 'disabled' });

  t0 = clock();
  let key;
  try {
    key = op === 'fetch' ? `/v1/fetch|${parseFetchParams(sp)}` : `/v1/search|${parseSearchParams(sp)}`;
  } catch (e) {
    if (e instanceof BadQuery) return json(400, { error: 'bad_query', message: e.message }, NO_STORE);
    throw e;
  }
  timing.add('parse', t0);

  const ip = getClientIp(request);
  if (ip) {
    const wait = rateCheck(ip);
    if (wait) return json(429, { error: 'rate_limited' }, { ...NO_STORE, 'Retry-After': String(wait) });
  }

  t0 = clock();
  const now = Date.now();
  let entry = memoryGet(key, now);
  if (!entry) {
    entry = await edgeGet(key, now);
    if (entry) memorySet(key, entry);
  }
  timing.add('cache', t0);
  const okHeaders = (state) => ({
    'Cache-Control': `public, max-age=${BROWSER_MAX_AGE_SECONDS}`,
    'X-Fulltext-Cache': state,
    'Server-Timing': timing.header(),
  });
  if (entry) return json(200, entry.body, okHeaders('HIT'));

  t0 = clock();
  const r = await loadOnce(context, config, key, ip);
  timing.add('upstream', t0);
  if (r.status === 200) return json(200, r.body, okHeaders('MISS'));
  return json(r.status, r.body, { ...NO_STORE, ...(r.headers || {}), 'Server-Timing': timing.header(), ...(r.errCode ? { 'X-Fulltext-Err': r.errCode } : {}), ...(r.retried ? { 'X-Fulltext-Retried': r.retried } : {}) });
}

// ─── 响应压缩（同 search.js，overview#487：EdgeOne 站点压缩对函数响应不生效，函数出口自己压 gzip） ───
const COMPRESS_MIN_BYTES = 1024;

async function gzipBytes(raw) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(raw);
  writer.close();
  return new Response(cs.readable).arrayBuffer();
}

async function withCompression(res) {
  const vary = res.headers.get('Vary');
  if (!vary) res.headers.set('Vary', 'Accept-Encoding');
  else if (!/accept-encoding/i.test(vary)) res.headers.set('Vary', `${vary}, Accept-Encoding`);
  if (res.headers.has('Content-Encoding') || typeof CompressionStream === 'undefined') return res;
  try {
    const raw = new Uint8Array(await res.clone().arrayBuffer());
    if (raw.byteLength < COMPRESS_MIN_BYTES) return res;
    const gz = await gzipBytes(raw);
    const headers = new Headers(res.headers);
    headers.set('Content-Encoding', 'gzip');
    headers.set('Content-Length', String(gz.byteLength));
    return new Response(gz, { status: res.status, headers });
  } catch {
    return res;
  }
}

export async function onRequestGet(context) {
  bindShieldEnv(context);
  const op = new URL(context.request.url).searchParams.get('op');
  // status 探活不计；搜索与取段都计（metric 分开）。结果为空＝total.passages 为 0
  const res = op === 'status' || op === 'health' ? await handle(context) : await observe(op === 'fetch' ? 'fulltext_fetch' : 'fulltext', context, handle, {
    cacheHeader: 'X-Fulltext-Cache',
    errHeader: 'X-Fulltext-Err',
    zeroOf: op === 'fetch' ? undefined : (b) => (b && b.total && typeof b.total.passages === 'number' ? b.total.passages === 0 : undefined),
  });
  return withCompression(res);
}
