// 临时：对比 www 与 shield-test 的多地首字节（Globalping）。只读 GET。
const API = 'https://api.globalping.io/v1/measurements';
const LOC = [{ country: 'CN', limit: 5 }, { country: 'HK', limit: 1 }, { country: 'JP', limit: 1 }, { country: 'SG', limit: 1 }, { country: 'US', limit: 2 }, { country: 'DE', limit: 1 }];
const hosts = ['www.openguji.com', 'shield-test.openguji.com'];
const paths = ['/item/d59f2ew0ctmo', '/about', '/_next/static/chunks/main-app-3764e17a404b77c5.js'];
async function measure(host, path) {
  const res = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'kyg-tmp/1' },
    body: JSON.stringify({ type: 'http', target: host, locations: LOC, measurementOptions: { protocol: 'HTTPS', request: { method: 'GET', path, headers: { 'accept-encoding': 'gzip, br' } } } }) });
  if (!res.ok) return { err: `${res.status} ${(await res.text()).slice(0, 100)}` };
  const { id } = await res.json();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const m = await (await fetch(`${API}/${id}`, { headers: { 'user-agent': 'kyg-tmp/1' } })).json();
    if (m.status === 'finished') return { results: m.results };
  }
  return { err: 'timeout' };
}
const med = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
for (const path of paths) {
  for (const round of [1, 2]) {
    const line = [];
    for (const host of hosts) {
      const m = await measure(host, path);
      if (m.err) { line.push(`${host}: ${m.err}`); continue; }
      const by = {};
      for (const r of m.results) {
        const cc = r.probe?.country ?? '??'; const x = r.result ?? {};
        (by[cc] ??= { t: [], fail: 0, cache: [] });
        if (x.status === 'finished' && x.statusCode < 400) { by[cc].t.push(x.timings?.firstByte); by[cc].cache.push((x.headers?.['eo-cache-status'] || '?')[0]); } else by[cc].fail++;
      }
      line.push(`${host.split('.')[0]}: ` + Object.entries(by).map(([cc, v]) => `${cc} ${med(v.t) ?? '-'}ms${v.fail ? ` 失败${v.fail}` : ''}[${v.cache.join('')}]`).join('  '));
    }
    console.log(`${path} 第${round}轮\n  ` + line.join('\n  '));
  }
}
