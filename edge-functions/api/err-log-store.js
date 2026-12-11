// 错误日志存储（web_inbox 拆分第 3 步，12-11）：前端错误原先是 web_inbox kv 里的 err_<毫秒>_<随机> 键（6800 多行，占 kv 98%），
// 现在进 Worker 的统一日志表 app_log（POST／GET /v1/web/ops，保留 30 天由 Worker 清）。
// track-error.js 仍按旧 KV 的形状读写（get／put／记录对象不变）；本文件把 err_ 键翻译成 Worker 调用，其它键原样落到 kv。
// Sheldon 定：日志里不存 IP 原文——clientIp 写成加盐哈希前缀（能数不同来源，还原不出 IP）。

const isErr = (k) => typeof k === 'string' && k.startsWith('err_');

/** 旧记录 → Worker 日志行（纯函数）。ipHash 由调用方算好传入。 */
export function toLogRecord(rec, ipHash) {
  const meta = typeof rec.meta === 'string' ? safeJson(rec.meta) : (rec.meta || {});
  const { id, kind, message, state, createdAt, ...rest } = rec;
  const data = { ...rest };
  if (ipHash !== undefined) data.clientIp = ipHash;
  const ts = Date.parse(createdAt);
  return {
    id,
    ts_ms: Number.isFinite(ts) ? ts : Date.now(),
    source: 'fe',
    level: 'error',
    kind: kind || 'js',
    req_id: String(meta.req || '').slice(0, 60),
    event_code: String(meta.code || '').slice(0, 20),
    state: state === 'resolved' ? 'resolved' : 'open',
    message: String(message || '').slice(0, 2000),
    data: JSON.stringify(data),
  };
}

/** Worker 日志行 → 旧记录形状（纯函数）。 */
export function fromLogRow(row) {
  const data = typeof row.data === 'string' && row.data ? safeJson(row.data) : {};
  return { ...data, id: row.id, kind: row.kind, message: row.message, state: row.state, createdAt: new Date(Number(row.ts_ms)).toISOString() };
}

function safeJson(s) { try { const o = JSON.parse(s); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }

/**
 * @param kv 旧 KV 替身（其它键、以及迁移期还留在 kv 里的老 err_ 记录走它）
 * @param conf {base, token, salt, sha256Hex, fetchImpl}
 */
export function withErrLogD1(kv, { base, token, salt = '', sha256Hex, fetchImpl = fetch }) {
  const call = async (method, path, body) => {
    if (!token) throw new Error('错误日志没有令牌');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetchImpl(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: ctl.signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`ops HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  };
  const q = (o) => new URLSearchParams(Object.fromEntries(Object.entries({ what: 'log', ...o }).filter(([, v]) => v !== undefined && v !== ''))).toString();
  const ipOf = async (ip) => (ip ? `h:${(await sha256Hex(`${salt}|${ip}`)).slice(0, 12)}` : '');
  return {
    ...kv,
    async get(key, type) {
      if (!isErr(key)) return kv.get(key, type);
      const r = await call('GET', `/v1/web/ops?${q({ id: key })}`);
      if (!r) return kv.get(key, type); // 迁移期：还没搬过来的老记录
      const rec = fromLogRow(r.item);
      return type === 'json' ? rec : JSON.stringify(rec);
    },
    async put(key, text, opts) {
      if (!isErr(key)) return kv.put(key, text, opts);
      const rec = JSON.parse(text);
      const row = toLogRecord({ ...rec, id: key }, rec.clientIp && !String(rec.clientIp).startsWith('h:') ? await ipOf(rec.clientIp) : undefined);
      await call('POST', '/v1/web/ops', { op: 'log', records: [row] });
      if (row.state === 'resolved') await call('POST', '/v1/web/ops', { op: 'log_state', id: key, state: 'resolved' });
    },
    /** 管理列表：{items, cursor, hasMore}，新→旧。 */
    async errRecords({ limit = 50, cursor = '', kind = '' } = {}) {
      const r = await call('GET', `/v1/web/ops?${q({ limit: String(limit), before: cursor, kind, full: '1' })}`);
      return { items: (r?.items || []).map(fromLogRow), cursor: r?.next || '', hasMore: !!r?.next };
    },
    /** 监控汇总用：窗口内条数与前几种错误。 */
    async errSummary({ sinceMs }) {
      const r = await call('GET', `/v1/web/ops?${q({ summary: '1', since: String(sinceMs) })}`);
      return { total: r?.total ?? 0, top: r?.top || [] };
    },
  };
}
