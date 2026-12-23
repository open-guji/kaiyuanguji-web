/** @jest-environment node */
jest.mock('book-index-ui', () => ({ setImageSourceResolver: jest.fn() }));
import { BIG_CARD, OUTSIDE_DIM, PAD_BIG, PAD_SMALL, readingTierOf } from '../CellCrop';
import { boxInCrop, cropRect } from '@/lib/proofing';

describe('readingTierOf：原宽档取不到退阅读档', () => {
    it('原宽档换成 1200', () => {
        expect(readingTierOf('https://data.openguji.com/iiif/99k3i35yww/02/0003b/full/2610,/0/default.webp'))
            .toBe('https://data.openguji.com/iiif/99k3i35yww/02/0003b/full/1200,/0/default.webp');
    });
    it('已是阅读档、摆正地址、别的地址不动', () => {
        expect(readingTierOf('https://d/iiif/b/02/0003b/full/1200,/0/default.webp')).toBeNull();
        expect(readingTierOf('https://upload.wikimedia.org/x.jpg#bimwarp=1,0,0,0,1,0,0,0,1&w=1&h=1&fb=https%3A%2F%2Fd%2Ffull%2F2610%2C%2F')).toBeNull();
        expect(readingTierOf('https://x/y.png')).toBeNull();
    });
});

describe('卡面范围：大卡多留一圈，小缩略图不变', () => {
    const crop = { box: [400, 600, 100, 120], canvasWidth: 1000 } as never;
    it('大卡档位在 120 起，小图（64）保持原 pad；框外淡白不盖死', () => {
        expect(BIG_CARD).toBe(120);
        expect(PAD_SMALL).toBe(0.35);
        expect(PAD_BIG).toBeGreaterThan(PAD_SMALL);
        expect(OUTSIDE_DIM).toBeGreaterThan(0);
        expect(OUTSIDE_DIM).toBeLessThan(0.5);
    });
    it('pad 变大，裁图变宽，红框仍落在裁图里', () => {
        const [, , w1] = cropRect(crop, 1000, 1500, PAD_SMALL);
        const [, , w2] = cropRect(crop, 1000, 1500, PAD_BIG);
        expect(w2).toBeGreaterThan(w1);
        const [bx, by, bw, bh] = boxInCrop(crop, 1000, 1500, PAD_BIG);
        expect(bx).toBeGreaterThan(0); expect(by).toBeGreaterThan(0);
        expect(bx + bw).toBeLessThan(w2);
        expect(bh).toBeGreaterThan(0);
    });
});
