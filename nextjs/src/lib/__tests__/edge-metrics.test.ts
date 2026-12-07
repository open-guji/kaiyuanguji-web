/**
 * @jest-environment node
 *
 * 边缘函数每日聚合计数（edge-functions/api/metrics.js）：只攒计数、不含查询词；接口没上线时安全跳过。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let m: any;

beforeAll(async () => {
  m = await import('../../../../edge-functions/api/metrics.js');
});
beforeEach(() => m._resetForTest());
afterEach(() => jest.restoreAllMocks());

const req = (ua = 'Mozilla/5.0') => new Request('https://x/api/search?q=secretword', { headers: { 'user-agent': ua } });
const ctx = (extra = {}) => {
  const pending: Promise<unknown>[] = [];
  return { request: req(), env: { WEB_INBOX_TOKEN: 't' }, waitUntil: (p: Promise<unknown>) => pending.push(p), pending, ...extra };
};
const okHandler = async () => new Response(JSON.stringify({ results: [{ hits: [] }] }), { status: 200, headers: { 'X-Search-Cache': 'HIT' } });

test('累加计数，记缓存、状态、零结果、耗时桶、UA，不含查询词', async () => {
  const c = ctx({ env: {} }); // 无令牌＝不冲刷，便于直接看内存里的格
  const zeroOf = (b: { results: { hits: unknown[] }[] }) => b.results.every((r) => !r.hits.length);
  await m.observe('search', c, okHandler, { cacheHeader: 'X-Search-Cache', zeroOf });
  await m.observe('search', c, okHandler, { cacheHeader: 'X-Search-Cache', zeroOf });
  const rows = m._peekForTest();
  expect(rows).toHaveLength(1);
  expect(rows[0].n).toBe(2);
  expect(rows[0].dim).toMatch(/cache=HIT\|lat=<100\|status=2xx\|ua=human\|zero=1/);
  expect(JSON.stringify(rows)).not.toContain('secretword');
});

test('爬虫 UA 记 bot', async () => {
  const c = ctx({ request: req('Googlebot/2.1'), env: {} });
  await m.observe('search', c, okHandler, {});
  expect(m._peekForTest()[0].dim).toContain('ua=bot');
});

test('没令牌或 WEB_METRICS=0 不发', async () => {
  const f = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
  await m.observe('search', ctx({ env: {} }), okHandler, {});
  await m.observe('search', ctx({ env: { WEB_INBOX_TOKEN: 't', WEB_METRICS: '0' } }), okHandler, {});
  expect(f).not.toHaveBeenCalled();
});

test('到点发一次；Worker 回 404（接口未上线）后退避，不再发', async () => {
  const f = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no', { status: 404 }));
  const c = ctx();
  await m.observe('search', c, okHandler, {});
  await Promise.all(c.pending);
  expect(f).toHaveBeenCalledTimes(1);
  const [url, init] = f.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('https://data.open-guji.com/v1/web/metrics');
  expect(JSON.parse(init.body as string).rows[0]).toMatchObject({ metric: 'search', n: 1 });
  // 退避中：再来请求也不发
  const c2 = ctx();
  await m.observe('search', c2, okHandler, {});
  m.maybeFlush(c2, Date.now() + 120_000);
  expect(f).toHaveBeenCalledTimes(1);
});

test('fetch 抛错不影响响应', async () => {
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('boom'));
  const c = ctx();
  const res = await m.observe('search', c, okHandler, {});
  await Promise.all(c.pending);
  expect(res.status).toBe(200);
});
