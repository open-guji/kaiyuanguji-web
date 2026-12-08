/**
 * @jest-environment jsdom
 */
jest.mock('book-index-ui', () => ({ setImageSourceResolver: jest.fn() }));
import { COMMONS_PREF_KEY, explicitPreference, preferCommons, probeCommons, resetCommonsProbe, commonsImageUrl, parseWarpUrl } from '../commons-warp';
import { canvasesToImages } from '../facsimile';

const M = [1.11875, 0, 0, 0, 1.11875, 0, 0, 0, 1];
const COMMONS = { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/24/x.djvu/page2-3840px-x.djvu.jpg', width: 3840, height: 5421, matrix: M, attribution: '清華大學圖書館藏，Wikimedia Commons' };
const COS = { url: 'https://data.openguji.com/iiif/995ejelvk0/001/srcbw/p0002/full/3840,/0/default.webp', width: 3840, height: 5421, matrix: M };

describe('Commons 图源：探测而不是按时区', () => {
    beforeEach(() => { window.localStorage.clear(); resetCommonsProbe(); window.history.replaceState(null, '', '/'); });

    it('没有明确偏好时交给探测', () => {
        expect(explicitPreference()).toBeNull();
    });

    it('?img=own／commons 优先并存下来', () => {
        window.history.replaceState(null, '', '/?img=own');
        expect(explicitPreference()).toBe(false);
        expect(window.localStorage.getItem(COMMONS_PREF_KEY)).toBe('own');
        window.history.replaceState(null, '', '/');
        expect(explicitPreference()).toBe(false);
    });

    it('探测：通就是 true，加载器抛错算不通，地址带日期参数', async () => {
        const seen: string[] = [];
        expect(await probeCommons(async (u) => { seen.push(u); return true; })).toBe(true);
        expect(seen[0]).toMatch(/^https:\/\/upload\.wikimedia\.org\/.+\?og=\d{4}-\d{2}-\d{2}$/);
        expect(await probeCommons(async () => { throw new Error('blocked'); })).toBe(false);
    });

    it('6 小时内用缓存的探测结果，不再探', async () => {
        window.localStorage.setItem('og_commons_probe', JSON.stringify({ ok: false, t: Date.now() }));
        expect(await preferCommons()).toBe(false);
        window.localStorage.setItem('og_commons_probe', JSON.stringify({ ok: true, t: Date.now() }));
        expect(await preferCommons()).toBe(true);
    });
});

describe('canvasesToImages：Commons 页退 COS 整页', () => {
    const canvas = {
        id: 'https://data.openguji.com/iiif/995ejelvk0/canvas/001/0001', width: 4296, height: 6065, 'bim:commons': COMMONS, 'bim:cos': COS,
        items: [{ items: [{ body: { items: [{ id: 'https://data.openguji.com/iiif/995ejelvk0/001/0001/full/1200,/0/default.webp' }] } }] }],
    };
    it('读 Commons 时 fb 是 COS 整页的摆正地址；alt 用 manifest 带的出处', () => {
        const [img] = canvasesToImages([canvas as any], { commons: true });
        const spec = parseWarpUrl(img.url)!;
        expect(spec.src).toBe(COMMONS.url);
        const fb = parseWarpUrl(spec.fb)!;
        expect(fb.src).toBe(COS.url);
        expect(fb.fb).toContain('/001/0001/full/4296,/');
        expect((img as any).alt).toBe(COMMONS.attribution);
    });
    it('不读 Commons 时直接读 COS 整页', () => {
        const [img] = canvasesToImages([canvas as any], { commons: false });
        expect(img.url).toBe(commonsImageUrl(COS, 4296, 6065, 'https://data.openguji.com/iiif/995ejelvk0/001/0001/full/4296,/0/default.webp'));
    });
});

describe('canvasesToImages：主图改指 COS 黑白整页（旧本站档已删）', () => {
    const COS16 = { ...COS, url: COS.url.replace('3840,', '1600,'), width: 1600, height: 2259, matrix: [2.685, 0, 0, 0, 2.685, 0, 0, 0, 1] };
    it('单页书：Image 主图，页序退 canvas id 尾段，回退用主图本身', () => {
        const c = { id: 'https://data.openguji.com/iiif/995ejelvk0/canvas/001/0002', width: 4296, height: 6065, 'bim:cos': COS16,
            items: [{ items: [{ body: { items: [{ id: COS16.url, width: 1600, height: 2259 }] } }] }] };
        const [img] = canvasesToImages([c as any], { commons: false });
        expect(img.seq).toBe('0002');
        expect((img as any).pageNo).toBe(2);
        expect(img.url).toBe(commonsImageUrl(COS16, 4296, 6065, COS16.url));
    });
    it('合扫页：SpecificResource 主图，页序与拆页字母取 bim:leaf', () => {
        const c = { id: 'https://data.openguji.com/iiif/988g3f0wsu/canvas/19/0001', width: 1700, height: 2500, 'bim:cos': COS16, 'bim:leaf': { leaf: 39, part: 'a' },
            items: [{ items: [{ body: { items: [{ type: 'SpecificResource', source: { id: COS16.url }, selector: { type: 'FragmentSelector', value: 'xywh=0,0,800,1100' } }] } }] }] };
        const [img] = canvasesToImages([c as any], { commons: false });
        expect(img.label).toBe('第 39a 頁');
        expect((img as any).pageNo).toBeUndefined();
        expect(img.seq).toBe('0001');
    });
});
