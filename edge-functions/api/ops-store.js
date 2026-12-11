// 限流与 OAuth code 重放记录（web_inbox 拆分第 3 步，12-11）：原来是 KV 里的 ratelimit:*、oauth_code_jti:* 键（读-改-写，不原子），
// 现在走 Worker 的 /v1/web/ops（表 rate_limit、oauth_jti，一条 SQL 原子完成）。
// kv 对象（feedback.js 的 d1Kv）带 rate()／claimJti() 就走 Worker；单测里的内存 KV 替身没有这两个方法，退回 get/put 的老算法，口径一致。

/** 固定窗口计数：本次记 cost 笔，超限返回 { ok:false, retryAfter }。失败由调用方 try/catch（限流不能因计数坏了挡住读者）。 */
export async function ratePass(kv, key, { limit, windowS, cost = 1 }, nowS = Math.floor(Date.now() / 1000)) {
  if (typeof kv.rate === 'function') {
    let last = null;
    for (let i = 0; i < cost; i += 1) {
      last = await kv.rate(key, limit, windowS);
      if (!last.allowed) return { ok: false, retryAfter: Math.max(1, last.start + windowS - nowS) };
    }
    return { ok: true };
  }
  const cur = (await kv.get(key, 'json')) || {};
  let start = Number(cur.start) || 0;
  let count = Number(cur.count) || 0;
  if (!start || nowS - start >= windowS) { start = nowS; count = 0; }
  if (count + cost > limit) return { ok: false, retryAfter: Math.max(1, start + windowS - nowS) };
  await kv.put(key, JSON.stringify({ start, count: count + cost }), { expirationTtl: windowS * 2 });
  return { ok: true };
}

/** true＝首次出现；false＝已用过（重放）。Worker 不可达时抛错，由调用方决定（oauth 现行口径：查失败按未用过放行）。 */
export async function claimJti(kv, jti, ttlS) {
  if (typeof kv.claimJti === 'function') return kv.claimJti(jti, ttlS);
  const key = `oauth_code_jti:${jti}`;
  if (await kv.get(key)) return false;
  await kv.put(key, '1', { expirationTtl: ttlS });
  return true;
}

/** d1Kv 用：给 kv 对象补上 rate／claimJti，调 Worker /v1/web/ops。 */
export function opsMethods({ base, token, fetchImpl = fetch }) {
  const post = async (body) => {
    if (!token) throw new Error('运维数据没有令牌');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetchImpl(`${base}/v1/web/ops`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      if (!res.ok) throw new Error(`ops HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  };
  return {
    rate: (key, limit, windowS) => post({ op: 'rate', key, limit, window_s: windowS }),
    claimJti: async (jti, ttlS) => (await post({ op: 'jti', jti, ttl_s: ttlS })).first === true,
  };
}
