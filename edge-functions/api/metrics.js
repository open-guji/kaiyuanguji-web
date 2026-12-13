// 边缘函数的每日聚合计数（网站日志方案 P0，docs/日志方案.md）。
//
// 做什么：/api/search、/api/fulltext 每个请求在内存里累加一格计数（不逐条落库，不记查询词、不记 IP），
// 每 FLUSH_EVERY_MS 顺带借某个请求把攒下的行 POST 给中心库 Worker：`POST {WEB_INBOX_URL}/v1/web/metrics`。
// 与 docs 里给 CV0 的接口约定一致（接口没上线前整套安全跳过）。
//
// 安全性：
//   - 没有令牌、环境变量 WEB_METRICS=0、Worker 回 404（接口未上线）→ 不发，且退避（404 退避 1 小时，其他错 5 分钟）。
//   - 全程 try/catch，绝不影响请求；一次请求最多多一次对外 fetch（EdgeOne 单次函数 fetch 约 64 次后 502 的限制）。
//   - 只在 isolate 内存里攒，isolate 被回收会丢最后一小段——计数是趋势数据，不是账，可接受。
//
// 行格式：{ day:'2026-12-07'(UTC), metric:'search'|'fulltext', dim:'k=v|k=v'(键按字母序), n:次数, ms_sum:耗时和(毫秒) }
// 维度：cache(HIT/MISS/STALE/EMPTY/NONE)、status(2xx/4xx/5xx 或具体码)、err(5xx 时的细类：busy/timeout/upstream/disabled…，仅全文搜索)、zero(0/1，结果为空)、lat(耗时桶)、ua(bot/human)
// 分位数由读者按 lat 桶估算。

// 自带一份 envVar（与 feedback.js 同口径），不 import feedback.js，免得把它整个打进搜索函数
function envVar(context, name) {
  if (context && context.env && context.env[name]) return String(context.env[name]);
  try { return (typeof globalThis[name] !== 'undefined' && globalThis[name]) ? String(globalThis[name]) : ''; } catch { return ''; }
}

export const FLUSH_EVERY_MS = 60_000;
const MAX_ROWS_PER_FLUSH = 400;
const MAX_KEYS = 2000; // 内存里最多攒多少种格，防被刷爆

const LAT_BUCKETS = [[100, '<100'], [300, '<300'], [1000, '<1000'], [3000, '<3000']];
export function latBucket(ms) {
  for (const [lim, name] of LAT_BUCKETS) if (ms < lim) return name;
  return '>=3000';
}

export function statusClass(status) {
  return status === 429 || status === 404 || status === 400 ? String(status) : `${Math.floor(status / 100)}xx`;
}

const BOT_RE = /bot|spider|crawl|slurp|headless|python-requests|curl\/|wget|go-http-client|scrapy|httpclient/i;
export function uaClass(request) {
  try {
    const ua = request.headers.get('user-agent') || '';
    return !ua || BOT_RE.test(ua) ? 'bot' : 'human';
  } catch { return 'human'; }
}

let acc = new Map(); // key(day|metric|dim) → { day, metric, dim, n, ms_sum }
let lastFlush = 0;
let backoffUntil = 0;

export function dimString(dims) {
  return Object.keys(dims).sort().map((k) => `${k}=${String(dims[k]).replace(/[|=\s]/g, '_').slice(0, 24)}`).join('|');
}

export function record(metric, dims, ms, now = Date.now()) {
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    const dim = dimString({ ...dims, lat: latBucket(ms) });
    const key = `${day}|${metric}|${dim}`;
    let row = acc.get(key);
    if (!row) {
      if (acc.size >= MAX_KEYS) return;
      row = { day, metric, dim, n: 0, ms_sum: 0 };
      acc.set(key, row);
    }
    row.n += 1;
    row.ms_sum += Math.max(0, Math.round(ms));
  } catch { /* 计数失败不影响请求 */ }
}

/** 到点就把攒下的行发走（交给 waitUntil；没有 waitUntil 就不发，免得拖慢响应）。 */
export function maybeFlush(context, now = Date.now()) {
  try {
    if (!acc.size || now - lastFlush < FLUSH_EVERY_MS || now < backoffUntil) return;
    if (!context || typeof context.waitUntil !== 'function') return;
    if (envVar(context, 'WEB_METRICS') === '0') return;
    const token = envVar(context, 'WEB_INBOX_TOKEN') || envVar(context, 'FEEDBACK_ADMIN_TOKEN');
    if (!token) return;
    const base = (envVar(context, 'WEB_INBOX_URL') || 'https://data.open-guji.com').replace(/\/+$/, '');
    lastFlush = now;
    const rows = [...acc.values()].slice(0, MAX_ROWS_PER_FLUSH);
    acc = new Map();
    context.waitUntil(send(base, token, rows, now));
  } catch { /* 同上 */ }
}

async function send(base, token, rows, now) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(`${base}/v1/web/metrics`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
      signal: ctl.signal,
    });
    if (res.status === 404) backoffUntil = now + 3600_000; // 接口还没上线
    else if (!res.ok) backoffUntil = now + 300_000;
  } catch {
    backoffUntil = now + 300_000;
  } finally { clearTimeout(timer); }
}

/**
 * 包一层：跑 handler、记一格、到点冲刷。zeroOf(body) 返回 true/false/undefined（undefined＝不知道，不记 zero 维度）。
 * 读响应体只在 200 且响应不大时做（clone().json()）。
 */
export async function observe(metric, context, handler, { cacheHeader, errHeader, zeroOf } = {}) {
  const t0 = Date.now();
  const res = await handler(context);
  try {
    const ms = Date.now() - t0;
    const dims = {
      cache: (cacheHeader && res.headers.get(cacheHeader)) || 'NONE',
      status: statusClass(res.status),
      ua: uaClass(context && context.request),
    };
    // 5xx 细分（busy／timeout／upstream）：只在 5xx 带上 err 维度，免得 2xx 的格数翻倍
    if (errHeader && res.status >= 500) {
      const e = res.headers.get(errHeader);
      if (e) dims.err = e;
    }
    if (zeroOf && res.status === 200) {
      const len = Number(res.headers.get('content-length') || 0);
      if (!len || len < 512 * 1024) {
        try {
          const z = zeroOf(await res.clone().json());
          if (z !== undefined) dims.zero = z ? 1 : 0;
        } catch { /* 读不出就不记 zero */ }
      }
    }
    record(metric, dims, ms, t0);
    maybeFlush(context);
  } catch { /* 同上 */ }
  return res;
}

export function _resetForTest() { acc = new Map(); lastFlush = 0; backoffUntil = 0; }
export function _peekForTest() { return [...acc.values()]; }
