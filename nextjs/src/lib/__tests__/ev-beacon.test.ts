/**
 * 读者行为信标：只记页面类型与条目 ID，闸与 analytics 同口径；没配地址不发。
 */
const nav = (over: Record<string, unknown> = {}) =>
  ({ webdriver: false, doNotTrack: null, sendBeacon: jest.fn(() => true), ...over }) as unknown as Navigator & { sendBeacon: jest.Mock };

async function load(url: string) {
  jest.resetModules();
  process.env.NEXT_PUBLIC_EV_URL = url;
  return import('../ev-beacon');
}

describe('classifyPath', () => {
  it('首页、条目、阅读页、已知页面、其他', async () => {
    const m = await load('https://w/ev');
    expect(m.classifyPath('/')).toEqual({ k: 'home' });
    expect(m.classifyPath('/item/d59df01avcw0')).toEqual({ k: 'item', id: 'd59df01avcw0' });
    expect(m.classifyPath('/read/d59df01avcw0/default/001')).toEqual({ k: 'read', id: 'd59df01avcw0' });
    expect(m.classifyPath('/search')).toEqual({ k: 'search' });
    expect(m.classifyPath('/x/secret-thing')).toEqual({ k: 'other' });
  });
  it('异常的 ID 不带出去', async () => {
    const m = await load('https://w/ev');
    expect(m.classifyPath('/item/a b<script>')).toEqual({ k: 'other' });
  });
});

describe('record + flush', () => {
  it('攒批一次发出，body 不含查询串，之后缓冲清空', async () => {
    const m = await load('https://w/ev');
    const n = nav();
    m.recordPageView('/read/abc', n);
    m.recordPageView('/search', n);
    m.flush(n);
    expect(n.sendBeacon).toHaveBeenCalledTimes(1);
    const [url, blob] = n.sendBeacon.mock.calls[0] as [string, Blob];
    expect(url).toBe('https://w/ev');
    expect(blob.type).toMatch(/^text\/plain/);
    m.flush(n);
    expect(n.sendBeacon).toHaveBeenCalledTimes(1);
  });
  it('没配地址、自动化浏览器、DNT、/admin 都不记', async () => {
    const off = await load('');
    const n0 = nav();
    off.recordPageView('/', n0);
    off.flush(n0);
    expect(n0.sendBeacon).not.toHaveBeenCalled();
    const m = await load('https://w/ev');
    for (const [p, over] of [['/', { webdriver: true }], ['/', { doNotTrack: '1' }], ['/admin/errors', {}]] as const) {
      m.recordPageView(p, nav(over));
    }
    expect(m._bufferForTest()).toHaveLength(0);
  });
  it('sendBeacon 抛错不影响', async () => {
    const m = await load('https://w/ev');
    const n = nav({ sendBeacon: () => { throw new Error('x'); } });
    m.recordPageView('/', n);
    expect(() => m.flush(n)).not.toThrow();
  });
});

describe('体验指标 vital', () => {
  it('随 PV 一起一次发出；坏值与没配地址不记', async () => {
    const m = await load('https://w/ev');
    const n = nav();
    m.recordPageView('/read/abc', n);
    m.recordVital({ k: 'vital', m: 'lcp', v: 2400, p: 'read', d: 'm' });
    m.recordVital({ k: 'vital', m: 'cls', v: NaN, p: 'read', d: 'm' });
    m.recordVital({ k: 'vital', m: 'inp', v: -1, p: 'read', d: 'm' });
    expect(m._bufferForTest()).toHaveLength(2);
    m.flush(n);
    expect(n.sendBeacon).toHaveBeenCalledTimes(1);
    const off = await load('');
    off.recordVital({ k: 'vital', m: 'lcp', v: 1, p: 'home', d: 'd' });
    expect(off._bufferForTest()).toHaveLength(0);
  });
});
