/** @jest-environment node */
jest.mock('book-index-ui', () => ({ setImageSourceResolver: jest.fn() }));
import { readingTierOf } from '../CellCrop';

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
