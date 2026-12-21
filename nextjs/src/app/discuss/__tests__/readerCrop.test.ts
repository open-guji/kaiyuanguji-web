import { parseCord } from '@/lib/proofing';
import { opinionCrop } from '../readerCrop';

const cord = parseCord({ pages: [{ page: 3, canvas: { seq: '0003', width: 1000, height: 1500 }, cells: [
    { a: '3:1:5', box: [100, 200, 40, 40] }, { a: '3:1:6', box: [100, 240, 40, 40] }, { a: '3:9:1', box: [900, 20, 40, 40] },
] }] });

describe('opinionCrop', () => {
    it('单格取该格的框', () => {
        const c = opinionCrop(cord, '3:1:5');
        expect(c?.box).toEqual([100, 200, 40, 40]);
    });
    it('一段取首末两格的外接框', () => {
        expect(opinionCrop(cord, '3:1:5', '3:1:6')?.box).toEqual([100, 200, 40, 80]);
    });
    it('外接框过大（跨了大半页）只取首格', () => {
        expect(opinionCrop(cord, '3:1:5', '3:9:1')?.box).toEqual([100, 200, 40, 40]);
    });
    it('页不在 cord 里给 null', () => {
        expect(opinionCrop(cord, '9:1:1')).toBeNull();
    });
});
