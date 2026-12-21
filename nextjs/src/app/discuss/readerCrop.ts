import { resolveCrop, rawA, type Box, type CellCrop, type CordIndex, type PendingCell } from '@/lib/proofing';

const pageOf = (a: string): number => Number(rawA(a).split(':')[0]);

/**
 * 读者意见在原页图上的位置：单格取该格的框；一段、专名取首末两格框的外接框（同一页才合；跨页只取首格，不把两页硬拼）。
 * 外接框比首格大出很多（跨了半页以上）时也只取首格，避免左边图缩成看不清字的一条。取不到框（没有 cord、页不在 cord 里）给 null。
 */
export function opinionCrop(cord: CordIndex | null, at: string, end?: string): CellCrop | null {
    const first = resolveCrop({ a: at } as PendingCell, cord);
    if (!first) return null;
    if (!end || end === at || pageOf(end) !== pageOf(at)) return first;
    const last = resolveCrop({ a: end } as PendingCell, cord);
    if (!last) return first;
    const [x0, y0] = [Math.min(first.box[0], last.box[0]), Math.min(first.box[1], last.box[1])];
    const x1 = Math.max(first.box[0] + first.box[2], last.box[0] + last.box[2]);
    const y1 = Math.max(first.box[1] + first.box[3], last.box[1] + last.box[3]);
    const box: Box = [x0, y0, x1 - x0, y1 - y0];
    if (box[3] > first.box[3] * 12 || box[2] > first.box[2] * 12) return first;
    return { ...first, box, estimated: first.estimated || last.estimated, frame: undefined };
}
