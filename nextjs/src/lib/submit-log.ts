/**
 * 提交失败的前端日志（网站日志方案 P1／P2／P3）。
 *
 * 为什么：读者点「提交」后若请求没到后端（断网、超时、EdgeOne 5xx、响应不是 JSON），后端日志里什么都没有，
 * 我们只能听读者口述。这里在**浏览器端**把失败记下来：
 *   - 发到 `/api/track-error`（kind=submit，同错误上报，保留 30 天）；
 *   - 发不出去（断网）就先存 localStorage（最多 20 条），网络恢复（online 事件）或下次打开页面再补发；
 *   - 每条失败有个 6 位事件码（E-xxxxxx），界面可以带在失败提示后面，读者截图我们就能直接对上；
 *   - 提交请求带 `X-Req-Id`（8 位十六进制），后端日志用同一个号，能判断「后端到底收没收到」；
 *   - 若配了 EV_URL，顺带往读者行为信标的缓冲里记一格 `submit_fail`（**不增加任何请求**，跟页面隐藏时那一次 sendBeacon 一起走），
 *     EdgeOne 整体不可达时这条还可能送到。
 *
 * 只记：动作、失败类型、HTTP 状态、耗时、重试次数、是否在线、网络类型、请求号、事件码。
 * 不记：反馈正文、联系方式、cookie、IP、aid、查询词。成功不记（慢于 3 秒的例外，由调用方用 logSlowSubmit）。
 * 全程静默：监控不能影响提交本身。
 */
import { recordEvent } from './ev-beacon';

const ENDPOINT = '/api/track-error';
const STORE_KEY = 'guji.submitlog';
const STORE_MAX = 20;
const SESSION_MAX = 10;
const DEDUPE_MS = 60_000;
export const SLOW_SUBMIT_MS = 3000;

export type SubmitAction = 'feedback' | 'cellreview' | 'cluster_vote' | 'join';
export type SubmitFailType = 'network' | 'timeout' | 'http_4xx' | 'http_5xx' | 'bad_json' | 'rejected' | 'slow';

export interface SubmitFail {
  action: SubmitAction;
  type: SubmitFailType;
  status?: number;
  ms?: number;
  retries?: number;
  req?: string;
}

interface Record_ { message: string; status?: number; meta: string; pageUrl: string; ts: number }

const WEB_VERSION = (process.env.NEXT_PUBLIC_WEB_COMMIT || '').slice(0, 40);

let sent = 0;
const recent = new Map<string, { at: number; code: string }>();

function hex(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

/** 8 位十六进制请求号，放 `X-Req-Id` 头；后端日志里同一个号 */
export function newReqId(): string {
  return hex(8);
}

/** 失败类型：按异常或 HTTP 状态归类 */
export function classifyFail(o: { status?: number; aborted?: boolean; threw?: boolean; badJson?: boolean }): SubmitFailType {
  if (o.aborted) return 'timeout';
  if (o.threw) return 'network';
  if (o.badJson) return 'bad_json';
  const s = o.status || 0;
  if (s >= 500) return 'http_5xx';
  if (s >= 400) return 'http_4xx';
  return 'rejected'; // 2xx 但后端说 success:false
}

function isAutomated(): boolean {
  try { return navigator.webdriver === true; } catch { return false; }
}

function connType(): string {
  try {
    const c = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
    return (c?.effectiveType || '').slice(0, 8);
  } catch { return ''; }
}

function readStore(): Record_[] {
  try {
    const a = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch { return []; }
}

function writeStore(list: Record_[]): void {
  try {
    if (list.length) localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-STORE_MAX)));
    else localStorage.removeItem(STORE_KEY);
  } catch { /* 存不了就算了 */ }
}

async function post(r: Record_): Promise<boolean> {
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'submit', message: r.message, status: r.status, meta: r.meta, pageUrl: r.pageUrl, web: WEB_VERSION }),
      keepalive: true,
    });
    return res.ok;
  } catch { return false; }
}

/** 发一条；发不出去就存起来等补发 */
async function sendOrStore(r: Record_): Promise<void> {
  if (!(await post(r))) writeStore([...readStore(), r]);
}

/** 补发之前没发出去的（页面加载、online 事件时调用）；一条条发，遇到失败就停，留着下次 */
export async function flushStoredSubmitLogs(): Promise<void> {
  const list = readStore();
  if (!list.length) return;
  writeStore([]);
  for (let i = 0; i < list.length; i++) {
    if (!(await post(list[i]))) { writeStore([...list.slice(i), ...readStore()]); return; }
  }
}

let listening = false;
/** 页面挂一次：加载时补发，恢复在线时补发 */
export function initSubmitLog(): void {
  if (typeof window === 'undefined' || listening) return;
  listening = true;
  void flushStoredSubmitLogs();
  window.addEventListener('online', () => { void flushStoredSubmitLogs(); });
}

/**
 * 记一次提交失败，返回事件码（E-xxxxxx，界面可放在失败提示后面）。不抛。
 * 限量：每页会话最多 10 条；同动作＋同类型＋同状态 1 分钟内不再新记，复用上一条的事件码。
 * 自动化浏览器（e2e／perf）不记，返回空串。
 */
export function logSubmitFailure(f: SubmitFail): string {
  try {
    if (typeof window === 'undefined' || isAutomated()) return '';
    const dk = [f.action, f.type, f.status ?? ''].join('|');
    const now = Date.now();
    const prev = recent.get(dk);
    if (prev && now - prev.at < DEDUPE_MS) return prev.code;
    const code = 'E-' + hex(6);
    if (sent >= SESSION_MAX) return code; // 超限：仍给码，但不上报
    sent += 1;
    recent.set(dk, { at: now, code });
    const meta = JSON.stringify({
      a: f.action, t: f.type, s: f.status, ms: f.ms, n: f.retries, req: f.req, code,
      on: navigator.onLine, net: connType() || undefined,
    });
    recordEvent('submit_fail', f.action);
    void sendOrStore({ message: `提交失败 ${f.action} ${f.type}`, status: f.status, meta, pageUrl: window.location.pathname, ts: now });
    return code;
  } catch { return ''; }
}

/** 失败提示后面追加事件码：`提交失败，请稍后再试（E-7f3a2c）`；没码原样返回 */
export function withCode(msg: string, code: string): string {
  return code ? `${msg}（${code}）` : msg;
}

export function _resetForTest(): void { sent = 0; recent.clear(); listening = false; }
