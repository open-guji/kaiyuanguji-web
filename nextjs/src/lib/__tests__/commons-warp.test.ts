/**
 * @jest-environment node
 */
jest.mock('book-index-ui', () => ({ setImageSourceResolver: jest.fn() }));
import { pickGrid, affineOf, applyH, commonsImageUrl, invert3, parseWarpUrl, validCommons, warpTriangles } from '../commons-warp';
import { canvasesToImages, halfCommons } from '../facsimile';

// 页表 96mid1ogzk/05/r004 第 0001 页（右半叶）算出的矩阵，见 ops/tests/test_commons_warp.py
const M = [0.8, 0.01, -2800, -0.005, 0.8, -2580, 0, 0, 1];
const COMMONS = {
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/80/x.djvu/page234-3840px-x.djvu.jpg',
    width: 3840, height: 5420, matrix: M,
};

describe('commons-warp', () => {
    it('invert3 与 applyH 互逆', () => {
        const [x, y] = applyH(invert3(M), ...applyH(M, 3000, 3500));
        expect(x).toBeCloseTo(3000, 6);
        expect(y).toBeCloseTo(3500, 6);
    });

    it('affineOf：三点对应', () => {
        const [a, b, c, d, e, f] = affineOf([[0, 0], [10, 0], [0, 10]], [[5, 5], [25, 5], [5, 35]]);
        expect([a, b, c, d, e, f].map(v => Math.round(v * 1e6) / 1e6)).toEqual([2, 0, 0, 3, 5, 5]);
    });

    it('warpTriangles：覆盖整页，三角顶点按矩阵对应', () => {
        const tris = warpTriangles(M, 1824, 2575, 4, 4);
        expect(tris).toHaveLength(32);
        const t = tris[0];
        const [x, y] = applyH(M, t.src[1][0], t.src[1][1]);
        expect(x).toBeCloseTo(t.dst[1][0], 6);
        expect(y).toBeCloseTo(t.dst[1][1], 6);
    });

    it('pickGrid：恒等取 1 格，真实的小透视远少于 12×16', () => {
        expect(pickGrid([1, 0, 0, 0, 1, 0, 0, 0, 1], 1800, 2500)).toEqual([1, 2]);
        const real = [1.101641239, 0.001981685966, -2082.587149, -0.01652400145, 1.085408217, -326.9783449, -3.494224718e-06, -8.871634927e-06, 1];
        const [nx, ny] = pickGrid(real, 1801, 2574);
        expect(nx * ny).toBeLessThan(100);
    });

    it('地址往返；非 Wikimedia 地址不认', () => {
        const url = commonsImageUrl(COMMONS, 1824, 2575, 'https://data.openguji.com/iiif/a/05/0001/full/1200,/0/default.webp');
        const s = parseWarpUrl(url)!;
        expect(s.matrix).toEqual(M);
        expect([s.w, s.h]).toEqual([1824, 2575]);
        expect(s.fb).toContain('data.openguji.com');
        expect(s.src).toBe(COMMONS.url);
        expect(parseWarpUrl('https://x/y.jpg')).toBeNull();
        expect(validCommons({ ...COMMONS, url: 'https://evil.example/x.jpg' })).toBe(false);
        expect(validCommons({ ...COMMONS, matrix: [1] })).toBe(false);
    });

    it('canvasesToImages：只在海外且 canvas 带矩阵时换 Commons', () => {
        const canvas = {
            id: 'c', width: 1824, height: 2575, 'bim:commons': COMMONS,
            items: [{ items: [{ body: { items: [{ id: 'https://data.openguji.com/iiif/96mid1ogzk/05/0001/full/1200,/0/default.webp' }] } }] }],
        };
        const own = canvasesToImages([canvas as any]);
        expect(own[0].url).toContain('data.openguji.com');
        const cm = canvasesToImages([canvas as any], { commons: true });
        expect(cm[0].url.startsWith(COMMONS.url + '#bimwarp=')).toBe(true);
        expect(cm[0].hiresUrl).toBe(cm[0].url);
        expect(cm[0].seq).toBe('0001');
        expect(cm[0].alt).toContain('Wikimedia Commons');
        const none = canvasesToImages([{ ...canvas, 'bim:commons': undefined } as any], { commons: true });
        expect(none[0].url).toContain('data.openguji.com');
    });

    it('halfCommons：3840 档 → 1920 档，矩阵前两列乘 2，缩略图上同一点映射到同一个页图点', () => {
        const h = halfCommons(COMMONS)!;
        expect(h.url).toContain('-1920px-');
        expect(h.url).not.toContain('3840');
        expect([h.width, h.height]).toEqual([1920, 2710]);
        // 3840 档的点 (x,y) 对应 1920 档的 (x/2,y/2)：两个矩阵映射到同一个页图点
        for (const [x, y] of [[3000, 3500], [100, 200], [3800, 5400]]) {
            const a = applyH(M, x, y);
            const b = applyH(h.matrix, x / 2, y / 2);
            expect(b[0]).toBeCloseTo(a[0], 6);
            expect(b[1]).toBeCloseTo(a[1], 6);
        }
        // 不是 3840 档：不换
        expect(halfCommons({ ...COMMONS, width: 1920 })).toBeNull();
        expect(halfCommons({ ...COMMONS, url: COMMONS.url.replace('3840px', '2400px') })).toBeNull();
    });

    it('canvasesToImages reading：阅读与预取读 1920 档，放大（hiresUrl）与完整书页仍是 3840 档；不传 reading 时不变（校对页）', () => {
        const canvas = {
            id: 'https://data.openguji.com/iiif/96mid1ogzk/canvas/05/0001', width: 1824, height: 2575, 'bim:commons': COMMONS,
            items: [{ items: [{ body: { items: [{ id: 'https://data.openguji.com/iiif/96mid1ogzk/05/0001/full/1200,/0/default.webp' }] } }] }],
        };
        const [full] = canvasesToImages([canvas as any], { commons: true });
        expect(full.url).toBe(full.hiresUrl);
        expect(full.url).toContain('-3840px-');
        const [rd] = canvasesToImages([canvas as any], { commons: true, reading: true });
        const half = parseWarpUrl(rd.url)!;
        expect(half.src).toContain('-1920px-');
        expect(half.w).toBe(1824);
        expect(half.h).toBe(2575);
        expect(half.matrix).toEqual(halfCommons(COMMONS)!.matrix);
        expect(rd.hiresUrl).toBe(full.url);
        expect((rd as any).seq).toBe('0001');
        // 国内（不走 Commons）时 reading 不起作用
        const [cn] = canvasesToImages([canvas as any], { reading: true });
        expect(cn.url).toContain('data.openguji.com');
    });

    it('canvasesToImages：seq 取 canvas id 尾段（页序编号），尾段不是四位数字时退回图片 URL', () => {
        const mk = (id: string) => ({
            id, width: 10, height: 10,
            items: [{ items: [{ body: { items: [{ id: 'https://data.openguji.com/iiif/b/01/0006a/full/1200,/0/default.webp' }] } }] }],
        });
        expect(canvasesToImages([mk('https://data.openguji.com/iiif/b/canvas/01/0001') as any])[0].seq).toBe('0001');
        expect(canvasesToImages([mk('https://data.openguji.com/iiif/b/canvas/01/0006a') as any])[0].seq).toBe('0006a');
        expect(canvasesToImages([mk('c') as any])[0].seq).toBe('0006a');
    });

    it('canvasesToImages：国内读者有 bim:cos 就读 COS 单版整页，完整书页用同一张整页', () => {
        const COS = { url: 'https://data.openguji.com/iiif/96mid1ogzk/05/srcbw/S-1/full/3840,/0/default.webp', width: 3840, height: 5420, matrix: M, kind: 'bilevel' };
        const page = { src: { w: 4296, h: 6064 }, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], content: [0, 0, 1824, 2575], views: { none: [1, 2, 3, 4], full: [100, 200, 4296, 6064] } };
        const canvas = {
            id: 'c', width: 1824, height: 2575, 'bim:cos': COS, 'bim:page': page,
            items: [{ items: [{ body: { items: [{ id: 'https://data.openguji.com/iiif/96mid1ogzk/05/0001/full/1200,/0/default.webp' }] } }] }],
        };
        const [cn] = canvasesToImages([canvas as any]);
        expect(cn.url.startsWith(COS.url + '#bimwarp=')).toBe(true);
        const ext = (cn as any).extent;
        expect(ext.src).toEqual({ url: COS.url, w: 3840, h: 5420 });
        // H＝页图→整页图，与 matrix 互逆
        const [x, y] = applyH(M, ...applyH(ext.H, 500, 700));
        expect(x).toBeCloseTo(500, 3);
        expect(y).toBeCloseTo(700, 3);
        expect(ext.views.full[2]).toBeCloseTo(4296 * 3840 / 4296, 6);
        // 海外且有 Commons 矩阵时仍读 Commons
        const ov = canvasesToImages([{ ...canvas, 'bim:commons': COMMONS } as any], { commons: true });
        expect(ov[0].url.startsWith(COMMONS.url)).toBe(true);
        expect((ov[0] as any).extent.src.url).toBe(COMMONS.url);
        // 没有 bim:page 的单页书：造一个整页的 extent
        const bare = canvasesToImages([{ ...canvas, 'bim:page': undefined } as any]);
        expect((bare[0] as any).extent.content).toEqual([0, 0, 1824, 2575]);
    });
});

describe('pageExtentOf／canvasesToImages：bim:page', () => {
    const { pageExtentOf } = jest.requireActual('../facsimile') as typeof import('../facsimile');
    const ok = { src: { url: 'https://data.openguji.com/iiif/b/05/src/x/full/2400,/0/default.webp', w: 4296, h: 6064 }, H: [1, 0, 10, 0, 1, 20, 0, 0, 1], content: [5, 6, 700, 900] };
    it('合法的 bim:page 原样转成 extent；非 https 的源图地址丢掉（退回页图整幅）', () => {
        expect(pageExtentOf(ok)).toEqual(ok);
        const e = pageExtentOf({ ...ok, src: { ...ok.src, url: 'http://x/y.webp' } })!;
        expect(e.src.url).toBeUndefined();
        expect(pageExtentOf({ ...ok, src: { w: 10, h: 10 } })!.src).toEqual({ w: 10, h: 10 });
    });
    it('views：none／full 各自校验，坏的一项丢掉，都没有就不带 views', () => {
        const v = pageExtentOf({ ...ok, views: { none: [80, 0, 1700, 2500], full: [1900, 3100, 1900, 2600] } })!;
        expect(v.views).toEqual({ none: [80, 0, 1700, 2500], full: [1900, 3100, 1900, 2600] });
        expect(pageExtentOf({ ...ok, views: { none: [80, 0, 0, 2500], full: [1, 2, 3, 4] } })!.views).toEqual({ full: [1, 2, 3, 4] });
        expect('views' in pageExtentOf({ ...ok, views: { none: 'x' } })!).toBe(false);
        expect('views' in pageExtentOf(ok)!).toBe(false);
    });
    it('形状不对一律 undefined，不抛错', () => {
        for (const bad of [null, 1, {}, { ...ok, H: [1] }, { ...ok, H: [1, 0, 0, 0, 1, 0, 0, 0, 0] }, { ...ok, H: [1, 0, 0, 0, 1, 0, 0, NaN, 1] },
            { ...ok, content: [0, 0, 0, 5] }, { ...ok, content: [0, 0, 5] }, { ...ok, src: { w: 0, h: 5 } }]) {
            expect(pageExtentOf(bad)).toBeUndefined();
        }
    });
    it('canvasesToImages 带出 extent；没有 bim:page 的页没有该字段', () => {
        const mk = (extra: object) => ({
            id: 'c', width: 100, height: 200, ...extra,
            items: [{ items: [{ body: { items: [{ id: 'https://data.openguji.com/iiif/b/05/0001/full/1200,/0/default.webp' }] } }] }],
        });
        const [a, b] = canvasesToImages([mk({ 'bim:page': ok }), mk({})] as never);
        expect(a.extent).toEqual(ok);
        expect('extent' in b).toBe(false);
    });
});
