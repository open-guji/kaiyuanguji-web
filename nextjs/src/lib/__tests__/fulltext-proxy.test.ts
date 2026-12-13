/**
 * @jest-environment node
 *
 * 全文搜索代理 edge-functions/api/fulltext.js（照 search-proxy.test.ts 的路子：经 onRequestGet 走全链路、mock 全局 fetch）。
 *
 * 盯的几件事：
 *  1) 开关：开关文件（COS JSON）isolate 缓存、读失败沿用上次、从没读到当开（12-07 起）；FULLTEXT_ENABLED=0 硬关；没配源站当关；
 *     关时搜索 503 disabled、no-store、不打上游；op=status 短缓存
 *  2) 白名单与校验：不合法 400 不打上游；只转发白名单参数（上游是 Manticore 服务的 /v1/search、/v1/fetch）；q 截到 65 码点
 *  3) 上游：带 X-FT-Token；4xx/5xx 的 { error:{code,message} } 摊平透传；401/403/404 与网络错 → 503 upstream；超时 → 504 timeout；响应不带源站与令牌
 *  6) 书名：读 titles.json 给 group 补 title／byline，读不到照样出结果
 *  4) 限流 30/分（按 request.eo.clientIp）→ 429 rate_limited
 *  5) 缓存：同一查询第二次 HIT、不打上游；浏览器 max-age=60
 */

const g = globalThis as unknown as Record<string, unknown>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fn: any;
const realFetch = globalThis.fetch;

const ORIGIN = 'http://10.9.8.7:8765';
const TOKEN = 'ft-secret-token-xyz';
let switchSeq = 0;
/** 每个用例一个新的开关地址：开关状态缓存在 isolate 里，换地址即重置 */
const newSwitchUrl = () => `https://switch.example.com/fulltext/switch-${++switchSeq}.json`;

let env: Record<string, string>;
let switchUrl: string;
let switchBody: unknown;
let switchStatus: number;
let switchCalls: number;
let upstreamCalls: { url: string; headers: Record<string, string> }[];
let upstreamImpl: (url: string) => Promise<Response>;

const SAMPLE = { query: { q: '學而', mode: 'plain', normalized: '学而', truncated: false }, total: { passages: 1, books: 1, capped: false }, groups: [{ book_id: 'd59df01avcw0', hit_count: 1, hits: [] }], next_cursor: null };
let titlesSeq = 0;
let TITLES_URL = '';
let titlesBody: unknown;
let titlesCalls: number;
const ok = (obj: unknown = SAMPLE) => new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'application/json' } });

function install() {
  g.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    if (url === TITLES_URL) {
      titlesCalls++;
      if (titlesBody === null) return new Response('nope', { status: 404 });
      return new Response(JSON.stringify(titlesBody), { status: 200 });
    }
    if (url === switchUrl) {
      switchCalls++;
      if (switchStatus === -1) throw new TypeError('network');
      return new Response(typeof switchBody === 'string' ? switchBody : JSON.stringify(switchBody), { status: switchStatus });
    }
    upstreamCalls.push({ url, headers: { ...(init.headers as Record<string, string>) } });
    return upstreamImpl(url);
  });
}

beforeAll(async () => {
  fn = await import('../../../../edge-functions/api/fulltext.js');
});

let ipSeq = 0;
let ip: string;
beforeEach(() => {
  switchUrl = newSwitchUrl();
  env = { FULLTEXT_ORIGIN: ORIGIN, FULLTEXT_TOKEN: TOKEN, FULLTEXT_SWITCH_URL: switchUrl, FULLTEXT_TITLES_URL: TITLES_URL };
  titlesBody = {};
  titlesCalls = 0;
  TITLES_URL = `https://data.example.com/current/read/titles-${++titlesSeq}.json`;
  env.FULLTEXT_TITLES_URL = TITLES_URL;
  switchBody = { enabled: true, reason: '', updatedAt: '2026-10-19T10:00:00-07:00', by: 'x' };
  switchStatus = 200;
  switchCalls = 0;
  upstreamCalls = [];
  upstreamImpl = async () => ok();
  ip = `203.0.113.${++ipSeq}`;
  install();
});

afterEach(() => {
  g.fetch = realFetch;
  jest.useRealTimers();
});

let qSeq = 0;
/** 结果缓存跨用例存活：每次用不同的查询词 */
const uq = (s = '學而') => `${s}${++qSeq}`;

function get(qs: string, extra: Record<string, unknown> = {}) {
  const request = new Request(`https://www.example.com/api/fulltext?${qs}`);
  (request as unknown as { eo: unknown }).eo = { clientIp: ip };
  return fn.onRequestGet({ request, env, ...extra });
}
const search = (q = uq(), more = '') => get(`q=${encodeURIComponent(q)}${more}`);
async function body(res: Response) {
  return JSON.parse(await res.text());
}

describe('op=health', () => {
  const health = (headers: Record<string, string> = {}) => {
    const request = new Request('https://www.example.com/api/fulltext?op=health', { headers });
    (request as unknown as { eo: unknown }).eo = { clientIp: ip };
    return fn.onRequestGet({ request, env });
  };

  it('带监控令牌：转成上游 X-FT-Token 读 /v1/health，no-store', async () => {
    upstreamImpl = async () => ok({ ok: true, index: { searchd: 'up' } });
    const res = await health({ 'x-monitor-token': 'mon-1' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await body(res)).toMatchObject({ ok: true });
    expect(upstreamCalls[0].url).toBe(`${ORIGIN}/v1/health`);
    expect(upstreamCalls[0].headers['X-FT-Token']).toBe('mon-1');
  });

  it('不带令牌：404，不打上游', async () => {
    const res = await health();
    expect(res.status).toBe(404);
    expect(upstreamCalls.length).toBe(0);
  });

  it('上游拒绝令牌：404，不泄露源站', async () => {
    upstreamImpl = async () => new Response('nf', { status: 404 });
    const res = await health({ 'x-monitor-token': 'bad' });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('10.9.8.7');
  });
});

describe('op=status', () => {
  test('开关开 → enabled:true，短缓存', async () => {
    const res = await get('op=status');
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ enabled: true });
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=30');
    expect(upstreamCalls).toHaveLength(0);
  });

  test('开关文件关 → enabled:false 带 reason', async () => {
    switchBody = { enabled: false, reason: '搜索机维护', updatedAt: 'x', by: 'y' };
    expect(await body(await get('op=status'))).toEqual({ enabled: false, reason: '搜索机维护' });
  });

  test('FULLTEXT_ENABLED=0 硬关，压过开关文件，也不去读开关文件', async () => {
    env.FULLTEXT_ENABLED = '0';
    expect(await body(await get('op=status'))).toMatchObject({ enabled: false, reason: 'disabled_by_env' });
    expect(switchCalls).toBe(0);
  });

  test('没配 FULLTEXT_ORIGIN 当关', async () => {
    delete env.FULLTEXT_ORIGIN;
    expect(await body(await get('op=status'))).toMatchObject({ enabled: false, reason: 'not_configured' });
  });

  test('开关文件从没读到过（网络错／非 200／坏 JSON／enabled 非布尔）→ 当开（不隐藏入口）', async () => {
    for (const [st, b] of [[-1, {}], [404, {}], [200, 'not json'], [200, { enabled: 'yes' }]] as const) {
      switchUrl = newSwitchUrl();
      env.FULLTEXT_SWITCH_URL = switchUrl;
      switchStatus = st;
      switchBody = b;
      expect(await body(await get('op=status'))).toEqual({ enabled: true });
    }
  });

  test('不认识的 op → 400', async () => {
    expect((await get('op=reload')).status).toBe(400);
  });

  test('响应里不出现源站地址与令牌', async () => {
    const text = await (await get('op=status')).text();
    expect(text).not.toContain('10.9.8.7');
    expect(text).not.toContain(TOKEN);
  });
});

describe('开关缓存', () => {
  test('30 秒内只读一次开关文件；过期后重读，读失败沿用上次的值', async () => {
    jest.useFakeTimers({ doNotFake: ['performance', 'queueMicrotask', 'nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2026-10-19T10:00:00-07:00'));
    await get('op=status');
    await get('op=status');
    expect(switchCalls).toBe(1);

    jest.setSystemTime(new Date('2026-10-19T10:00:31-07:00'));
    switchStatus = -1; // 读失败
    expect(await body(await get('op=status'))).toEqual({ enabled: true });
    expect(switchCalls).toBe(2);

    // 失败后 10 秒再试；这回关了
    jest.setSystemTime(new Date('2026-10-19T10:00:42-07:00'));
    switchStatus = 200;
    switchBody = { enabled: false, reason: '关一下' };
    expect(await body(await get('op=status'))).toEqual({ enabled: false, reason: '关一下' });
    expect(switchCalls).toBe(3);
  });
});

describe('关时的搜索', () => {
  test('开关文件关 → 503 disabled、no-store、不打上游', async () => {
    switchBody = { enabled: false };
    const res = await search();
    expect(res.status).toBe(503);
    expect(await body(res)).toEqual({ error: 'disabled' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(upstreamCalls).toHaveLength(0);
  });

  test('硬关时连已缓存的结果也不给', async () => {
    const q = uq();
    expect((await search(q)).status).toBe(200);
    env.FULLTEXT_ENABLED = '0';
    const res = await search(q);
    expect(res.status).toBe(503);
    expect(await body(res)).toEqual({ error: 'disabled' });
  });
});

describe('白名单与校验', () => {
  test.each([
    ['', '空 q'],
    ['q=%20%20', '只有空白'],
    ['q=a&mode=regex', 'mode'],
    ['q=a&group=chapter', 'group'],
    ['q=a&limit=0', 'limit 下限'],
    ['q=a&limit=51', 'limit 上限'],
    ['q=a&limit=1.5', 'limit 非整数'],
    ['q=a&mode=fuzzy2', 'mode 拼错'],
    ['q=a&per_book=21', 'per_book 上限'],
    ['q=a&books=../x', 'books 非法'],
    ['q=a&books=' + Array.from({ length: 21 }, (_, i) => `abcdefgh${String(i).padStart(2, '0')}`).join(','), 'books 超过 20 个'],
    ['q=a&cursor=%3Cscript%3E', 'cursor 非法字符'],
    ['op=fetch&id=x', 'fetch 的 id 非法'],
    ['op=fetch&id=guji%3Aabc&context=4', 'fetch 的 context 上限'],
    ['op=list&id=x', '不认识的 op'],
  ])('%s（%s）→ 400 bad_query，不打上游', async (qs) => {
    const res = await get(qs);
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe('bad_query');
    expect(upstreamCalls).toHaveLength(0);
  });

  test('只转发白名单参数（补默认值），带 X-FT-Token', async () => {
    const q = uq();
    const res = await search(q, '&mode=exact&limit=20&per_book=5&books=d59df01bxyz1,d59df01avcw0&cursor=eyJ2IjoxfQ&evil=1&token=x');
    expect(res.status).toBe(200);
    expect(upstreamCalls).toHaveLength(1);
    const u = new URL(upstreamCalls[0].url);
    expect(u.origin + u.pathname).toBe(`${ORIGIN}/v1/search`);
    expect(Object.fromEntries(u.searchParams)).toEqual({
      q, mode: 'exact', group: 'book', limit: '20', per_book: '5', books: 'd59df01avcw0,d59df01bxyz1', cursor: 'eyJ2IjoxfQ',
    });
    expect(upstreamCalls[0].headers['X-FT-Token']).toBe(TOKEN);
  });

  test('转发读者 IP：上游带 X-Forwarded-For（取 request.eo.clientIp，不用浏览器自带的头）', async () => {
    const q = uq();
    const request = new Request(`https://www.example.com/api/fulltext?q=${encodeURIComponent(q)}`, { headers: { 'X-Forwarded-For': '6.6.6.6' } });
    (request as unknown as { eo: unknown }).eo = { clientIp: '203.0.113.7' };
    const res = await fn.onRequestGet({ request, env });
    expect(res.status).toBe(200);
    expect(upstreamCalls[0].headers['X-Forwarded-For']).toBe('203.0.113.7');
  });

  test('筛选与排序：sort／period／year_from／year_to 校验后转发，不带就不传', async () => {
    const q = uq();
    expect((await search(q, '&sort=order&period=ming,song,song&year_from=-300&year_to=1500')).status).toBe(200);
    const u = new URL(upstreamCalls[0].url);
    expect(u.searchParams.get('sort')).toBe('order');
    expect(u.searchParams.get('period')).toBe('song,ming');   // 去重并按时代轴排序
    expect(u.searchParams.get('year_from')).toBe('-300');
    expect(u.searchParams.get('year_to')).toBe('1500');
    upstreamCalls.length = 0;
    expect((await search(uq())).status).toBe(200);
    const v = new URL(upstreamCalls[0].url);
    for (const k of ['sort', 'period', 'year_from', 'year_to']) expect(v.searchParams.has(k)).toBe(false);
  });

  test('书目筛选与标题检索：author／title／target=headings 校验后转发，不带就不传', async () => {
    const q = uq();
    expect((await search(q, `&author=${encodeURIComponent(' 朱熹 ')}&title=${encodeURIComponent('論語')}&target=headings`)).status).toBe(200);
    const u = new URL(upstreamCalls[0].url);
    expect(u.searchParams.get('author')).toBe('朱熹');
    expect(u.searchParams.get('title')).toBe('論語');
    expect(u.searchParams.get('target')).toBe('headings');
    upstreamCalls.length = 0;
    expect((await search(uq(), '&author=&target=passages')).status).toBe(200);
    const v = new URL(upstreamCalls[0].url);
    for (const k of ['author', 'title', 'target']) expect(v.searchParams.has(k)).toBe(false);
  });

  test.each([
    ['target=sections'], [`title=${'字'.repeat(65)}`], [`author=${'字'.repeat(65)}`],
  ])('书目参数非法 %s → 400 bad_query，不打上游', async (qs) => {
    upstreamCalls.length = 0;
    const res = await search(uq(), `&${qs}`);
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe('bad_query');
    expect(upstreamCalls).toHaveLength(0);
  });

  test.each([
    ['sort=rank'], ['period=tang'], ['year_from=abc'], ['year_to=9999'], ['year_from=1500&year_to=1000'],
  ])('筛选参数非法 %s → 400 bad_query，不打上游', async (qs) => {
    upstreamCalls.length = 0;
    const res = await search(uq(), `&${qs}`);
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe('bad_query');
    expect(upstreamCalls).toHaveLength(0);
  });

  test('mode=near（差一字）放行', async () => {
    const q = uq('學而時習');
    expect((await search(q, '&mode=near')).status).toBe(200);
    expect(new URL(upstreamCalls[0].url).searchParams.get('mode')).toBe('near');
  });

  test('旧值 mode=fuzzy 当 plain', async () => {
    await search(uq(), '&mode=fuzzy');
    expect(new URL(upstreamCalls[0].url).searchParams.get('mode')).toBe('plain');
  });

  test('op=fetch 转到 /v1/fetch', async () => {
    const res = await get(`op=fetch&id=${encodeURIComponent('guji:d59df01avcw0.default:001.0')}&context=1`);
    expect(res.status).toBe(200);
    const u = new URL(upstreamCalls[0].url);
    expect(u.pathname).toBe('/v1/fetch');
    expect(Object.fromEntries(u.searchParams)).toEqual({ id: 'guji:d59df01avcw0.default:001.0', context: '1' });
  });

  test('q 截到 65 个码点（含扩展区字），超长判定交给上游', async () => {
    const long = '𠀀'.repeat(30) + '學'.repeat(50) + uq();
    await search(long);
    const sent = new URL(upstreamCalls[0].url).searchParams.get('q')!;
    expect(Array.from(sent)).toHaveLength(65);
    expect(sent.startsWith('𠀀'.repeat(30))).toBe(true);
  });
});

describe('上游', () => {
  test('成功：200，MISS，浏览器 max-age=60；第二次 HIT 不打上游', async () => {
    const q = uq();
    const r1 = await search(q);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('X-Fulltext-Cache')).toBe('MISS');
    expect(r1.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(await body(r1)).toEqual(SAMPLE);
    const r2 = await search(q);
    expect(r2.headers.get('X-Fulltext-Cache')).toBe('HIT');
    expect(await body(r2)).toEqual(SAMPLE);
    expect(upstreamCalls).toHaveLength(1);
    expect(r2.headers.get('Server-Timing')).toMatch(/total;dur=/);
  });

  test('边缘 Cache API：成功结果写入 caches.default；内存没有时从那里取（HIT，不打上游）', async () => {
    const store = new Map<string, string>();
    g.caches = {
      default: {
        match: async (req: Request) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
        put: async (req: Request, res: Response) => { store.set(req.url, await res.text()); },
      },
    };
    try {
      const q = uq();
      await search(q);
      expect(store.size).toBe(1);
      const [k, v] = [...store.entries()][0];
      expect(k).not.toContain(TOKEN);
      expect(JSON.parse(v)).toMatchObject({ body: JSON.stringify(SAMPLE) });

      // 别的 isolate 写进边缘缓存的条目（本 isolate 内存里没有）
      const q2 = uq();
      const key = '/v1/search|' + new URLSearchParams({ q: q2, mode: 'plain', group: 'book', limit: '10', per_book: '3' }).toString();
      const cached = { ...SAMPLE, query: { ...SAMPLE.query, q: q2 } };
      store.set(`https://fulltext-cache.invalid/v2?${encodeURIComponent(key)}`, JSON.stringify({ t: Date.now(), body: JSON.stringify(cached) }));
      const res = await search(q2);
      expect(res.headers.get('X-Fulltext-Cache')).toBe('HIT');
      expect(await body(res)).toEqual(cached);
      expect(upstreamCalls).toHaveLength(1);
    } finally {
      delete g.caches;
    }
  });

  test('上游 4xx/5xx 带 JSON：状态码透传、错误摊平成 { error: code, message }，不缓存，Retry-After 透传', async () => {
    upstreamImpl = async () => new Response(JSON.stringify({ error: { code: 'busy', message: '排队已满' } }), { status: 503, headers: { 'Retry-After': '3' } });
    const q = uq();
    const res = await search(q);
    expect(res.status).toBe(503);
    expect(await body(res)).toEqual({ error: 'busy', message: '排队已满' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('3');
    upstreamImpl = async () => new Response(JSON.stringify({ error: 'bad_query', message: 'x' }), { status: 400 });
    const r2 = await search(q);
    expect(r2.status).toBe(400);
    expect(upstreamCalls).toHaveLength(3); // busy 重试了一次（2 次）＋ 400 不重试（1 次）
  });

  test('上游 503 busy：边缘重试一次，第二次成功则回 200', async () => {
    let n = 0;
    upstreamImpl = async () => (++n === 1 ? new Response(JSON.stringify({ error: { code: 'busy', message: 'x' } }), { status: 503 }) : ok());
    const res = await search(uq());
    expect(res.status).toBe(200);
    expect(upstreamCalls).toHaveLength(2);
  });

  test('上游 504 timeout（复核超预算）：重试一次，第二次命中后台缓存回 200', async () => {
    let n = 0;
    upstreamImpl = async () => (++n === 1 ? new Response(JSON.stringify({ error: { code: 'timeout', message: 'x' } }), { status: 504 }) : ok());
    const res = await search(uq());
    expect(res.status).toBe(200);
    expect(upstreamCalls).toHaveLength(2);
  });

  test('重试后仍失败：回最后一次的错误，带 X-Fulltext-Err 与 X-Fulltext-Retried；网络错不重试', async () => {
    upstreamImpl = async () => new Response(JSON.stringify({ error: { code: 'timeout', message: 'x' } }), { status: 504 });
    const res = await search(uq());
    expect(res.status).toBe(504);
    expect(res.headers.get('X-Fulltext-Err')).toBe('timeout');
    expect(res.headers.get('X-Fulltext-Retried')).toBe('timeout');
    expect(upstreamCalls).toHaveLength(2);
    upstreamCalls.length = 0;
    upstreamImpl = async () => { throw new TypeError('connect ECONNREFUSED'); };
    const r2 = await search(uq());
    expect(r2.status).toBe(503);
    expect(r2.headers.get('X-Fulltext-Err')).toBe('upstream');
    expect(upstreamCalls).toHaveLength(1);
  });

  test('fetch 的 404 not_found 是正常结果，照样透传', async () => {
    upstreamImpl = async () => new Response(JSON.stringify({ error: { code: 'not_found', message: '没有这一段' } }), { status: 404 });
    const res = await get(`op=fetch&id=${encodeURIComponent('guji:d59df01avcw0.default:999.0')}`);
    expect(res.status).toBe(404);
    expect((await body(res)).error).toBe('not_found');
  });

  test.each([401, 403, 404])('上游 %d（令牌／地址配错）→ 503 upstream', async (st) => {
    upstreamImpl = async () => new Response('not found', { status: st });
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await search();
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(await body(res)).toEqual({ error: 'upstream' });
  });

  test('网络错 → 503 upstream；不带源站地址', async () => {
    upstreamImpl = async () => { throw new TypeError(`connect ECONNREFUSED ${ORIGIN}`); };
    const res = await search();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'upstream' });
    expect(text).not.toContain('10.9.8.7');
  });

  test('超时（10 秒）→ 504 timeout', async () => {
    jest.useFakeTimers({ doNotFake: ['performance', 'queueMicrotask', 'nextTick', 'setImmediate', 'Date'] });
    upstreamImpl = (url) => new Promise((_, reject) => {
      void url;
      // 等 abort
      const sig = (g.fetch as jest.Mock).mock.calls.at(-1)[1].signal as AbortSignal;
      sig.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const p = search();
    await jest.advanceTimersByTimeAsync(10001);
    const res = await p;
    expect(res.status).toBe(504);
    expect(await body(res)).toEqual({ error: 'timeout' });
  });

  test('上游失败留一行 fulltext-log：类型、状态、耗时、查询长度；不含查询词与源站地址', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      upstreamImpl = async () => new Response(JSON.stringify({ error: { code: 'timeout', message: 'x' } }), { status: 504 });
      await search(uq());
      upstreamImpl = async () => { throw new TypeError(`connect ECONNREFUSED ${ORIGIN}`); };
      await search(uq());
      const lines = err.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('fulltext-log '));
      // 504 timeout 会重试一次：2 行 upstream_error ＋ 1 行 retry_failed；网络错不重试：1 行
      expect(lines).toHaveLength(4);
      const [a, , r, b] = lines.map((l) => JSON.parse(l.slice('fulltext-log '.length)));
      expect(r).toMatchObject({ status: 504, kind: 'retry_failed', err: 'timeout' });
      expect(a).toMatchObject({ path: '/v1/search', status: 504, kind: 'upstream_error', up: 504, err: 'timeout' });
      expect(typeof a.ms).toBe('number');
      expect(b).toMatchObject({ status: 503, kind: 'network' });
      expect(lines.join('\n')).not.toContain('10.9.8.7');
    } finally {
      err.mockRestore();
    }
  });

  test('上游 200 但不是 JSON → 503 upstream', async () => {
    upstreamImpl = async () => new Response('<html>', { status: 200 });
    const res = await search();
    expect(res.status).toBe(503);
  });
});

describe('书名', () => {
  test('group 补 title／byline；书名表里没有的书（站内打不开）去掉但 total 保持引擎原值；titles.json 读一次后缓存', async () => {
    titlesBody = { d59df01avcw0: ['論語集解', '〔魏〕何晏 集解'] };
    upstreamImpl = async () => ok({ ...SAMPLE, total: { passages: 5, books: 2, capped: false }, groups: [{ book_id: 'd59df01avcw0', hit_count: 2, hits: [] }, { book_id: 'zzzzzzzz0000', hit_count: 3, hits: [] }] });
    const res = await search(uq());
    const b = await body(res);
    expect(b.groups).toHaveLength(1);
    expect(b.groups[0]).toMatchObject({ title: '論語集解', byline: '〔魏〕何晏 集解' });
    expect(b.total).toEqual({ passages: 5, books: 2, capped: false });
    await search(uq());
    expect(titlesCalls).toBe(1);
  });

  test('平铺：书名表里没有的书的段去掉', async () => {
    titlesBody = { d59df01avcw0: ['論語集解'] };
    upstreamImpl = async () => ok({ ...SAMPLE, total: { passages: 2, books: 2, capped: false }, groups: undefined, hits: [{ id: 'a', book_id: 'd59df01avcw0' }, { id: 'b', book_id: 'zzzzzzzz0000' }] });
    const b = await body(await search(uq()));
    expect(b.hits.map((h: { id: string }) => h.id)).toEqual(['a']);
    expect(b.hits[0].title).toBe('論語集解');
    expect(b.total.passages).toBe(2);
    expect(b.total.books).toBe(2);
  });

  test('平铺：本页的段全去掉时 total 仍是引擎原值', async () => {
    titlesBody = { d59df01avcw0: ['論語集解'] };
    upstreamImpl = async () => ok({ ...SAMPLE, total: { passages: 1, books: 1, capped: false }, groups: undefined, hits: [{ id: 'b', book_id: 'zzzzzzzz0000' }] });
    const b = await body(await search(uq()));
    expect(b.hits).toEqual([]);
    expect(b.total).toEqual({ passages: 1, books: 1, capped: false });
  });

  test('已并入别的条目的旧 id：保留结果、用终点书名，阅读页链接换成终点 id（章号与 ?ft= 保留）', async () => {
    titlesBody = { d59fxyb2vb40: ['大明度經'], d59f2q2lot8h: ['大明度經', '', 'd59fxyb2vb40'] };
    upstreamImpl = async () => ok({ ...SAMPLE, total: { passages: 1, books: 1, capped: false },
      groups: [{ book_id: 'd59f2q2lot8h', hit_count: 1, hits: [{ id: 'x', book_id: 'd59f2q2lot8h', url: 'https://site.example/read/d59f2q2lot8h/003?ft=003%3A1-3&ftq=%E5%BA%A6' }] }] });
    const b = await body(await search(uq()));
    expect(b.groups[0]).toMatchObject({ book_id: 'd59f2q2lot8h', title: '大明度經' });
    expect(b.groups[0].byline).toBeUndefined();
    expect(b.groups[0].hits[0].url).toBe('https://site.example/read/d59fxyb2vb40/003?ft=003%3A1-3&ftq=%E5%BA%A6');
    expect(b.total).toEqual({ passages: 1, books: 1, capped: false });
  });

  test('titles.json 读不到：照样出结果，只是没有书名', async () => {
    titlesBody = null; // titles.json 404
    const res = await search(uq());
    expect(res.status).toBe(200);
    expect((await body(res)).groups[0].title).toBeUndefined();
  });
});

describe('限流', () => {
  test('同一 IP 每分钟 30 次，第 31 次 429 + Retry-After；换 IP 不受影响', async () => {
    jest.useFakeTimers({ doNotFake: ['performance', 'queueMicrotask', 'nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2026-10-19T10:00:05-07:00'));
    const q = uq();
    for (let i = 0; i < 30; i++) expect((await search(q)).status).toBe(200);
    const res = await search(q);
    expect(res.status).toBe(429);
    expect(await body(res)).toEqual({ error: 'rate_limited' });
    expect(Number(res.headers.get('Retry-After'))).toBe(55);
    ip = '198.51.100.1';
    expect((await search(q)).status).toBe(200);
    // 下一分钟恢复
    ip = `203.0.113.${ipSeq}`;
    jest.setSystemTime(new Date('2026-10-19T10:01:00-07:00'));
    expect((await search(q)).status).toBe(200);
  });

  test('status 不计入限流', async () => {
    for (let i = 0; i < 40; i++) await get('op=status');
    expect((await search()).status).toBe(200);
  });
});
