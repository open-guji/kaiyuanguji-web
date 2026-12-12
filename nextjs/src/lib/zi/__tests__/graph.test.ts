import { describe, it, expect } from '@jest/globals';
import { buildGraph, DEFAULT_GRAPH_OPTIONS, expandable, layoutGraph } from '../graph';
import type { ZiRecord } from '../data';

// 取自 2026.12.3 版（节选、简化）
const RECS: Record<string, ZiRecord> = {
    并: {
        r: {
            並: [['simp', '<', ['cjkvi-simplified']], ['variant', '<', ['twedu', 'hydzd']]],
            幷: [['variant', '<', ['twedu']]],
            屏: [['borrow', '', ['hydzd-borrowed']]],
            勒: [['variant', '', ['zi:link']]],
        },
        n: [['开', 'near:v1', 'slot', 0.95]],
    },
    並: {
        r: {
            并: [['simp', '>', ['cjkvi-simplified']], ['variant', '>', ['twedu', 'hydzd']]],
            竝: [['variant', '>', ['twedu']]],
            幷: [['variant', '', ['yitizi']]],
            傍: [['borrow', '', ['hydzd-borrowed']]],
        },
    },
    幷: { r: { 并: [['variant', '>', ['twedu']]], 倂: [['variant', '', ['twedu']]] } },
    // 屏是通假，不往外走，读到了也不用
    屏: { r: { 屛: [['variant', '', ['twedu']]] } },
};
const lookup = (c: string) => RECS[c];

describe('关系网', () => {
    it('第一层：全部关系，字统网连线默认不算；按异体、繁简、通假、形近排', () => {
        const g = buildGraph('并', lookup);
        expect(g.nodes.filter((n) => n.hop === 1).map((n) => n.ch)).toEqual(['並', '幷', '屏', '开']);
        expect(g.nodes.find((n) => n.ch === '並')!.kind).toBe('var');
    });
    it('只有异体、繁简往外走', () => {
        expect(expandable(RECS['并'], DEFAULT_GRAPH_OPTIONS).sort()).toEqual(['並', '幷'].sort());
        const g = buildGraph('并', lookup);
        const hop2 = g.nodes.filter((n) => n.hop === 2).map((n) => n.ch);
        expect(hop2).toEqual(expect.arrayContaining(['竝', '倂']));
        expect(hop2).not.toContain('傍'); // 並 的通假不走
        expect(hop2).not.toContain('屛'); // 屏 是通假，不往外走
    });
    it('线：同一对字合并关系，按异体优先画；第一层之间也连', () => {
        const g = buildGraph('并', lookup);
        const e = g.edges.find((x) => [x.a, x.b].sort().join() === ['并', '並'].sort().join())!;
        expect(e.kind).toBe('var');
        expect(e.kinds).toEqual(['var', 'simp']);
        expect(e.confirmed).toBe(true);
        expect(g.edges.some((x) => [x.a, x.b].sort().join() === ['並', '幷'].sort().join())).toBe(true);
    });
    it('关形近开关', () => {
        const g = buildGraph('并', lookup, { ...DEFAULT_GRAPH_OPTIONS, showNear: false });
        expect(g.nodes.map((n) => n.ch)).not.toContain('开');
    });
    it('截断：记下没画的字数', () => {
        const g = buildGraph('并', lookup, { ...DEFAULT_GRAPH_OPTIONS, max1: 2, max2: 1 });
        expect(g.nodes.filter((n) => n.hop === 1)).toHaveLength(2);
        expect(g.dropped.hop1).toBe(2);
        expect(g.nodes.filter((n) => n.hop === 2)).toHaveLength(1);
    });
    it('没有记录：只有本字', () => {
        expect(buildGraph('㐀', lookup).nodes).toEqual([{ ch: '㐀', hop: 0, kind: null }]);
    });
    it('布局：本字居中，第二层在第一层外面', () => {
        const { nodes, size } = layoutGraph(buildGraph('并', lookup));
        const d = (c: string) => { const n = nodes.find((x) => x.ch === c)!; return Math.hypot(n.x, n.y); };
        expect(d('并')).toBe(0);
        expect(d('竝')).toBeGreaterThan(d('並') + 20);
        expect(size).toBeGreaterThanOrEqual(d('竝'));
    });
});

describe('关系网·形近上限', () => {
    it('第一层只是形近的字不超过 maxNear', () => {
        const n: [string, string, string, number][] = ['一', '二', '三', '四'].map((c) => [c, 'near:v1', 'slot', 0.95]);
        const g = buildGraph('甲', () => ({ n }), { ...DEFAULT_GRAPH_OPTIONS, maxNear: 2 });
        expect(g.nodes.filter((x) => x.hop === 1)).toHaveLength(2);
        expect(g.dropped.hop1).toBe(2);
    });
});

describe('关系网·布局不重叠', () => {
    it('外圈相邻两字不压在一起', () => {
        const recs: Record<string, ZiRecord> = { 甲: { r: {} } };
        // 甲 有 6 个异体，每个再带 5 个异体：外圈挤
        '乙丙丁戊己庚'.split('').forEach((c, i) => {
            recs['甲'].r![c] = [['variant', '', ['twedu']]];
            recs[c] = { r: Object.fromEntries('abcde'.split('').map((x) => [`${x}${i}`, [['variant', '', ['twedu']]]])) };
        });
        const { nodes } = layoutGraph(buildGraph('甲', (c) => recs[c]));
        const outer = nodes.filter((n) => n.hop === 2);
        expect(outer.length).toBeGreaterThan(20);
        for (let i = 0; i < outer.length; i++) for (let j = i + 1; j < outer.length; j++) {
            expect(Math.hypot(outer[i].x - outer[j].x, outer[i].y - outer[j].y)).toBeGreaterThan(outer[i].r * 2);
        }
    });
});
