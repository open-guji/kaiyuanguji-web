/**
 * 真实读者的页面体验指标（RUM，12-21 性能监控方案）：LCP、INP、CLS、TTFB、FCP。
 *
 * 用 web-vitals 取数（按需加载，不进首屏包），并进 ev-beacon 的信标，页面隐藏时和 PV 一起一次发给中心库，
 * 不新增请求、不经 EdgeOne 函数。中心库按「页面类型 × 国家 × 手机/桌面 × 好/待改进/差」累加，读侧估 p75。
 *
 * 口径：只量「整页加载」。站内跳转（客户端路由）不重量，所以页面类型取落地页（加载时的路径）；
 * 同一次整页加载里后续跳转产生的 INP／CLS 也算在落地页头上。
 * 隐私与闸同 ev-beacon：不带 URL、查询串、ID；自动化浏览器、/admin、DNT／GPC 不量。
 */
import { shouldTrack } from './analytics';
import { EV_URL, classifyPath, installFlushOnHide, recordVital } from './ev-beacon';

let started = false;

/** web-vitals 的值 → 信标里的整数：时间指标取整毫秒，CLS（无单位）乘 1000 取整 */
export function toWire(name: string, value: number): number {
  return Math.round(name === 'CLS' ? value * 1000 : value);
}

export function deviceOf(width: number): 'm' | 'd' {
  return width < 768 ? 'm' : 'd';
}

type Vital = { name: string; value: number };

/**
 * TTFB 只在同一页的 FCP 出现之后才上报。web-vitals 在页面一加载完就给 TTFB，但 FCP/LCP 要页面真的渲染出来才有：
 * 12-22 发现新加坡一批「只有 TTFB、没有任何渲染指标」的加载占了 99% 的 TTFB 样本（不渲染的抓取、预取或后台页），
 * 它们会把 TTFB 的「好」占比拉成假数。要求先有 FCP，等于只算真正渲染过的页面，也与其他指标口径一致。
 */
export function gateTtfb(report: (m: Vital) => void): { onTTFB: (m: Vital) => void; onFCP: (m: Vital) => void } {
  let ttfb: Vital | null = null;
  let rendered = false;
  return {
    onTTFB(m) { if (rendered) report(m); else ttfb = m; },
    onFCP(m) { rendered = true; report(m); if (ttfb) { report(ttfb); ttfb = null; } },
  };
}

export function startVitals(pathname: string, nav: Navigator): void {
  if (started || !EV_URL || typeof window === 'undefined' || !shouldTrack(pathname, nav)) return;
  started = true;
  const page = classifyPath(pathname).k;
  const d = deviceOf(window.innerWidth);
  import('web-vitals')
    .then((wv) => {
      const report = (m: { name: string; value: number }) => {
        if (m.name === 'INP' && m.value <= 0) return; // 没有交互时的 0 不是「很快」，不进分布
        recordVital({ k: 'vital', m: m.name.toLowerCase(), v: toWire(m.name, m.value), p: page, d });
      };
      const g = gateTtfb(report);
      wv.onTTFB(g.onTTFB);
      wv.onFCP(g.onFCP);
      wv.onLCP(report);
      wv.onINP(report);
      wv.onCLS(report);
      // 重新装「隐藏时发信标」的监听器，排到 web-vitals 自己的监听器之后
      installFlushOnHide(nav);
    })
    .catch(() => { /* 静默：监控不能影响页面 */ });
}

export function _resetForTest(): void { started = false; }
