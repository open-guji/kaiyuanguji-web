/** @jest-environment node */
import { addPoint, bounds, hitTest, MIN_GAP, minGap, moveEdge, movePoint, removePoint, sameShape, shapeFromBox, shapeFromCut, toVote, validateShape, yAt, type SegShape } from '../shape';

const rect = (): SegShape => shapeFromBox([100, 200, 80, 60]);   // x 100–180，y 200–260

describe('起稿', () => {
    it('矩形框 → 两条两点折线', () => {
        expect(rect()).toEqual({ top: [[100, 200], [180, 200]], bottom: [[100, 260], [180, 260]] });
        expect(bounds(rect())).toEqual([100, 200, 80, 60]);
    });
    it('cord cut：短的线端点水平补齐到同一左右范围', () => {
        const s = shapeFromCut({ t: [[100, 200], [140, 210], [180, 200]], b: [[102, 260], [178, 262]] })!;
        expect(s.top[0][0]).toBe(100); expect(s.bottom[0][0]).toBe(100);
        expect(s.top[2][0]).toBe(180); expect(s.bottom[1][0]).toBe(180);
        expect(validateShape(s)).toBeNull();
    });
    it('坏 cut（x 不递增、上下交叉）返回 null', () => {
        expect(shapeFromCut({ t: [[100, 200], [90, 200]], b: [[100, 260], [180, 260]] })).toBeNull();
        expect(shapeFromCut({ t: [[100, 300], [180, 300]], b: [[100, 260], [180, 260]] })).toBeNull();
        expect(shapeFromCut(null)).toBeNull();
    });
});

describe('校验（边缘、Worker 同一套）', () => {
    it('合法', () => { expect(validateShape(rect(), [1000, 1000])).toBeNull(); });
    it('上下颠倒、太窄、点数过多、越界、过大', () => {
        expect(validateShape({ top: [[100, 260], [180, 260]], bottom: [[100, 200], [180, 200]] })).toMatch(/之上/);
        expect(validateShape(shapeFromBox([100, 200, 2, 60]))).toMatch(/窄/);
        const many = Array.from({ length: 25 }, (_, i) => [100 + i, 200] as [number, number]);
        expect(validateShape({ top: many, bottom: [[100, 260], [124, 260]] })).toMatch(/上边/);
        expect(validateShape(rect(), [150, 1000])).toMatch(/超出/);
        expect(validateShape(shapeFromBox([0, 0, 600, 600]), [1000, 1000])).toMatch(/太大/);
        expect(validateShape({ top: [[100, 200], [180, 200]], bottom: [[110, 260], [180, 260]] })).toMatch(/竖直/);
        expect(validateShape('x')).toMatch(/对象/);
    });
    it('折线中间点穿到下边以下也算不合法', () => {
        expect(validateShape({ top: [[100, 200], [140, 258], [180, 200]], bottom: [[100, 260], [180, 260]] })).toMatch(/之上/);
    });
});

describe('拖边', () => {
    it('上边整条平移，夹在与下边隔 MIN_GAP 处', () => {
        const s = moveEdge(rect(), 'top', 500);
        expect(s.top.map(p => p[1])).toEqual([260 - MIN_GAP, 260 - MIN_GAP]);
        expect(minGap(s)).toBe(MIN_GAP);
    });
    it('有折线的上边平移保留形状', () => {
        const s0: SegShape = { top: [[100, 200], [140, 215], [180, 200]], bottom: [[100, 260], [180, 260]] };
        const s = moveEdge(s0, 'top', -10);
        expect(s.top).toEqual([[100, 190], [140, 205], [180, 190]]);
        expect(s0.top[1]).toEqual([140, 215]);   // 不改原形状
    });
    it('夹在视野内', () => {
        expect(moveEdge(rect(), 'bottom', 500, { x0: 0, y0: 0, x1: 1000, y1: 300 }).bottom[0][1]).toBe(300);
        expect(moveEdge(rect(), 'left', -500, { x0: 50, y0: 0, x1: 1000, y1: 1000 }).top[0][0]).toBe(50);
    });
    it('左右边：两线端点一起挪，不越过内部折点、不比 MIN_WIDTH 窄', () => {
        const s0: SegShape = { top: [[100, 200], [120, 205], [180, 200]], bottom: [[100, 260], [180, 260]] };
        const s = moveEdge(s0, 'left', 50);
        expect(s.top[0][0]).toBe(119);
        expect(s.bottom[0][0]).toBe(119);
        const r = moveEdge(rect(), 'right', -500);
        expect(r.top[1][0] - r.top[0][0]).toBe(4);
        expect(validateShape(s)).toBeNull();
    });
});

describe('折点', () => {
    it('单击加点落在线上，按 x 插入', () => {
        const r = addPoint(rect(), 'top', 140)!;
        expect(r.index).toBe(1);
        expect(r.shape.top).toEqual([[100, 200], [140, 200], [180, 200]]);
        expect(addPoint(rect(), 'top', 101)).toBeNull();   // 贴着端点不加
        expect(addPoint(r.shape, 'top', 141)).toBeNull();   // 离已有点太近
    });
    it('拖中间点：x 夹在邻点之间，y 不越过下边', () => {
        const s = addPoint(rect(), 'top', 140)!.shape;
        const m = movePoint(s, 'top', 1, [500, 400]);
        expect(m.top[1][0]).toBe(179);
        expect(m.top[1][1]).toBe(260 - MIN_GAP);
    });
    it('拖端点只动 y', () => {
        const m = movePoint(rect(), 'bottom', 0, [50, 280]);
        expect(m.bottom[0]).toEqual([100, 280]);
    });
    it('删中间点；端点删不掉', () => {
        const s = addPoint(rect(), 'bottom', 140)!.shape;
        expect(removePoint(s, 'bottom', 1).bottom.length).toBe(2);
        expect(removePoint(s, 'bottom', 0)).toBe(s);
    });
    it('yAt 插值与两端外推', () => {
        const l: [number, number][] = [[0, 0], [10, 10]];
        expect(yAt(l, 5)).toBe(5); expect(yAt(l, -3)).toBe(0); expect(yAt(l, 30)).toBe(10);
    });
});

describe('命中', () => {
    it('先认点再认边', () => {
        const s = addPoint(rect(), 'top', 140)!.shape;
        expect(hitTest(s, [141, 201], 3)).toEqual({ kind: 'point', line: 'top', i: 1 });
        expect(hitTest(s, [160, 202], 3)).toEqual({ kind: 'edge', edge: 'top' });
        expect(hitTest(s, [99, 230], 3)).toEqual({ kind: 'edge', edge: 'left' });
        expect(hitTest(s, [140, 230], 3)).toBeNull();
    });
});

describe('转票', () => {
    it('没改不带；改了带 orig、一位小数、指纹', () => {
        expect(toVote(rect(), rect(), { mode: 'simple', wh: [1000, 1000], from: 'box' })).toBeUndefined();
        const v = toVote(moveEdge(rect(), 'top', -3.333), rect(), { mode: 'simple', wh: [1000, 1000], from: 'box', cellsSha: 'abc' })!;
        expect(v).toMatchObject({ v: 1, mode: 'simple', space: 'page_px@top-left', wh: [1000, 1000], cells_sha: 'abc', from: 'box' });
        expect(v.top[0]).toEqual([100, 196.7]);
        expect(v.orig).toEqual(rect());
        expect(validateShape(v, v.wh)).toBeNull();
        expect(sameShape(v, rect())).toBe(false);
    });
});
