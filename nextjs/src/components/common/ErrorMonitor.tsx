'use client';

import { useEffect } from 'react';
import { reportError } from '@/lib/error-report';
import '@/lib/crawler-api-guard'; // 副作用：爬虫 UA 的浏览器里 /api/* 不出网（见该文件）

/**
 * 非 chunk 的资源失败（img/link）上报前先复核一次：用 HEAD 重新取这个资源，
 * 能取到（2xx）说明是这个浏览器本身不加载（爬虫/无图模式/拦截插件），不是资源坏了，不上报。
 * 12-09 前端错误页最大两类（logo-52.webp 2856 个 IP、章字体 .font.woff2 数百 IP）实测资源都是 200，
 * 全是这类。取不到／非 2xx（含跨域不让读）照旧上报。
 */
function reportResourceFailure(message: string, resource: string): void {
  const send = () => reportError({ kind: 'resource', message, resource });
  if (!/^https?:\/\//.test(resource) || typeof fetch !== 'function') {
    send();
    return;
  }
  try {
    fetch(resource, { method: 'HEAD', cache: 'no-store' })
      .then((r) => { if (!r.ok) send(); })
      .catch(send);
  } catch {
    send();
  }
}

/**
 * 构建版本错位的恢复：60 秒窗口内只整页刷新一次（sessionStorage 记时），防「刷新后仍错」的死循环，
 * 也不妨碍同一标签页后续再发版时再次恢复。刷新了返回 true；窗口内已刷新过或 sessionStorage 不可用返回 false。
 * `beforeReload` 在刷新前调用（用来上报）。
 */
function reloadOnceForStaleBuild(beforeReload: () => void): boolean {
  try {
    const key = 'chunk-reload-attempted-at';
    const last = Number(sessionStorage.getItem(key) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(key, String(Date.now()));
    beforeReload();
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * 「新运行时＋旧页面 chunk」的错位：webpack 运行时 `__webpack_require__` 取不到模块工厂，
 * 报 `TypeError: Cannot read properties of undefined (reading 'call')`，栈里是 webpack-*.js 或 /_next/static/ 下的 chunk。
 * 来源：停在旧版本的标签页（或边缘缓存里的旧 RSC 载荷）引用了已被新版换掉的 chunk 模块号。刷新即好。
 * 只认「消息是 reading 'call' 且栈在 webpack／_next/static 里」，普通业务代码的同类 TypeError 不误伤。
 */
export function isStaleBuildModuleError(message: string | undefined, stack: string | undefined): boolean {
  if (!message || !/Cannot read propert(y|ies) of undefined \(reading 'call'\)/.test(message)) return false;
  return !!stack && /webpack|\/_next\/static\//.test(stack);
}

/**
 * 全局前端错误监听：未捕获异常、未处理的 Promise rejection、资源加载失败。
 * 渲染 null，仅挂监听。上报走 @/lib/error-report（失败静默）。
 */
export default function ErrorMonitor() {
  useEffect(() => {
    function onError(event: ErrorEvent) {
      // 资源加载错误（<img>/<script>/<link> 等）：event.target 是元素而非 window。
      // 这类错误不冒泡，靠捕获阶段监听。
      const target = event.target;
      if (target instanceof HTMLElement) {
        const el = target as HTMLElement & { src?: string; href?: string };
        const resource = el.src || el.href || '';
        // 15 甲类：构建 chunk 失效（旧版本 chunk 被换掉，页面再加载时 404）。
        // Next.js 静态导出 + EdgeOne 不保留旧产物时，停留在旧页面的读者会撞上。
        // 此时自动刷新可恢复，但需防“刷新后仍 404”死循环，也要避免同一标签页后续发版无法再次恢复。
        // 策略：60 秒窗口内只刷新一次；路径限定为本站 origin + /_next/static/，不误伤第三方同名路径。
        const isChunk = resource.includes('/_next/static/');
        if (isChunk) {
          // 若页面有未保存改动（beforeunload 已挂），刷新会丢数据；此处仍刷新但先上报，
          // 取舍：静态展示页为主，校对/反馈页的未提交输入极少，刷新丢失成本 < 卡死成本
          if (reloadOnceForStaleBuild(() => reportError({
            kind: 'resource',
            message: `资源加载失败: ${el.tagName.toLowerCase()}（chunk 失效，已触发刷新）`,
            resource,
          }))) return;
        }
        reportResourceFailure(`资源加载失败: ${el.tagName.toLowerCase()}`, resource);
        return;
      }
      const jsStack = (event.error as Error | undefined)?.stack;
      if (isStaleBuildModuleError(event.message, jsStack)) {
        const msg = event.message;
        if (reloadOnceForStaleBuild(() => reportError({ kind: 'js', message: `${msg}（构建错位，已触发刷新）`, stack: jsStack }))) return;
      }
      reportError({
        kind: 'js',
        message: event.message || 'Unknown error',
        stack: (event.error as Error | undefined)?.stack,
        source: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined,
      });
    }

    function onRejection(event: PromiseRejectionEvent) {
      const reason = event.reason;
      const message =
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : reason && typeof reason === 'object' && 'message' in reason
              ? String((reason as { message: unknown }).message)
              : String(reason);
      const rejStack = reason instanceof Error ? reason.stack : undefined;
      if (isStaleBuildModuleError(message, rejStack)) {
        if (reloadOnceForStaleBuild(() => reportError({ kind: 'unhandledrejection', message: `${message}（构建错位，已触发刷新）`, stack: rejStack }))) return;
      }
      reportError({
        kind: 'unhandledrejection',
        message: message || 'Unhandled rejection',
        stack: reason instanceof Error ? reason.stack : undefined,
      });
    }

    window.addEventListener('error', onError, true); // 捕获阶段，才能拿到资源错误
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError, true);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  return null;
}
