// 轻量前端错误上报：POST 到 EdgeOne 边缘函数 /api/track-error
// （见 edge-functions/api/track-error.js）。不依赖任何第三方 SDK。
//
// 设计要点：
//   - SSR/build 安全：无 window 时 no-op。
//   - 客户端节流去重：同一指纹本会话只报一次 + 每页上限，防异常风暴刷爆 KV。
//   - sendBeacon 优先（页面卸载也能送达），降级 fetch(keepalive)；失败一律静默——
//     监控本身绝不能产生噪音或影响主流程。

import { isAnalyticsUrl } from './analytics';

const ENDPOINT = '/api/track-error';
const MAX_PER_PAGE = 20;

export type ErrorKind = 'js' | 'unhandledrejection' | 'fetch' | 'resource' | 'react';

export interface ErrorPayload {
  kind: ErrorKind;
  message: string;
  stack?: string;
  source?: string; // file:line:col（JS 错误）
  resource?: string; // fetch 失败的资源 id/url
  status?: number; // http status
}

// 数据版本（commit），由 cos-storage.resolveCosVersion 解析后回填，附在每条上报里，
// 便于把错误归因到具体的数据/构建版本。
let release = '';
export function setRelease(v: string): void {
  if (v) release = v;
}

// DBG：网站代码版本（构建时由 next.config.ts 注入的 commit）。与上面的数据版本分开报，
// 查看页／监控汇总据此区分「错误出在哪一版代码、哪一版数据」。release 字段保留作兼容。
const WEB_VERSION = (process.env.NEXT_PUBLIC_WEB_COMMIT || '').slice(0, 40);

const seen = new Set<string>();
let sentCount = 0;

/**
 * EdgeOne 用 567 表示「这个访问者被安全规则拦了」。拦了之后本页取数、字体、图片都会接着失败，
 * 这些不是本站缺陷，上报了也没法修，而每一条都要调一次边缘函数：2026-12-28 一个被数据站拦掉的爬虫
 * 直连旧域名，14 小时打了约 1.8 万次 /api/track-error，函数 CPU 超出套餐。见过一次 567，本页就不再报取数类错误。
 */
let edgeBlocked = false;
export function noteFetchStatus(status: number): void {
  if (status === 567) edgeBlocked = true;
}

function fingerprint(p: ErrorPayload): string {
  return [p.kind, p.message, p.source || p.resource || '', p.status ?? ''].join('|');
}

/**
 * 自动化浏览器不上报。
 *
 * 2026-09-14 从生产错误日志倒查出来：138 条 `entry 不存在 (404)` 里有 90 条
 * （65%）是我们自己的测试打的——
 *   · 60 条来自 e2e 用例「不存在的 ID 给出友好提示而非白屏」，它**有意**访问
 *     `?id=nonexistent000`，每次部署跑一遍；那条 404 是用例的预期结果，不是缺陷；
 *   · 30 条来自 perf-prod 夜跑，场景 ID 早已失效（另见 perf/smoke.ts 的说明）。
 * 结果是错误日志里堆着一大片「已知且无害」的记录，真实读者撞上的问题被埋在里面，
 * 而 /toolkit/errors 默认又勾着「隐藏 404」——两头一夹，谁也没看见。
 *
 * 测试自己制造的错误混进真实读者的错误里，等于给监控注水。CI 那边有 pageerror
 * 断言兜底，不靠这条上报链路，所以这里直接不发。
 * （Playwright / Selenium 下 navigator.webdriver === true，已实测。）
 */
export const BOT_UA_RE = /bot\b|bot\/|spider|crawl|slurp|headless|webindexer|externalagent|facebookexternalhit|bytespider|gptbot|claudebot|perplexity|python-requests|curl\/|wget\//i;

function isAutomated(): boolean {
  try {
    if (BOT_UA_RE.test(navigator.userAgent || '')) return true; // 搜索/AI 爬虫会执行 JS 并上报，12-09 占资源类错误大头
    return navigator.webdriver === true;
  } catch {
    return false;
  }
}

/**
 * 浏览器扩展注入的资源不进监控。
 *
 * 2026-09-14 生产错误日志里 10 条 chrome-extension://.../search.png，
 * 本站无关。后两条 hathitrust/archive.org 属于站外资源失效，也非前端缺陷，
 * 但站外链接无法在上报侧区分，暂不一并过滤；扩展 scheme 可确定地过滤。
 * 与 isAutomated 同一位置拦截，避免真缺陷被噪音淹没。
 * 扩展注入的 JS 错误会把 chrome-extension:// 落在 source（event.filename）里，
 * 故同时检查 resource 与 source。
 */
function isExtensionUrl(value?: string): boolean {
  if (!value) return false;
  return /^(chrome-extension|moz-extension|safari-extension|ms-browser-extension):\/\//.test(value);
}

/**
 * 16 噪音类：无信息量或扩展/广告注入的 JS 异常，不进监控。
 * - Script error. / 空 message：跨域屏蔽，拿不到详情
 * - 广告注入：本站无广告，扩展注入的超时
 * 注意：signal is aborted without reason 不在此过滤——本站 meili-storage 用 AbortController 超时，
 * 若漏到全局是真缺陷（见 meili-storage.ts），不应静默丢弃
 */
function isNoiseJsMessage(message: string, stack?: string): boolean {
  const m = message.trim();
  if (m === '' || m === 'Script error.' || m === 'Script error') return true;
  if (m === 'Uncaught' || m === 'Uncaught ') return true;
  if (m.includes('The ad loading process exceeded the timeout')) return true;
  // 扩展栈：仅当首帧来自扩展才过滤，避免本站真错误被扩展帧夹带而误丢
  if (stack) {
    const lines = stack.split('\n');
    const firstFrame = lines.find((l) => l.trim().startsWith('at ')) || lines[0] || '';
    if (/(chrome|moz|safari|ms-browser)-extension:\/\//.test(firstFrame)) return true;
  }
  return false;
}

export function reportError(payload: ErrorPayload): void {
  if (typeof window === 'undefined') return; // SSR / build：no-op
  if (isAutomated()) return;                 // e2e / perf 的自造错误不进生产监控
  if (!payload || !payload.message) return;
  if (isExtensionUrl(payload.resource) || isExtensionUrl(payload.source)) return; // 15 丙类 + 扩展 JS
  // 统计脚本被广告拦截器挡掉是常态，不是本站缺陷（G-24）
  if (isAnalyticsUrl(payload.resource) || isAnalyticsUrl(payload.source)) return;
  if (payload.kind === 'js' || payload.kind === 'unhandledrejection') {
    if (isNoiseJsMessage(payload.message, payload.stack)) return; // 16 噪音
  }
  if (payload.status !== undefined) noteFetchStatus(payload.status);
  if (edgeBlocked && (payload.kind === 'fetch' || payload.kind === 'resource')) return;
  if (sentCount >= MAX_PER_PAGE) return;

  const fp = fingerprint(payload);
  if (seen.has(fp)) return;
  seen.add(fp);
  sentCount += 1;

  const body = JSON.stringify({
    ...payload,
    message: String(payload.message).slice(0, 1000),
    stack: payload.stack ? String(payload.stack).slice(0, 4000) : undefined,
    pageUrl: window.location.href,
    release,
    web: WEB_VERSION,
    data: release,
  });

  try {
    // sendBeacon 优先：不阻塞、页面卸载/跳转时也能送达
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(ENDPOINT, blob)) return;
    }
    // 降级：keepalive 让卸载阶段仍尝试发送；失败静默
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* 监控不能影响主流程 */
  }
}
