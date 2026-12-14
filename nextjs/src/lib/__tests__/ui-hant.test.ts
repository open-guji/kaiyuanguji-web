/** @jest-environment jsdom */
import { applyUiLocale } from '../ui-hant';

jest.mock('opencc-js/cn2t', () => ({
    Converter: () => (t: string) => t.replace(/汉/g, '漢').replace(/设/g, '設').replace(/后/g, '後'),
}), { virtual: true });

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('applyUiLocale', () => {
    it('繁体：转界面文字与 placeholder，跳过 data-no-convert 和单字；回简体还原', async () => {
        document.body.innerHTML = '<main id="m"><h1>汉字设置</h1><button>后</button><p data-no-convert>汉字设置</p><input placeholder="汉字设置"></main>';
        const root = document.getElementById('m')!;
        const stop = applyUiLocale(root, 'zh-Hant');
        await flush();
        expect(root.querySelector('h1')!.textContent).toBe('漢字設置');
        expect(root.querySelector('button')!.textContent).toBe('后');
        expect(root.querySelector('p')!.textContent).toBe('汉字设置');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('漢字設置');
        // 之后新增的节点也转
        const h2 = document.createElement('h2');
        h2.textContent = '汉字设置';
        root.appendChild(h2);
        await flush();
        expect(h2.textContent).toBe('漢字設置');
        stop();
        expect(root.querySelector('h1')!.textContent).toBe('汉字设置');
        expect(h2.textContent).toBe('汉字设置');
    });

    it('简体：什么也不做', async () => {
        document.body.innerHTML = '<main id="m"><h1>汉字设置</h1></main>';
        const root = document.getElementById('m')!;
        applyUiLocale(root, 'zh-Hans')();
        await flush();
        expect(root.textContent).toBe('汉字设置');
    });
});
