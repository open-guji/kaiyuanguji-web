import { render } from '@testing-library/react';
import ErrorMonitor, { isStaleBuildModuleError } from '../ErrorMonitor';
import * as report from '../../../lib/error-report';

jest.mock('../../../lib/error-report', () => ({
    reportError: jest.fn(),
}));

describe('ErrorMonitor chunk reload (15 甲类)', () => {
    const reloadMock = jest.fn();
    let originalReload: () => void;

    beforeEach(() => {
        jest.clearAllMocks();
        sessionStorage.clear();
        // jsdom 的 location.reload 不可直接 mock，改用 getter
        originalReload = window.location.reload;
        Object.defineProperty(window, 'location', {
            value: { ...window.location, reload: reloadMock },
            writable: true,
        });
    });

    afterEach(() => {
        Object.defineProperty(window, 'location', {
            value: { ...window.location, reload: originalReload },
            writable: true,
        });
    });

    it('chunk 资源 404 时触发一次 reload 并上报', () => {
        render(<ErrorMonitor />);
        const script = document.createElement('script');
        script.src = 'https://www.kaiyuanguji.com/_next/static/chunks/636-1d1a429932ba7508.js';
        const event = new Event('error', { bubbles: true }) as ErrorEvent;
        Object.defineProperty(event, 'target', { value: script, writable: false });
        window.dispatchEvent(event);
        expect(reloadMock).toHaveBeenCalledTimes(1);
        expect((report as unknown as { reportError: jest.Mock }).reportError).toHaveBeenCalledWith(
            expect.objectContaining({ resource: expect.stringContaining('/_next/static/') }),
        );
    });

    it('60 秒内第二次 chunk 失败不再 reload（防循环），60 秒后可再触发', () => {
        render(<ErrorMonitor />);
        sessionStorage.setItem('chunk-reload-attempted-at', String(Date.now()));
        const script = document.createElement('script');
        script.src = 'https://www.kaiyuanguji.com/_next/static/chunks/636-1d1a429932ba7508.js';
        const event = new Event('error', { bubbles: true }) as ErrorEvent;
        Object.defineProperty(event, 'target', { value: script, writable: false });
        window.dispatchEvent(event);
        expect(reloadMock).not.toHaveBeenCalled();
        // 60 秒后可再触发
        sessionStorage.setItem('chunk-reload-attempted-at', String(Date.now() - 61_000));
        const script2 = document.createElement('script');
        script2.src = 'https://www.kaiyuanguji.com/_next/static/chunks/636-1d1a429932ba7508.js';
        const event2 = new Event('error', { bubbles: true }) as ErrorEvent;
        Object.defineProperty(event2, 'target', { value: script2, writable: false });
        window.dispatchEvent(event2);
        expect(reloadMock).toHaveBeenCalledTimes(1);
    });

    it('非 chunk 图片失败不触发 reload', () => {
        render(<ErrorMonitor />);
        const img = document.createElement('img');
        // @ts-expect-error jsdom img src
        img.src = '/images/open-guji-logo.webp';
        const event = new Event('error', { bubbles: true }) as ErrorEvent;
        Object.defineProperty(event, 'target', { value: img, writable: false });
        window.dispatchEvent(event);
        expect(reloadMock).not.toHaveBeenCalled();
    });

    it('非 chunk 资源失败：HEAD 复核能取到就不上报，取不到才上报', async () => {
        const g = globalThis as unknown as { fetch: unknown };
        const orig = g.fetch;
        const fire = () => {
            const { unmount } = render(<ErrorMonitor />);
            const img = document.createElement('img');
            // @ts-expect-error jsdom img src
            img.src = 'https://www.openguji.com/images/logo-52.webp';
            const event = new Event('error', { bubbles: true }) as ErrorEvent;
            Object.defineProperty(event, 'target', { value: img, writable: false });
            window.dispatchEvent(event);
            unmount();
        };
        try {
            g.fetch = jest.fn().mockResolvedValue({ ok: true });
            fire();
            await new Promise((r) => setTimeout(r, 0));
            expect(report.reportError).not.toHaveBeenCalled();
            g.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 });
            fire();
            await new Promise((r) => setTimeout(r, 0));
            expect(report.reportError).toHaveBeenCalledTimes(1);
        } finally {
            g.fetch = orig;
        }
    });
});

describe('ErrorMonitor 构建错位（新运行时＋旧 chunk 模块）', () => {
    const MSG = "Cannot read properties of undefined (reading 'call')";
    const STACK = `TypeError: ${MSG}\n    at u (https://www.openguji.com/_next/static/chunks/webpack-edb2013ebd1872ba.js:1:146)`;
    const reloadMock = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        sessionStorage.clear();
        Object.defineProperty(window, 'location', { value: { ...window.location, reload: reloadMock }, writable: true });
    });

    it('只认栈在 webpack／_next/static 里的 reading call', () => {
        expect(isStaleBuildModuleError(MSG, STACK)).toBe(true);
        expect(isStaleBuildModuleError(MSG, 'at foo (https://www.openguji.com/app.js:1:1)')).toBe(false);
        expect(isStaleBuildModuleError(MSG, undefined)).toBe(false);
        expect(isStaleBuildModuleError("Cannot read properties of undefined (reading 'map')", STACK)).toBe(false);
    });

    it('unhandledrejection 命中时刷新一次，60 秒内再来不刷新', () => {
        render(<ErrorMonitor />);
        const fire = () => {
            const ev = new Event('unhandledrejection') as PromiseRejectionEvent;
            const err = new TypeError(MSG);
            err.stack = STACK;
            Object.defineProperty(ev, 'reason', { value: err });
            window.dispatchEvent(ev);
        };
        fire();
        expect(reloadMock).toHaveBeenCalledTimes(1);
        fire();
        expect(reloadMock).toHaveBeenCalledTimes(1);
    });

    it('普通业务 TypeError 不刷新', () => {
        render(<ErrorMonitor />);
        const ev = new Event('unhandledrejection') as PromiseRejectionEvent;
        const err = new TypeError(MSG);
        err.stack = `TypeError: ${MSG}\n    at x (https://www.openguji.com/other.js:1:1)`;
        Object.defineProperty(ev, 'reason', { value: err });
        window.dispatchEvent(ev);
        expect(reloadMock).not.toHaveBeenCalled();
    });
});
