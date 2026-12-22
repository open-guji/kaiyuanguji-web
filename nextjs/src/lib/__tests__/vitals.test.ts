/**
 * @jest-environment jsdom
 */
const nav = (over: Record<string, unknown> = {}) =>
  ({ webdriver: false, doNotTrack: null, sendBeacon: jest.fn(() => true), ...over }) as unknown as Navigator;

async function load(url: string) {
  jest.resetModules();
  process.env.NEXT_PUBLIC_EV_URL = url;
  const vitals = await import('../vitals');
  const ev = await import('../ev-beacon');
  return { vitals, ev };
}

describe('toWire / deviceOf', () => {
  it('时间指标取整，CLS 乘 1000 取整；768 以下算手机', async () => {
    const { vitals } = await load('https://w/ev');
    expect(vitals.toWire('LCP', 2345.6)).toBe(2346);
    expect(vitals.toWire('CLS', 0.5421)).toBe(542);
    expect(vitals.deviceOf(390)).toBe('m');
    expect(vitals.deviceOf(1440)).toBe('d');
  });
});

describe('startVitals 的闸', () => {
  it('没配地址、自动化浏览器、DNT、/admin 都不启动（不加载 web-vitals）', async () => {
    const off = await load('');
    off.vitals.startVitals('/', nav());
    const on = await load('https://w/ev');
    for (const [p, over] of [['/', { webdriver: true }], ['/', { doNotTrack: '1' }], ['/admin/x', {}]] as const) {
      on.vitals._resetForTest();
      on.vitals.startVitals(p, nav(over));
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(on.ev._bufferForTest()).toHaveLength(0);
  });
});

describe('gateTtfb', () => {
  it('没有 FCP 就不报 TTFB；有了 FCP 一并补报；FCP 之后的 TTFB 直接报', async () => {
    const { vitals } = await load('https://w/ev');
    const out: string[] = [];
    const g = vitals.gateTtfb((m) => out.push(m.name));
    g.onTTFB({ name: 'TTFB', value: 500 });
    expect(out).toEqual([]);
    g.onFCP({ name: 'FCP', value: 900 });
    expect(out).toEqual(['FCP', 'TTFB']);
    g.onTTFB({ name: 'TTFB', value: 400 });
    expect(out).toEqual(['FCP', 'TTFB', 'TTFB']);
  });
});
