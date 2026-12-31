import { act } from '@testing-library/react';
import { hydrateRoot, type Root } from 'react-dom/client';
import Footer from '../Footer';

/** 跨年：页面是旧年份时预渲染的，读者浏览器已经是新年份（2027 元旦北京读者每页报 React #418） */
describe('Footer 跨年水合', () => {
    afterEach(() => { jest.useRealTimers(); });

    it('页面写的是旧年份、浏览器已到新年份：水合不报错', async () => {
        const g = globalThis as { TextEncoder?: unknown; setImmediate?: unknown };
        g.TextEncoder ??= (await import('node:util')).TextEncoder;
        g.setImmediate ??= (fn: () => void) => setTimeout(fn, 0);
        // jsdom 下 react-dom/server 会解析到缺 MessageChannel 的浏览器版，和 ItemSummaryView.test 一样直接取 node 版
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { renderToString } = require('react-dom/server.node') as typeof import('react-dom/server');
        jest.useFakeTimers({ now: new Date(2026, 11, 31, 12) });
        const box = document.createElement('div');
        box.innerHTML = renderToString(<Footer />);
        expect(box.textContent).toContain('2026');

        jest.setSystemTime(new Date(2027, 0, 1, 12));
        const onRecoverableError = jest.fn();
        let root: Root | undefined;
        await act(async () => { root = hydrateRoot(box, <Footer />, { onRecoverableError }); });
        expect(onRecoverableError).not.toHaveBeenCalled();
        await act(async () => { root?.unmount(); });
    });
});
