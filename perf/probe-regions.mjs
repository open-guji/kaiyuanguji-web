// 多地 HTTP 探针（性能监控方案 层 2）：用 Globalping（公开、免费的全球探针网）从国内多地、港日新、美、德
// 对关键地址各发一次 GET，记 首字节／总耗时／状态码／EdgeOne 缓存状态／失败，一次一行 JSON。
// 回答「国内读者、海外读者各自多慢、有没有 522」——夜间 Playwright 只在美国 GitHub 机器上跑，看不到这些。
//
// 用法：node probe-regions.mjs [--out=out/probe-row.json] [--base=https://www.openguji.com]
// 额度：Globalping 匿名每小时 250 个探针次数；这里 5 个地址 × 10 个探针 ≈ 50 次/轮，每 3 小时一轮绰绰有余。
// 注意：探针的出口是各地机房/云主机，不是家宽，绝对值偏乐观；看的是「各地区之间的差」与「随时间的变化」。
// 探针带不了浏览器，所以只有 HTTP 层的数字，没有 LCP/CLS——那些由夜间 Playwright 与真实读者指标（RUM）负责。
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_ORIGIN, SITE_ORIGIN, hostOf } from '../config/hosts.mjs';

const API = 'https://api.globalping.io/v1/measurements';
const LOCATIONS = [
  { country: 'CN', limit: 4 },
  { country: 'HK', limit: 1 },
  { country: 'JP', limit: 1 },
  { country: 'SG', limit: 1 },
  { country: 'US', limit: 2 },
  { country: 'DE', limit: 1 },
];

export function targets(base = SITE_ORIGIN) {
  const site = new URL(base);
  return [
    { id: 'home', host: site.host, path: '/' },
    { id: 'item', host: site.host, path: '/item/d59f1iopaku8' },
    { id: 'read', host: site.host, path: '/read/96mid1ogzk/002' },
    { id: 'data-char', host: hostOf(DATA_ORIGIN), path: '/current/items/96mid1ogzk/default/02.char.reader.json' },
    { id: 'data-latest', host: hostOf(DATA_ORIGIN), path: '/latest.json' },
  ];
}

/** 一个探针结果 → 一行（失败也要有行：失败本身就是数据） */
export function toRow(target, r) {
  const x = r.result ?? {};
  const t = x.timings ?? {};
  return {
    t: target.id,
    cc: r.probe?.country ?? '??',
    city: r.probe?.city ?? '',
    asn: r.probe?.asn ?? null,
    ok: x.status === 'finished' && x.statusCode >= 200 && x.statusCode < 400,
    status: x.statusCode ?? null,
    ttfb: t.firstByte ?? null,
    total: t.total ?? null,
    cache: x.headers?.['eo-cache-status'] ?? null,
    err: x.status === 'finished' ? null : (x.rawOutput || x.status || 'unknown').toString().slice(0, 80),
  };
}

export function median(xs) {
  const s = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 按 目标×国家 汇总：中位首字节、失败数、各缓存状态次数——给步骤摘要和每周简报用 */
export function summarize(rows) {
  const out = {};
  for (const r of rows) {
    const k = `${r.t}|${r.cc}`;
    const o = (out[k] ??= { t: r.t, cc: r.cc, n: 0, fail: 0, ttfb: [], miss: 0, hit: 0, s5xx: 0 });
    o.n += 1;
    if (!r.ok) o.fail += 1;
    if (r.status >= 500) o.s5xx += 1;
    if (Number.isFinite(r.ttfb)) o.ttfb.push(r.ttfb);
    if (/miss/i.test(r.cache ?? '')) o.miss += 1;
    else if (/hit/i.test(r.cache ?? '')) o.hit += 1;
  }
  return Object.values(out).map((o) => ({ ...o, ttfbMedian: median(o.ttfb), ttfb: undefined }));
}

async function measure(target) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'kyg-perf-probe/1' },
    body: JSON.stringify({
      type: 'http',
      target: target.host,
      locations: LOCATIONS,
      measurementOptions: { protocol: 'HTTPS', request: { method: 'GET', path: target.path, headers: { 'accept-encoding': 'gzip, br' } } },
    }),
  });
  if (!res.ok) throw new Error(`创建测量失败 ${res.status} ${(await res.text()).slice(0, 120)}`);
  const { id } = await res.json();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const m = await (await fetch(`${API}/${id}`, { headers: { 'user-agent': 'kyg-perf-probe/1' } })).json();
    if (m.status === 'finished') return m.results;
  }
  throw new Error(`测量 ${id} 60 秒内没完成`);
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
  const out = resolve(arg('out', resolve(here, 'out', 'probe-row.json')));
  const base = arg('base', SITE_ORIGIN);
  const rows = [];
  const errors = [];
  for (const target of targets(base)) {
    try {
      for (const r of await measure(target)) rows.push(toRow(target, r));
    } catch (e) {
      errors.push(`${target.id}: ${e.message}`);
    }
  }
  const row = { at: new Date().toISOString(), rows, errors };
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(row) + '\n', 'utf-8');
  const sum = summarize(rows);
  const lines = ['| 目标 | 地区 | 探针数 | 首字节中位 ms | 失败 | 缓存未命中 |', '|---|---|---|---|---|---|'];
  for (const s of sum.sort((a, b) => a.t.localeCompare(b.t) || a.cc.localeCompare(b.cc))) {
    lines.push(`| ${s.t} | ${s.cc} | ${s.n} | ${s.ttfbMedian == null ? '—' : Math.round(s.ttfbMedian)} | ${s.fail} | ${s.miss} |`);
  }
  console.log(lines.join('\n'));
  if (errors.length) console.log('\n测量出错：\n- ' + errors.join('\n- '));
  console.log(`\n✓ ${out}（${rows.length} 行）`);
  if (!rows.length) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
