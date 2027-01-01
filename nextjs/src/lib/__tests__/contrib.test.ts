/**
 * 貢獻榜客戶端：榜單解析與 15 分鐘緩存；我的名次——沒有登錄提示（kyg_in）不發請求，有才發一次、5 分鐘內不重發；回包 award 解析。
 */
import { awardOfBatch, awardPoints } from '../contrib-award';
import { fetchBoard, fetchMe, parseBoard, setHidden } from '../contrib';
import { setLoginHint } from '../member-hint';

const BOARD = {
    v: 1, period: 'all', scope: '*', generated_at: 1798716751524,
    kinds: [{ id: 'meta_propose', label: '元數據', points: 5 }, { id: 'text_fix', label: '文字', points: 2 }, { id: 'vote_cell', label: '判字', points: 1 }],
    rows: [{ rank: 1, name: '九日流光琖', points: 296, by_kind: { text_fix: 2, vote_cell: 292 } }, { rank: 2, name: '會員 P6W7', points: 20, by_kind: { text_fix: 10 } }],
};
const ME = {
    success: true, hidden: false, kinds: BOARD.kinds, all: { points: 20, rank: 3, by_kind: { text_fix: 10 } },
    month: { period: '2026-12', points: 20, rank: 2, by_kind: {} }, recent: [{ kind: 'text_fix', points: 2, book: 'abc1234567', vol: null, ts: 1798716000 }],
};
const res = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

beforeEach(() => { sessionStorage.clear(); setLoginHint(false); });

describe('榜單', () => {
    it('解析：列與行', () => {
        const b = parseBoard(BOARD)!;
        expect(b.kinds.map((k) => k.id)).toEqual(['meta_propose', 'text_fix', 'vote_cell']);
        expect(b.rows[0]).toMatchObject({ rank: 1, name: '九日流光琖', points: 296 });
        expect(parseBoard({ nope: 1 })).toBeNull();
    });
    it('15 分鐘內同一榜只取一次（寫進 sessionStorage）', async () => {
        const f = jest.fn(async () => res(BOARD));
        const a = await fetchBoard({ scope: 'total' }, f as unknown as typeof fetch);
        const b = await fetchBoard({ scope: 'total' }, f as unknown as typeof fetch);
        expect(a?.rows).toHaveLength(2);
        expect(b?.rows).toHaveLength(2);
        expect(f).toHaveBeenCalledTimes(1);
        expect(String(f.mock.calls[0][0])).toContain('/v1/web/contrib/board?scope=total');
        expect(String(f.mock.calls[0][0])).not.toContain('/api/');
    });
    it('書內榜帶書號；連續失敗返回 null（每次取兩遍）且不緩存', async () => {
        const f = jest.fn(async () => res({}, 500));
        expect(await fetchBoard({ scope: 'book', book: 'abc1234567' }, f as unknown as typeof fetch, 0)).toBeNull();
        expect(String(f.mock.calls[0][0])).toContain('scope=book&book=abc1234567');
        expect(f).toHaveBeenCalledTimes(2);
        expect(await fetchBoard({ scope: 'book', book: 'abc1234567' }, f as unknown as typeof fetch, 0)).toBeNull();
        expect(f).toHaveBeenCalledTimes(4);
    });
    it('第一次 503（數據庫繁忙）、重試成功：返回榜單並緩存', async () => {
        const f = jest.fn().mockResolvedValueOnce(res({}, 503)).mockResolvedValue(res(BOARD));
        const b = await fetchBoard({ scope: 'total' }, f as unknown as typeof fetch, 0);
        expect(b?.rows).toHaveLength(2);
        expect(f).toHaveBeenCalledTimes(2);
        await fetchBoard({ scope: 'total' }, f as unknown as typeof fetch, 0);
        expect(f).toHaveBeenCalledTimes(2);
    });
});

describe('我的名次', () => {
    it('沒有登錄提示：不發請求', async () => {
        const f = jest.fn(async () => res(ME));
        const r = await fetchMe('', { fetchImpl: f as unknown as typeof fetch });
        expect(r).toEqual({ ok: false, reason: 'anon' });
        expect(f).not.toHaveBeenCalled();
    });
    it('有登錄提示：發一次，5 分鐘內走緩存；force 才重取', async () => {
        setLoginHint(true);
        const f = jest.fn(async () => res(ME));
        const impl = f as unknown as typeof fetch;
        const r1 = await fetchMe('', { fetchImpl: impl });
        const r2 = await fetchMe('', { fetchImpl: impl });
        expect(r1.ok && r1.me.all).toMatchObject({ points: 20, rank: 3 });
        expect(r2.ok).toBe(true);
        expect(f).toHaveBeenCalledTimes(1);
        await fetchMe('', { fetchImpl: impl, force: true });
        expect(f).toHaveBeenCalledTimes(2);
    });
    it('401 → anon；429 → busy；壞回包 → error，都不緩存', async () => {
        setLoginHint(true);
        expect(await fetchMe('', { fetchImpl: (async () => res({}, 401)) as unknown as typeof fetch })).toEqual({ ok: false, reason: 'anon' });
        expect(await fetchMe('', { fetchImpl: (async () => res({}, 429)) as unknown as typeof fetch })).toEqual({ ok: false, reason: 'busy' });
        expect(await fetchMe('', { fetchImpl: (async () => res({ success: false })) as unknown as typeof fetch })).toEqual({ ok: false, reason: 'error' });
    });
    it('切換顯示：POST，成功後清掉本地緩存', async () => {
        setLoginHint(true);
        await fetchMe('', { fetchImpl: (async () => res(ME)) as unknown as typeof fetch });
        const f = jest.fn(async () => res({ success: true }));
        expect(await setHidden(true, f as unknown as typeof fetch)).toBe(true);
        expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ hidden: true });
        expect(Object.keys(sessionStorage).filter((k) => k.startsWith('kyg:contrib:'))).toEqual([]);
    });
});

describe('提交回包的 award', () => {
    it('award.points 取正整數；其餘按 0', () => {
        expect(awardPoints({ success: true, award: { points: 5 } })).toBe(5);
        expect(awardPoints({ success: true })).toBe(0);
        expect(awardPoints({ award: { points: -1 } })).toBe(0);
        expect(awardPoints({ award: { points: 1.5 } })).toBe(0);
        expect(awardPoints(null)).toBe(0);
    });
    it('批量：各票的 award（數字）相加', () => {
        expect(awardOfBatch([{ ok: true, award: 1 }, { ok: true }, { ok: true, award: 1 }])).toBe(2);
        expect(awardOfBatch(undefined)).toBe(0);
    });
});
