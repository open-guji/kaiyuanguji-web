/** @jest-environment jsdom */
import { applyUiLocale } from '../ui-locale';

// 真实的 toSimplified 要加载 opencc 与异体字表；这里只换成一个会改字的替身，测的是 DOM 行为
jest.mock('@/lib/server/simplify', () => ({
    toSimplified: (t: string) => t.replace(/漢/g, '汉').replace(/設/g, '设').replace(/後/g, '后'),
}));

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('applyUiLocale', () => {
    it('简体：转固定文本与 placeholder，跳过 data-no-convert 和单字；回繁体还原', async () => {
        document.body.innerHTML = '<main id="m"><h1>漢字設置</h1><button>後</button><p data-no-convert>漢字設置</p><input placeholder="漢字設置"></main>';
        const root = document.getElementById('m')!;
        const stop = applyUiLocale(root, 'zh-Hans');
        await flush();
        expect(root.querySelector('h1')!.textContent).toBe('汉字设置');
        expect(root.querySelector('button')!.textContent).toBe('後');
        expect(root.querySelector('p')!.textContent).toBe('漢字設置');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('汉字设置');
        // 之后新增的节点也转
        const h2 = document.createElement('h2');
        h2.textContent = '漢字設置';
        root.appendChild(h2);
        await flush();
        expect(h2.textContent).toBe('汉字设置');
        stop();
        expect(root.querySelector('h1')!.textContent).toBe('漢字設置');
        expect(h2.textContent).toBe('漢字設置');
    });

    it('繁体：什么也不做（源文本就是繁体）', async () => {
        document.body.innerHTML = '<main id="m"><h1>漢字設置</h1></main>';
        const root = document.getElementById('m')!;
        applyUiLocale(root, 'zh-Hant')();
        await flush();
        expect(root.textContent).toBe('漢字設置');
    });
});
