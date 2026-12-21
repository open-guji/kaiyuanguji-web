import { eraseThinLines, frameBand, keepBox, type Px } from '../frame-erase';
import { parseCord, parseFrame, resolveCrop } from '../proofing';

/** 白底 w×h，返回像素与设点函数 */
function blank(w: number, h: number): { img: Px; set: (x: number, y: number, v: number) => void; get: (x: number, y: number) => number } {
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    return {
        img: { data, width: w, height: h },
        set: (x, y, v) => { const i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = v; },
        get: (x, y) => data[(y * w + x) * 4],
    };
}

const OCT = [10, 0, 30, 0, 40, 10, 40, 30, 30, 40, 10, 40, 0, 30, 0, 10];   // 40×40 的八角，斜角边长 10

describe('parseFrame', () => {
    it('认书名框八角与圈，其余丢弃', () => {
        expect(parseFrame({ k: 's', p: OCT })).toEqual({ k: 's', p: OCT });
        expect(parseFrame({ k: 'c', p: [5, 6, 7] })).toEqual({ k: 'c', p: [5, 6, 7] });
        expect(parseFrame({ k: 's', p: [1, 2, 3] })).toBeNull();
        expect(parseFrame({ k: 'c', p: [5, 6, 0] })).toBeNull();
        expect(parseFrame('x')).toBeNull();
    });
    it('cord 的 cells[].fr 进 frames，resolveCrop 带上', () => {
        const cord = parseCord({ pages: [{ page: 3, canvas: { id: 'x', seq: '0003', width: 1000, height: 1500 }, cells: [{ a: '3:1:2a', box: [1, 2, 3, 4], fr: { k: 's', p: OCT } }, { a: '3:1:3a', box: [1, 2, 3, 4] }] }] });
        expect(resolveCrop({ a: '3:1:2a' }, cord)?.frame).toEqual({ k: 's', p: OCT });
        expect(resolveCrop({ a: '3:1:3a' }, cord)?.frame).toBeUndefined();
    });
    it('页内 frames 表＋格 fr 下标（现行写法），同一框的格共用', () => {
        const cord = parseCord({ pages: [{ page: 3, canvas: { id: 'x', seq: '0003', width: 1000, height: 1500 }, frames: [{ k: 's', p: OCT }], cells: [{ a: '3:1:2a', box: [1, 2, 3, 4], fr: 0 }, { a: '3:1:3a', box: [1, 2, 3, 4], fr: 0 }, { a: '3:1:4a', box: [1, 2, 3, 4] }, { a: '3:1:5a', box: [1, 2, 3, 4], fr: 9 }] }] });
        expect(resolveCrop({ a: '3:1:2a' }, cord)?.frame).toEqual({ k: 's', p: OCT });
        expect(resolveCrop({ a: '3:1:3a' }, cord)?.frame).toEqual({ k: 's', p: OCT });
        expect(resolveCrop({ a: '3:1:4a' }, cord)?.frame).toBeUndefined();
        expect(resolveCrop({ a: '3:1:5a' }, cord)?.frame).toBeUndefined();        // 下标越界不崩
    });
});

describe('eraseThinLines', () => {
    it('抹掉框线带里的细线，留下带外与粗笔画', () => {
        const W = 60, H = 60;
        const { img, set, get } = blank(W, H);
        // 框的上边（y=0 行）画成 2px 粗的黑线：y=0..1，x=10..30；框在裁图里平移 (+5,+5)
        for (let x = 15; x <= 35; x++) { set(x, 5, 0); set(x, 6, 0); }
        // 框内一笔 8px 粗的横画，贴着带：y=9..16
        for (let y = 9; y <= 16; y++) for (let x = 20; x <= 30; x++) set(x, y, 0);
        const mask = frameBand(W, H, { k: 's', p: OCT }, (x, y) => [x + 5, y + 5], 3);
        const n = eraseThinLines(img, mask, 3);
        expect(n).toBeGreaterThan(0);
        expect(get(25, 5)).toBe(255);          // 细线被抹
        expect(get(25, 6)).toBe(255);
        expect(get(25, 12)).toBe(0);           // 粗笔画（带外）没动
    });
    it('带内的粗笔画中心保留（只抹细线）', () => {
        const W = 60, H = 60;
        const { img, set, get } = blank(W, H);
        for (let y = 3; y <= 12; y++) for (let x = 20; x <= 30; x++) set(x, y, 0);   // 10px 粗，穿过上边的带
        const mask = frameBand(W, H, { k: 's', p: OCT }, (x, y) => [x + 5, y + 5], 3);
        eraseThinLines(img, mask, 2);
        expect(get(25, 8)).toBe(0);
    });
    it('圈：沿圆周的带', () => {
        const m = frameBand(40, 40, { k: 'c', p: [20, 20, 10] }, (x, y) => [x, y], 2);
        expect(m[20 * 40 + 30]).toBe(1);   // 圆周上
        expect(m[20 * 40 + 20]).toBe(0);   // 圆心
    });
});

describe('keepBox', () => {
    it('字块内的掩膜清零，字块外不动；越界不崩', () => {
        const W = 30, H = 30;
        const m = new Uint8Array(W * H).fill(1);
        keepBox(m, W, H, 5, 8, 12, 14);
        expect(m[10 * W + 8]).toBe(0);
        expect(m[8 * W + 5]).toBe(0);
        expect(m[14 * W + 12]).toBe(0);
        expect(m[7 * W + 8]).toBe(1);
        expect(m[10 * W + 13]).toBe(1);
        keepBox(m, W, H, -5, -5, 100, 100);
        expect(m.every(v => v === 0)).toBe(true);
    });
    it('字块里的细横画不被假框擦掉', () => {
        const W = 60, H = 60;
        const { img, set, get } = blank(W, H);
        for (let x = 20; x <= 40; x++) set(x, 30, 0);        // 字的一横（1px 细）
        // 假框的上边正好扫过这一横（八角上边在 y=30，平移 +30 对齐）
        const band = frameBand(W, H, { k: 's', p: OCT }, (x, y) => [x + 15, y + 30], 3);
        const bare = new Uint8Array(band);
        expect(eraseThinLines(img, bare, 3)).toBeGreaterThan(0);          // 不保字块：这一横被抹
        expect(get(30, 30)).toBe(255);
        for (let x = 20; x <= 40; x++) set(x, 30, 0);
        keepBox(band, W, H, 18, 26, 42, 34);
        eraseThinLines(img, band, 3);
        expect(get(30, 30)).toBe(0);                                      // 保了字块：这一横还在
    });
});
