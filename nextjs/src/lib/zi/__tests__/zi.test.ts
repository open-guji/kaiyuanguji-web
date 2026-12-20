import { describe, it, expect, beforeEach } from '@jest/globals';
import { GROUPS, partners, roleText, hasConfirmedVariant, hasRelations, sourceLabel } from '../relations';
import { parseQuery, parseRs, blockOf, cleanIds, ageText, srcPrefix } from '../meta';
import { getShard, getZiIndex, lookupCode, resetZiCache, shardKey, type ZiIndex, type ZiRecord } from '../data';

// 取自 2026.12.3 版的「歷」（節選）
const LI: ZiRecord = {
    b: 'URO', rs: '77.12', s: 16,
    r: {
        勒: [['variant', '', ['zi:link']]],
        歷: [['related', '', ['charcomp:rt']], ['simp', '>', ['cjkvi-simplified', 'hydzd']], ['variant', '', ['yitizi', 'zi:link']], ['variant', '>', ['local:zibiao', 'twedu']]],
        厤: [['variant', '', ['charcomp:rt', 'yitizi', 'zi:link']], ['variant', '>', ['hydzd']]],
        峯: [['variant', '<', ['twedu']], ['variant', '>', ['hydzd']]],
    },
    n: [['厯', 'near:v1', 'visual', 0.96]],
};
const VAR = GROUPS.find((g) => g.key === 'var')!;
const SIMP = GROUPS.find((g) => g.key === 'simp')!;

describe('關係分組', () => {
    it('字統網連線默認不顯示，開關打開才顯示', () => {
        expect(partners(LI, VAR).map((p) => p.ch)).not.toContain('勒');
        expect(partners(LI, VAR, { showLink: true }).map((p) => p.ch)).toContain('勒');
    });
    it('按家族數家：教育部＋yitizi 兩家確證；項目組字表不計', () => {
        const li = partners(LI, VAR).find((p) => p.ch === '歷')!;
        expect(li.families).toBe(2);
        expect(li.confirmed).toBe(true);
        expect(li.sources.indexOf('local:zibiao')).toBeGreaterThan(li.sources.indexOf('twedu'));
        const che = partners(LI, VAR).find((p) => p.ch === '厤')!;
        expect(che.families).toBe(2);
    });
    it('角色：兩說、簡', () => {
        expect(roleText(partners(LI, VAR).find((p) => p.ch === '峯')!, 'var')).toBe('兩說');
        expect(roleText(partners(LI, SIMP).find((p) => p.ch === '歷')!, 'simp')).toBe('簡');
    });
    it('形近組收 n', () => {
        expect(partners(LI, GROUPS.find((g) => g.key === 'near')!).map((p) => p.ch)).toEqual(['厯']);
    });
    it('右欄的點', () => {
        expect(hasConfirmedVariant(LI)).toBe(true);
        expect(hasRelations({ r: { 勒: [['variant', '', ['zi:link']]] } })).toBe(false);
    });
    it('來源簡稱', () => {
        expect(sourceLabel('twedu')).toBe('教育部');
        expect(sourceLabel('zi:GHZR')).toBe('字統網·GHZR');
    });
});

describe('查字輸入', () => {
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
    it('分區', () => {
        expect(blockOf(0x6b77)?.key).toBe('URO');
        expect(blockOf(0x2f800)?.key).toBe('compat');
        expect(blockOf(0x41)).toBeUndefined();
    });
});

describe('讀分片', () => {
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

    it('指針 → 索引 → 分片，分片只取一次', async () => {
        const ix = await getZiIndex('B', fetcher);
        expect(ix.version).toBe('hanzi-x');
        expect(shardKey(0x6b77)).toBe('c:6b');
        expect((await getShard(ix, 0x6b77, 'B', fetcher))?.['歷']?.s).toBe(16);
        await getShard(ix, 0x6b00, 'B', fetcher);
        expect(calls.filter((u) => u.includes('/c/'))).toHaveLength(1);
        expect(await getShard(ix, 0x4e00, 'B', fetcher)).toBeNull();
    });
    it('輸入碼按前綴找，短碼在前', async () => {
        const ix = await getZiIndex('B', fetcher);
        expect((await lookupCode(ix, 'wb', 'QW', 'B', fetcher)).map(([c]) => c)).toEqual(['qw', 'qwu']);
    });
    it('格式不認就報錯', async () => {
        files['B/pointer.json'] = { format: 2, index: 'index.cc.json', version: 'x', release: '' };
        await expect(getZiIndex('B', fetcher)).rejects.toThrow('格式');
    });
});

describe('字頁顯示小工具', () => {
    it('IDS 去字形註記', () => {
        expect(cleanIds('⿱一#(丨-一 L)')).toBe('⿱一');
        expect(cleanIds('⿱{亠}一一')).toBe('⿱亠一一');
        expect(cleanIds('⿰日月')).toBe('⿰日月');
    });
    it('加入 Unicode 的說明', () => {
        expect(ageText('1.1', { '1.1': 1993 })).toBe('unicode 1.1 加入，1993 年');
        expect(ageText('99.0', {})).toBe('unicode 99.0 加入');
        expect(ageText(undefined, {})).toBe('');
    });
    it('來源前綴', () => {
        expect(srcPrefix('T13-2A7D')).toBe('T13');
        expect(srcPrefix('WS2021-00012')).toBe('WS2021');
    });
});
