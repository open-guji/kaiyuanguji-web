/**
 * 读者行为信标（网站日志方案 P1）：页面访问按「页面类型 + 书册 ID」攒批，页面隐藏时一次 sendBeacon
 * 发给中心库 Cloudflare Worker（EV_URL，如 https://data.open-guji.com/v1/web/ev），**不经过 EdgeOne 函数**
 * （云函数额度 11-30 用尽过，不能再多算调用）。
 *
 * 只记：页面类型（kind）、条目／书册 ID（id，仅 item／read）。不记查询词、完整 URL、查询串、IP、cookie。
 * 国家、爬虫标记由 Worker 按请求头判断。
 *
 * 闸：没配 NEXT_PUBLIC_EV_URL 不发；沿用 analytics.shouldTrack（自动化浏览器、/admin、/join、DNT／GPC 不发）。
 * 全程静默：失败、被拦截都不影响页面。国内到 Cloudflare 约 83% 可达（Globalping 实测 12-07，30 个探针 25 个通），
 * 所以这是趋势数据，不是账；与百度统计互相印证。
 */
import { shouldTrack } from './analytics';

export const EV_URL = process.env.NEXT_PUBLIC_EV_URL || '';
const MAX_BUFFER = 50;

export interface PvEvent { k: string; id?: string }

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

/** 路径 → 事件（不含查询串）。不认识的路径归 other，不带 id。 */
export function classifyPath(pathname: string): PvEvent {
  const seg = pathname.split('/').filter(Boolean);
  const [a, b] = seg;
  if (!a) return { k: 'home' };
  if ((a === 'item' || a === 'read') && b && ID_RE.test(b)) return { k: a, id: b };
  if (['search', 'book-index', 'about', 'account', 'catalog', 'proofing', 'privacy', 'contact', 'roadmap'].includes(a)) return { k: a };
  return { k: 'other' };
}

let buf: PvEvent[] = [];

export function recordPageView(pathname: string, nav: Navigator): void {
  if (!EV_URL || !shouldTrack(pathname, nav)) return;
  if (buf.length < MAX_BUFFER) buf.push(classifyPath(pathname));
}

/** 非页面访问的事件（如 submit_fail，id 是动作名）：只进同一个缓冲，不增加请求；闸同 recordPageView */
export function recordEvent(k: string, id?: string): void {
  if (!EV_URL || typeof window === 'undefined' || !shouldTrack(window.location.pathname, navigator)) return;
  if (buf.length < MAX_BUFFER) buf.push(id && ID_RE.test(id) ? { k, id } : { k });
}

export function flush(nav: Navigator, url = EV_URL): void {
  if (!url || !buf.length) return;
  const events = buf;
  buf = [];
  try {
    // text/plain：简单请求，不触发 CORS 预检（sendBeacon 带 JSON 类型会预检）
    const body = new Blob([JSON.stringify({ events })], { type: 'text/plain;charset=UTF-8' });
    nav.sendBeacon?.(url, body);
  } catch { /* 静默 */ }
}

export function _resetForTest(): void { buf = []; }
export function _bufferForTest(): PvEvent[] { return buf; }
