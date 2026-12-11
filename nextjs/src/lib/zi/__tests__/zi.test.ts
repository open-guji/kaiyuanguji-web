import { describe, it, expect, beforeEach } from '@jest/globals';
import { GROUPS, partners, roleText, hasConfirmedVariant, hasRelations, sourceLabel } from '../relations';
import { parseQuery, parseRs, blockOf } from '../meta';
import { getShard, getZiIndex, lookupCode, resetZiCache, shardKey, type ZiIndex, type ZiRecord } from '../data';

// 取自 2026.12.3 版的「歷」（节选）
const LI: ZiRecord = {
    b: 'URO', rs: '77.12', s: 16,
    r: {
        勒: [['variant', '', ['zi:link']]],
        历: [['related', '', ['charcomp:rt']], ['simp', '>', ['cjkvi-simplified', 'hydzd']], ['variant', '', ['yitizi', 'zi:link']], ['variant', '>', ['local:zibiao', 'twedu']]],
        厤: [['variant', '', ['charcomp:rt', 'yitizi', 'zi:link']], ['variant', '>', ['hydzd']]],
        峯: [['variant', '<', ['twedu']], ['variant', '>', ['hydzd']]],
    },
    n: [['厯', 'near:v1', 'visual', 0.96]],
};
const VAR = GROUPS.find((g) => g.key === 'var')!;
const SIMP = GROUPS.find((g) => g.key === 'simp')!;

describe('关系分组', () => {
    it('字统网连线默认不显示，开关打开才显示', () => {
        expect(partners(LI, VAR).map((p) => p.ch)).not.toContain('勒');
        expect(partners(LI, VAR, { showLink: true }).map((p) => p.ch)).toContain('勒');
    });
    it('按家族数家：教育部＋yitizi 两家确证；项目组字表不计', () => {
        const li = partners(LI, VAR).find((p) => p.ch === '历')!;
        expect(li.families).toBe(2);
        expect(li.confirmed).toBe(true);
        expect(li.sources.indexOf('local:zibiao')).toBeGreaterThan(li.sources.indexOf('twedu'));
        const che = partners(LI, VAR).find((p) => p.ch === '厤')!;
        expect(che.families).toBe(2);
    });
    it('角色：两说、简', () => {
        expect(roleText(partners(LI, VAR).find((p) => p.ch === '峯')!, 'var')).toBe('两说');
        expect(roleText(partners(LI, SIMP).find((p) => p.ch === '历')!, 'simp')).toBe('简');
    });
    it('形近组收 n', () => {
        expect(partners(LI, GROUPS.find((g) => g.key === 'near')!).map((p) => p.ch)).toEqual(['厯']);
    });
    it('右栏的点', () => {
        expect(hasConfirmedVariant(LI)).toBe(true);
        expect(hasRelations({ r: { 勒: [['variant', '', ['zi:link']]] } })).toBe(false);
    });
    it('来源简称', () => {
        expect(sourceLabel('twedu')).toBe('教育部');
        expect(sourceLabel('zi:GHZR')).toBe('字统网·GHZR');
    });
});

describe('查字输入', () => {
    it.each([
        ['歷', { kind: 'char', ch: '歷' }],
        ['U+6B77', { kind: 'char', ch: '歷' }],
        ['6b77', { kind: 'char', ch: '歷' }],
        ['u+20000', { kind: 'char', ch: '𠀀' }],
        ['QW', { kind: 'code', code: 'qw' }],
        ['face', { kind: 'code', code: 'face' }],
        ['  ', { kind: 'empty' }],
        ['a歷b', { kind: 'char', ch: '歷' }],
    ])('%s', (q, want) => expect(parseQuery(q)).toEqual(want));
    it('部首部外', () => {
        expect(parseRs('76.0')).toEqual({ radical: '欠', num: 76, extra: 0, simplified: false });
        expect(parseRs("120'.3")?.simplified).toBe(true);
    });
    it('分区', () => {
        expect(blockOf(0x6b77)?.key).toBe('URO');
        expect(blockOf(0x2f800)?.key).toBe('compat');
        expect(blockOf(0x41)).toBeUndefined();
    });
});

describe('读分片', () => {
    const INDEX: ZiIndex = { format: 1, version: 'hanzi-x', release: 'r', files: { 'c:6b': 'c/6b.aa.json', 'k:wb-q': 'k/wb-q.bb.json' }, blocks: { URO: 1 }, sources: [], chars: 1 };
    const files: Record<string, unknown> = {
        'B/pointer.json': { format: 1, index: 'index.cc.json', version: 'hanzi-x', release: 'r' },
        'B/index.cc.json': INDEX,
        'B/c/6b.aa.json': { 歷: LI },
        'B/k/wb-q.bb.json': { qw: ['欠'], qwu: ['欠'], qa: ['x'] },
    };
    const calls: string[] = [];
    const fetcher = async (url: string) => {
        calls.push(url);
        const body = files[url];
        return { ok: body !== undefined, status: body ? 200 : 404, json: async () => body } as Response;
    };
    beforeEach(() => { resetZiCache(); calls.length = 0; });

    it('指针 → 索引 → 分片，分片只取一次', async () => {
        const ix = await getZiIndex('B', fetcher);
        expect(ix.version).toBe('hanzi-x');
        expect(shardKey(0x6b77)).toBe('c:6b');
        expect((await getShard(ix, 0x6b77, 'B', fetcher))?.['歷']?.s).toBe(16);
        await getShard(ix, 0x6b00, 'B', fetcher);
        expect(calls.filter((u) => u.includes('/c/'))).toHaveLength(1);
        expect(await getShard(ix, 0x4e00, 'B', fetcher)).toBeNull();
    });
    it('输入码按前缀找，短码在前', async () => {
        const ix = await getZiIndex('B', fetcher);
        expect((await lookupCode(ix, 'wb', 'QW', 'B', fetcher)).map(([c]) => c)).toEqual(['qw', 'qwu']);
    });
    it('格式不认就报错', async () => {
        files['B/pointer.json'] = { format: 2, index: 'index.cc.json', version: 'x', release: '' };
        await expect(getZiIndex('B', fetcher)).rejects.toThrow('格式');
    });
});
