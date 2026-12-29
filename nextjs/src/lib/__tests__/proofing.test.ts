/**
 * @jest-environment node
 */
import {
    itemFields, parsePending, parseCord, parseCutLines, pageNeighbors, alignFacsToCord, resolveCrop, estimateBox, resolvePage, cropRect, versionKeys, pickProofingChapter, loadProofing, submitReview, candsShownOf,
    proposedChar, refCharOf, ocrUnbacked, groupable, sameCharGroups, groupPick, submitReviewBatch, evidenceDisputed, GROUP_EXCLUDED_CHARS, MIXED_USE_CHARS,
    parseExtras, noteHint, pairGroups, viewGroups, parseCands, pickFields, candSourceWord, hardPairChoices, parsePending, whyLabel, whyLabels, boxInCrop, shownCandidates, preselect, ctxWorthShowing, proofInvite,
    readingOrder, cutConflict, holdConflicts, chapterFileVariants, contextAround, attachPunct, positionIndex, pageColOf, classLabel, refOpLabel,
    isStaleDone, parseProofIndex, proofState, loadProofIndex, loadLiveCounts, applyLiveCounts, loadProofIndexLive, chapterStems, resetProofIndexCache, loadPendingDoc, pickChapterByStem, canonicalProofVol, ALT_MAX,
} from '../proofing';
import type { PendingCell } from '../proofing';

const pending = {
    schema: 'guji-pending/0.1', book: 'b1', vol: 'vol01', rev: 'r1',
    cells: [
        { a: '3:1:2', review: 'pending', c: '天', cand: { lib: '夭', ocr: '天' } },
        { a: '3:1:3', review: 'pending', c: '地', box: [10, 20, 30, 40] },
        { a: '3:1:4', review: 'human', c: '人' },
    ],
};
const cord = { pages: [{ page: 3, canvas: { seq: '0003', width: 1000, height: 1500 }, cells: [{ a: '3:1:2', box: [100, 200, 50, 60] }] }] };

describe('待审条目 id／ver（按条目记票）', () => {
    it('单上每格的 id、ver 读进 item／itemVer；坏 id 不认；itemFields 只在有条目时带', () => {
        const r = parsePending({ rev: '004-r1', cells: [
            { cell: '1:1:1', review: 'pending', id: 'pi_0123456789ab', ver: 3 },
            { cell: '1:1:2', review: 'pending', id: 'bad', ver: 1 },
        ] });
        expect(r.cells[0]).toMatchObject({ item: 'pi_0123456789ab', itemVer: 3 });
        expect(r.cells[1].item).toBeUndefined();
        expect(itemFields(r.cells[0])).toEqual({ item: 'pi_0123456789ab', ver: 3 });
        expect(itemFields(r.cells[1])).toEqual({});
    });
    it('条目带 page_sha（页状态戳）就读进 pageSha、随票原样带回；形状不对或没有就不带', () => {
        const sha = '3f9a0c11+@alt7+77ab';
        const r = parsePending({ rev: '004-r1', cells: [
            { cell: '1:1:1', review: 'pending', id: 'pi_0123456789ab', ver: 3, page_sha: sha },
            { cell: '1:1:2', review: 'pending', id: 'pi_0123456789ac', ver: 1, page_sha: '带中文' },
            { cell: '1:1:3', review: 'pending', id: 'pi_0123456789ad', ver: 1 },
        ] });
        expect(r.cells[0].pageSha).toBe(sha);
        expect(itemFields(r.cells[0])).toEqual({ item: 'pi_0123456789ab', ver: 3, page_sha: sha });
        expect(r.cells[1].pageSha).toBeUndefined();
        expect(itemFields(r.cells[2])).toEqual({ item: 'pi_0123456789ad', ver: 1 });
    });
});

describe('parsePending', () => {
    it('取待审格（没有 rev）；doc 里残留 review=human 的开着的格不删（重开／AI 放行重核的单，Worker 已按开着且未落定筛过）', () => {
        const r = parsePending(pending);
        expect('rev' in r).toBe(false);
        expect(r.cells.map(c => c.a)).toEqual(['3:1:2', '3:1:3', '3:1:4']);
        expect(r.cells[1].box).toEqual([10, 20, 30, 40]);
        expect(r.cells[0].cand?.length).toBeGreaterThan(0);
    });
    it('坏数据不抛', () => {
        for (const bad of [null, undefined, 1, 'x', [], {}, { cells: 5 }, { rev: '../x', cells: [null, { a: 3 }, { a: '1:1:1', box: [1, 2, 'x', 4] }] }]) {
            expect(() => parsePending(bad)).not.toThrow();
        }
        expect(parsePending({ rev: '../x' }).cells).toEqual([]);
        expect(parsePending({ rev: 'r', cells: [{ a: '1:1:1', review: 'pending', box: [1, 2, 0, 4] }] }).cells[0]?.box).toBeUndefined();
    });
});

describe('规范形（book-text#148）：cells 键为 cell、无 c／cand／box', () => {
    it('cell 与 a 都收，单头 rev 不再读', () => {
        const r = parsePending({ schema: 'guji-pending/0.1', rev: '001-r1', cv_version: null, cv_commit: 'abc', cells: [{ cell: '3:1:2', review: 'pending' }, { a: '3:1:3', review: 'pending' }] });
        expect('rev' in r).toBe(false);
        expect(r.cells.map(c => c.a)).toEqual(['3:1:2', '3:1:3']);
    });
    it('机器读字从 char_file 补', async () => {
        const char = { version: '1.0.0', book_id: 'b', volume: 1, pages: [{ page: 3, columns: [{ col: 1, cells: [{ a: '3:1:1', c: '欽' }, { a: '3:1:2', c: '定' }] }] }] };
        const idx = { chapters: [{ file: '001.json', vol: '001', proofing: true, pending_file: '001.pending.json', char_file: '001.char.json', cord_file: '001.cord.json' }] };
        const r = await loadProofing({
            getManifest: async () => ({ versions: [{ key: 'original' }] }),
            getIndex: async () => idx,
            getCosPending: async () => ({ rev: '001-r1', cells: [{ cell: '3:1:2', review: 'pending' }] }),
            getFile: async (_i, _k, f) => (f.includes('char') ? char : { pages: [{ page: 3, canvas: { seq: '0003', width: 100 }, cells: [] }] }),
        }, 'b', '001');
        expect(r.status).toBe('ok');
        if (r.status === 'ok') expect(r.pending.cells[0].c).toBe('定');
    });
    it('文本层的整理本占位〓▣、缺字□不当机器读字', async () => {
        const char = { version: '1.0.0', book_id: 'b', volume: 1, pages: [{ page: 3, columns: [{ col: 1, cells: [{ a: '3:1:1', c: '〓' }, { a: '3:1:2', c: '▣' }, { a: '3:1:3', c: '□' }, { a: '3:1:4', c: '定' }] }] }] };
        const idx = { chapters: [{ file: '001.json', vol: '001', proofing: true, pending_file: '001.pending.json', char_file: '001.char.json' }] };
        const cells = ['3:1:1', '3:1:2', '3:1:3', '3:1:4'].map(cell => ({ cell, review: 'pending' }));
        const r = await loadProofing({
            getManifest: async () => ({ versions: [{ key: 'original' }] }),
            getIndex: async () => idx,
            getCosPending: async () => ({ rev: '001-r1', cells }),
            getFile: async () => char,
        }, 'b', '001');
        expect(r.status).toBe('ok');
        if (r.status === 'ok') expect(r.pending.cells.map(c => c.c ?? '')).toEqual(['', '', '', '定']);
    });
});

describe('cord / 裁剪', () => {
    it('按 a 查框与页序；pending 的 box 优先', () => {
        const c = parseCord(cord);
        const [x, y] = parsePending(pending).cells;
        expect(resolveCrop(x, c)).toEqual({ box: [100, 200, 50, 60], seq: '0003', canvasWidth: 1000, canvasHeight: 1500, boxFrom: 'cord' });
        expect(resolveCrop(y, c)?.box).toEqual([10, 20, 30, 40]);
        expect(resolveCrop(x, null)).toBeNull();
        expect(resolveCrop({ a: '9:1:1' }, c)).toBeNull();
        const ab = parseCord({ pages: [{ page: 18, canvas: { seq: '0018', width: 2000, height: 3000 }, cells: [{ a: '18:6:1a', box: [1342, 724, 103, 126] }, { a: '18:6:1b', box: [1248, 702, 105, 154] }] }] });
        expect(resolveCrop({ a: '18:6:1' }, ab)?.box).toEqual([1248, 702, 197, 154]);   // 无后缀格号：取 a／b 两半格外接，不估位
        expect(resolveCrop({ a: '18:6:1a' }, ab)?.box).toEqual([1342, 724, 103, 126]);
    });
    it('排除格没有框：按同列相邻字推算，同列无框则只给整页', () => {
        const cd = parseCord({ pages: [{ page: 141, canvas: { seq: '0141', width: 1000, height: 1500 }, cells: [
            { a: '141:1:3', box: [500, 300, 40, 40] }, { a: '141:1:5', box: [500, 380, 40, 40] }, { a: '141:2:1', box: [440, 100, 40, 40] }] }] });
        const r = resolveCrop({ a: '141:1:4' }, cd);
        expect(r?.estimated).toBe(true);
        expect(r?.box).toEqual([500, 340, 40, 40]);
        expect(estimateBox('141:1:9', cd)?.[1]).toBe(300 + 40 * 6);   // 外推：每格 40
        expect(resolveCrop({ a: '141:3:4' }, cd)).toBeNull();          // 第 3 列没有参照
        expect(resolvePage({ a: '141:3:4' }, cd)?.seq).toBe('0141');
        expect(resolveCrop({ a: '141:1:3' }, cd)?.estimated).toBeUndefined();
    });
    it('cord 的格带 u：有 u 先按 u 取框（格号错开 1–2 格也对得上），没有 u 或 u 不在 cord 里退回按格号', () => {
        const c = parseCord({ pages: [{ page: 11, canvas: { seq: '0011', width: 1000, height: 1500 },
            cells: [{ a: '11:1:1', u: 842, box: [10, 10, 5, 5] }, { a: '11:1:2', u: 843, box: [20, 20, 5, 5] }, { a: '11:1:3', box: [30, 30, 5, 5] }] }] });
        expect(resolveCrop({ a: '11:1:1', u: 843 } as PendingCell, c)?.box).toEqual([20, 20, 5, 5]);   // u 指向另一格：按 u
        expect(resolveCrop({ a: '11:1:2', u: 999 } as PendingCell, c)?.box).toEqual([20, 20, 5, 5]);   // u 不在 cord：按格号
        expect(resolveCrop({ a: '11:1:3', u: 842 } as PendingCell, c)?.box).toEqual([10, 10, 5, 5]);
        expect(resolveCrop({ a: '11:1:3' } as PendingCell, c)?.box).toEqual([30, 30, 5, 5]);           // 没有 u：按格号
        expect(resolveCrop({ a: '11:1:1', u: 843, box: [1, 2, 3, 4] } as PendingCell, c)?.box).toEqual([1, 2, 3, 4]);   // 条目自带 box 最优先
    });
    it('条目自带框 cutbox：右上原点 bbox 换成左上 xywh；wh 与 cord canvas 不等不用；cells_sha 对不上才 stale', () => {
        const c = parseCord({ pages: [{ page: 11, cells_sha: 'S1@alt6,12+9f', canvas: { seq: '0011', width: 2532, height: 4084 },
            cells: [{ a: '11:1:1', box: [2198, 699, 171, 163] }] }] });
        expect(c.pageSha?.get(11)).toBe('S1@alt6,12+9f');
        const cut = (o: Record<string, unknown>) => ({ a: '11:1:1', cutbox: { space: 'raw_page_px@top-right', bbox: [163, 699, 334, 862], wh: [2532, 4084], ...o } }) as unknown as PendingCell;
        const r = resolveCrop(cut({ cells_sha: 'S1@alt6,12+9f' }), c)!;
        expect(r.box).toEqual([2198, 699, 171, 163]);                  // W−x1＝2532−334，宽＝334−163
        expect(r.stale).toBeUndefined();
        expect(resolveCrop(cut({ cells_sha: 'OLD' }), c)?.stale).toBe(true);
        expect(resolveCrop(cut({ wh: [2000, 4084] }), c)?.box).toEqual([2198, 699, 171, 163]);   // wh 对不上：不用条目框，退回 cord（同值）
        expect(resolveCrop(cut({ wh: [2000, 4084] }), c)?.stale).toBe(true);                    // 退回按格号取、该页有 @alt：提示
        const tl = resolveCrop({ a: '11:1:1', cutbox: { space: 'page_px@top-left', bbox: [10, 20, 30, 40] } } as unknown as PendingCell, c)!;
        expect(tl.box).toEqual([10, 20, 30, 40]);
        expect(resolveCrop({ a: '11:1:1', cutbox: { space: 'weird', bbox: [1, 2, 3, 4] } } as unknown as PendingCell, c)?.box).toEqual([2198, 699, 171, 163]);
    });
    it('parseExtras 收 cutbox，形状不对不收；旧 cord（没有 cells_sha）不提示', () => {
        expect(parseExtras({ cutbox: { space: 'page_px@top-left', bbox: [1, 2, 3, 4], cells_sha: 'x' } }).cutbox).toEqual({ space: 'page_px@top-left', bbox: [1, 2, 3, 4], cells_sha: 'x' });
        expect(parseExtras({ cutbox: { space: 'page_px@top-left', bbox: [1, 2, 3] } }).cutbox).toBeUndefined();
        const old = parseCord({ pages: [{ page: 3, canvas: { seq: '0003', width: 1000, height: 1500 }, cells: [{ a: '3:1:1', box: [1, 2, 3, 4] }] }] });
        expect(resolveCrop({ a: '3:1:1', cutbox: { space: 'page_px@top-left', bbox: [5, 6, 7, 8], cells_sha: 'z' } } as unknown as PendingCell, old)?.stale).toBeUndefined();
    });
    it('cord 坏数据不抛', () => {
        expect(() => parseCord({ pages: [null, { page: 'x' }, { page: 1, cells: 3 }] })).not.toThrow();
        expect(() => parseCord(null)).not.toThrow();
    });
    it('boxInCrop 给出这一格在带四周的裁图里的位置', () => {
        const c = { box: [100, 200, 50, 60] as [number, number, number, number], seq: '1', canvasWidth: 1000 };
        expect(boxInCrop(c, 1000, 1500)).toEqual([17.5, 21, 50, 60]);
        expect(boxInCrop(c, 2000, 3000, 0)).toEqual([0, 0, 100, 120]);
        // 贴边时裁图被夹住，框跟着挪
        expect(boxInCrop({ ...c, box: [0, 0, 50, 60] }, 1000, 1500)).toEqual([0, 0, 50, 60]);
    });

    it('cropRect 按实际图宽换算并夹在图内', () => {
        const [x, y, w, h] = cropRect({ box: [100, 200, 50, 60], seq: '1', canvasWidth: 1000 }, 2000, 3000, 0);
        expect([x, y, w, h]).toEqual([200, 400, 100, 120]);
        const r = cropRect({ box: [0, 0, 50, 60], seq: '1', canvasWidth: 1000 }, 1000, 1500);
        expect(r[0]).toBe(0);
        expect(r[1]).toBe(0);
    });
});

describe('loadProofing', () => {
    const manifest = { versions: [{ key: 'default' }, { key: 'original' }] };
    const index = { chapters: [{ file: 'vol01.json', vol: 'vol01', proofing: true, pending_file: 'vol01.pending.json', cord_file: 'vol01.cord.json' }] };
    const deps = (over: Record<string, unknown> = {}) => ({
        getManifest: async () => manifest,
        getIndex: async () => index,
        getCosPending: async () => pending,
        getFile: async () => cord,
        ...over,
    });
    it('版本与章的挑选', () => {
        expect(versionKeys(manifest)).toEqual(['original', 'default']);
        expect(versionKeys(null)).toEqual([]);
        expect(pickProofingChapter(index, 'vol01')).not.toBeNull();
        expect(pickProofingChapter({ chapters: [{ proofing: true, pending_file: 'a.json', vol: 'x' }, { proofing: true, pending_file: 'b.json', vol: 'y' }] }, 'z')).toBeNull();
        // 没有 proofing: true 就不算
        expect(pickProofingChapter({ chapters: [{ pending_file: 'a.json', vol: 'vol01' }] }, 'vol01')).toBeNull();
    });
    it('正常取到', async () => {
        const r = await loadProofing(deps(), 'b1', 'vol01');
        expect(r.status).toBe('ok');
    });
    it('没声明、取不到、抛错都不抛', async () => {
        expect((await loadProofing(deps({ getManifest: async () => null }), 'b1', 'vol01')).status).toBe('ok');   // 没有文本目录也给待审单（无整页框）
        expect((await loadProofing(deps({ getCosPending: async () => null }), 'b1', 'vol01')).status).toBe('none');
        expect((await loadProofing(deps({ getCosPending: async () => { throw new Error('x'); } }), 'b1', 'vol01')).status).toBe('none');
        expect((await loadProofing(deps({ getIndex: async () => { throw new Error('x'); } }), 'b1', 'vol01')).status).toBe('ok');
        // 第一个版本目录抛错，第二个版本照样能取到
        let n = 0;
        expect((await loadProofing(deps({ getIndex: async () => { if (n++ === 0) throw new Error('x'); return index; } }), 'b1', 'vol01')).status).toBe('ok');
    });
    it('章有 punct_file：上下文的字位带上标点（优先阅读器副本）', async () => {
        const idx = { chapters: [{ file: 'vol01.json', vol: 'vol01', proofing: true, pending_file: 'vol01.pending.json', char_file: 'vol01.char.json', punct_file: 'vol01.punct.json', reader_punct_file: 'vol01.punct.reader.json' }] };
        const ch = { pages: [{ page: 1, columns: [{ col: 1, cells: [{ a: '1:1:1', c: '甲' }, { a: '1:1:2', c: '乙' }] }] }] };
        const asked: string[] = [];
        const r = await loadProofing(deps({ getIndex: async () => idx, getFile: async (_i: string, _k: string, f: string) => {
            asked.push(f);
            return f.includes('char') ? ch : f === 'vol01.punct.reader.json' ? { punctuations: [{ mark: '。', kind: 'point', pos: 'after', anchor: '1:1:2' }] } : null;
        } }), 'b1', 'vol01');
        expect(r.status).toBe('ok');
        expect(asked).not.toContain('vol01.punct.json');
        expect(r.status === 'ok' && r.order.map(s => s.c + (s.post ?? '')).join('')).toBe('甲乙。');
    });
    it('章有 reader_cord_file：先取瘦身副本；副本取不到退回全本（全本冷取会 522，整页图就全没了）', async () => {
        const idx = { chapters: [{ file: 'vol01.json', vol: 'vol01', proofing: true, pending_file: 'vol01.pending.json', cord_file: 'vol01.cord.json', reader_cord_file: 'vol01.cord.reader.json' }] };
        const asked: string[] = [];
        const r1 = await loadProofing(deps({ getIndex: async () => idx, getFile: async (_i: string, _k: string, f: string) => { asked.push(f); return cord; } }), 'b1', 'vol01');
        expect(asked).toEqual(['vol01.cord.reader.json']);
        expect(r1.status === 'ok' && r1.cord).not.toBeNull();
        const asked2: string[] = [];
        const r2 = await loadProofing(deps({ getIndex: async () => idx, getFile: async (_i: string, _k: string, f: string) => { asked2.push(f); return f === 'vol01.cord.json' ? cord : null; } }), 'b1', 'vol01');
        expect(asked2.filter(f => f.startsWith('vol01.cord'))[0]).toBe('vol01.cord.reader.json');
        expect(asked2).toContain('vol01.cord.json');
        expect(r2.status === 'ok' && r2.cord).not.toBeNull();
    });
    it('章号带路径不请求', async () => {
        const getCosPending = jest.fn(async () => pending);
        expect((await loadProofing(deps({ getCosPending }), 'b1', '../x')).status).toBe('none');
        expect(getCosPending).not.toHaveBeenCalled();
    });
});

describe('submitReview', () => {
    const draft = { book: 'b1', vol: 'vol01', a: '3:1:2', rev: 'r1', choice: 'char' as const, char: '天' };
    it('成功返回 null，带 aid', async () => {
        const f = jest.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
        expect(await submitReview(draft, 'aid1', f as unknown as typeof fetch)).toBeNull();
        expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).aid).toBe('aid1');
    });
    it('带点选时刻 t：调用方给了就原样发、重试沿用同一个；没给就取调用时刻；cands_shown 随票', async () => {
        const f = jest.fn()
            .mockImplementationOnce(async () => new Response('{}', { status: 500 }))
            .mockImplementationOnce(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
        const t = Date.now() - 5000;
        expect(await submitReview({ ...draft, t, cands_shown: '於于' }, 'a', f as unknown as typeof fetch, 0)).toBeNull();
        const bodies = f.mock.calls.map(c => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
        expect(bodies).toHaveLength(2);
        expect(bodies.map(b => b.t)).toEqual([t, t]);
        expect(bodies[0].cands_shown).toBe('於于');
        const g = jest.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
        const before = Date.now();
        await submitReview(draft, 'a', g as unknown as typeof fetch);
        const sentT = JSON.parse((g.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).t;
        expect(sentT).toBeGreaterThanOrEqual(before);
        expect(sentT).toBeLessThanOrEqual(Date.now());
    });
    it('candsShownOf：只留单字、最多 8 个、没有返回 undefined', () => {
        expect(candsShownOf(['於', '于', '扵'])).toBe('於于扵');
        expect(candsShownOf(['一', '二二', '三', '四', '五', '六', '七', '八', '九', '十'])).toBe('一三四五六七八九');
        expect(candsShownOf([])).toBeUndefined();
    });
    it('429／错误体／网络错给文案，不抛', async () => {
        expect(await submitReview(draft, 'a', (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch)).toMatch(/频繁/);
        expect(await submitReview(draft, 'a', (async () => new Response('{"error":"bad"}', { status: 400 })) as unknown as typeof fetch)).toBe('bad');
        expect(await submitReview(draft, 'a', (async () => { throw new Error('x'); }) as unknown as typeof fetch, 0)).toMatch(/网络/);
    });
    it('500 或断网自动重试（最多两次）：重试成功就算成功；400／429 不重试', async () => {
        const f500 = jest.fn()
            .mockResolvedValueOnce(new Response('{"success":false,"error":"服务器错误"}', { status: 500 }))
            .mockResolvedValueOnce(new Response('{"success":true}', { status: 200 }));
        expect(await submitReview(draft, 'a', f500 as unknown as typeof fetch, 0)).toBeNull();
        expect(f500).toHaveBeenCalledTimes(2);
        const fNet = jest.fn().mockRejectedValueOnce(new Error('reset')).mockResolvedValueOnce(new Response('{"success":true}', { status: 200 }));
        expect(await submitReview(draft, 'a', fNet as unknown as typeof fetch, 0)).toBeNull();
        const fBad = jest.fn(async () => new Response('{"error":"bad"}', { status: 400 }));
        expect(await submitReview(draft, 'a', fBad as unknown as typeof fetch, 0)).toBe('bad');
        expect(fBad).toHaveBeenCalledTimes(1);
        const f429 = jest.fn(async () => new Response('{}', { status: 429 }));
        await submitReview(draft, 'a', f429 as unknown as typeof fetch, 0);
        expect(f429).toHaveBeenCalledTimes(1);
        const f500x2 = jest.fn(async () => new Response('{"error":"服务器错误"}', { status: 500 }));
        expect(await submitReview(draft, 'a', f500x2 as unknown as typeof fetch, 0)).toBe('服务器错误');
        expect(f500x2).toHaveBeenCalledTimes(3);        // 首发＋两次重试
    });
});

describe('submitReview 网页端 3 秒超时路径', () => {
    const draft = { book: 'b1', vol: 'vol01', a: '3:1:2', choice: 'char' as const, char: '天' };
    it('服务端回 5xx（如 545）重试一次，成功就算成功', async () => {
        const f = jest.fn()
            .mockResolvedValueOnce(new Response('', { status: 545 }))
            .mockResolvedValueOnce(new Response('{"success":true}', { status: 200 }));
        expect(await submitReview(draft, 'a', f as unknown as typeof fetch, 0, 3000)).toBeNull();
        expect(f).toHaveBeenCalledTimes(2);
    });
    it('5xx 重试后仍失败：只重试一次，给出带状态码的文案', async () => {
        const f = jest.fn(async () => new Response('', { status: 545 }));
        expect(await submitReview(draft, 'a', f as unknown as typeof fetch, 0, 3000)).toMatch(/545/);
        expect(f).toHaveBeenCalledTimes(2);
    });
    it('断网／超时不重试', async () => {
        const f = jest.fn(async () => { throw new Error('reset'); });
        expect(await submitReview(draft, 'a', f as unknown as typeof fetch, 0, 3000)).toMatch(/网络/);
        expect(f).toHaveBeenCalledTimes(1);
    });
});

describe('同字归并（12-22 批量确认）', () => {
    const cell = (a: string, extra: Record<string, unknown> = {}) => ({ a, item: `pi_${a.replace(/\D/g, '').padStart(12, '0')}`, ...extra });
    const withCands = (a: string, ...cs: string[]) => cell(a, { c: cs[0], cands: { top: 3, list: cs.map(c => ({ c })) } });

    it('proposedChar：有参校本字取参校本字，没有取候选名次第一的字，再取机器读字；不是单字不收', () => {
        expect(proposedChar(withCands('1:1:1', '曰', '日'))).toBe('曰');
        expect(proposedChar(cell('1:1:2', { c: '日', ref: { c: '曰' } }))).toBe('曰');
        expect(proposedChar(cell('1:1:3', { c: '日' }))).toBe('日');
        expect(proposedChar(cell('1:1:4', { ref: { c: '曰日' } }))).toBeNull();
        expect(proposedChar(cell('1:1:5'))).toBeNull();
    });

    it('groupable：复审格、以前判过又切动了的格、切坏格、没有条目的格不收', () => {
        expect(groupable(withCands('1:1:1', '王'))).toBe(true);
        expect(groupable({ ...withCands('1:1:1', '王'), prior: { c: '玉' } })).toBe(false);
        expect(groupable({ ...withCands('1:1:1', '王'), note: '再看一次' })).toBe(false);
        expect(groupable({ ...withCands('1:1:1', '王'), stale: { c: '玉' } })).toBe(false);
        expect(groupable({ ...withCands('1:1:1', '王'), pendingReason: 'seg_defect' })).toBe(false);
        expect(groupable({ ...withCands('1:1:1', '王'), item: undefined })).toBe(false);
        expect(groupable({ ...withCands('1:1:1', '王'), why: ['ctx_oppose'] })).toBe(false);   // 前后文强烈反对，逐格看
        expect(whyLabels(['ctx_oppose'])).toEqual(['前后文更像另一个形近字']);
        expect(groupable(withCands('1:1:1', '〓'))).toBe(false);   // 占位符不是字
    });

    it('混用字（己已巳、日曰、未末、千干、戍戌、汨汩、冑胄、天夭、睢雎、予子）不进同字归并，仍逐格看', () => {
        for (const ch of [...'己已巳日曰未末千干戍戌汨汩冑胄天夭睢雎予子']) {
            expect(MIXED_USE_CHARS.has(ch)).toBe(true);
            expect(groupable(withCands('1:1:1', ch))).toBe(false);
        }
        const cells = [withCands('1:1:1', '曰'), withCands('1:1:2', '曰'), withCands('1:1:3', '己'), withCands('1:1:4', '己'), withCands('1:1:5', '羨'), withCands('1:1:6', '羨')];
        expect(sameCharGroups(cells as never, () => false).map(g => g.char)).toEqual(['羨']);
    });

    it('sameCharGroups：只留 ≥2 格的组，格多的在前、组内保持原顺序；skip 掉的不进', () => {
        const cells = [withCands('1:1:1', '羨'), withCands('1:1:2', '王'), withCands('1:1:3', '王'), withCands('1:1:4', '王'), withCands('1:1:5', '羨'), withCands('1:1:6', '頓'), { ...withCands('1:1:7', '王'), prior: { c: '玉' } }];
        const groups = sameCharGroups(cells as never, () => false);
        expect(groups.map(g => [g.char, g.items.map(c => c.a)])).toEqual([['王', ['1:1:2', '1:1:3', '1:1:4']], ['羨', ['1:1:1', '1:1:5']]]);
        const skipped = sameCharGroups(cells as never, c => c.a === '1:1:4' || c.a === '1:1:5');
        expect(skipped.map(g => [g.char, g.items.length])).toEqual([['王', 2]]);
    });

    it('parseCands：保留单字识别名次与把握（glyph_ocr）、字形库相似度 a，src 键里不再有 glyph_ocr', () => {
        const c = parseCands({ top: 3, list: [{ c: '從', src: { ref: 1 } }, { c: '从', src: { a: 0.9987, c: 0.98, glyph_ocr: { rank: 1, s: 0.9982 } } }, { c: '丛', src: { glyph_ocr: { rank: 'x', s: 2 } } }] })!;
        expect(c.list[1]).toMatchObject({ c: '从', ocr: { rank: 1, s: 0.9982 }, a: 0.9987 });
        expect(c.list[1].src).toEqual(['a', 'c']);
        expect(c.list[2].ocr).toBeUndefined();
    });

    it('evidenceDisputed：建议字来自参校本，而识别首选（把握≥0.95）或字形库相似度≥0.99 的首选是另一个字，这格不进组；建议字自己就是识别首选的不挡', () => {
        const mk = (a: string, list: unknown[]) => ({ ...cell(a), cands: { top: 3, list } });
        const ocr = (c: string, s: number, extra: Record<string, unknown> = {}) => ({ c, ocr: { rank: 1, s }, ...extra });
        expect(evidenceDisputed(mk('1:1:1', [{ c: '從' }, ocr('从', 0.998)]) as never)).toBe(true);            // 從 vs 识别 从
        expect(evidenceDisputed(mk('1:1:2', [ocr('从', 0.998), { c: '從' }]) as never)).toBe(false);           // 建议字就是识别首选
        expect(evidenceDisputed(mk('1:1:3', [{ c: '從' }, ocr('从', 0.7)]) as never)).toBe(false);             // 把握不高
        expect(evidenceDisputed(mk('1:1:4', [{ c: '從' }, { c: '从', a: 0.995 }]) as never)).toBe(true);        // 字形库首选
        expect(evidenceDisputed(mk('1:1:5', [{ c: '從', a: 0.994 }, { c: '从', a: 0.995 }]) as never)).toBe(false);   // 建议字自己同样像
        expect(evidenceDisputed(mk('1:1:6', [{ c: '從' }, { c: '从', a: 0.9 }]) as never)).toBe(false);
        expect(evidenceDisputed(cell('1:1:7', { c: '從' }) as never)).toBe(false);                           // 旧单没有分数不挡
        const cells = [mk('1:1:1', [{ c: '爾' }, ocr('尔', 0.99)]), mk('1:1:2', [{ c: '爾' }, ocr('尔', 0.99)]), mk('1:1:3', [{ c: '爾' }]), mk('1:1:4', [{ c: '爾' }])];
        expect(sameCharGroups(cells as never, () => false).map(g => g.items.map(c => c.a))).toEqual([['1:1:3', '1:1:4']]);
    });

    it('参校本字（整理本）与识别首选不同：不进组，不管候选先后；候选先后对建议字、分组、确认的字都没有影响', () => {
        const ocr1 = (c: string, s = 0.9) => ({ c, ocr: { rank: 1, s } });
        const ocr2 = (c: string, s = 0.5) => ({ c, ocr: { rank: 2, s } });
        const mk = (a: string, ref: string, list: unknown[]) => ({ ...cell(a), ref: { c: ref }, cands: { top: 3, list } });
        // 参校本 從、识别首选 从（把握只有 0.6，现有规则不挡）：无论 从 排第几都不进组
        const d1 = mk('1:1:1', '從', [{ c: '從', ...ocr2('從') }, ocr1('从', 0.6)]);
        const d2 = { ...d1, cands: { top: 3, list: [...d1.cands.list].reverse() } };
        expect(groupable(d1 as never)).toBe(false);
        expect(groupable(d2 as never)).toBe(false);
        // 参校本 美、识别首选也是美：成组；调换候选先后，建议字与分组不变
        const mkOk = (a: string, order: 'fwd' | 'rev') => {
            const l = [{ c: '美', ...ocr1('美', 0.9) }, ocr2('羨'), { c: '善' }];
            return mk(a, '美', order === 'fwd' ? l : [...l].reverse());
        };
        const fwd = [mkOk('1:1:1', 'fwd'), mkOk('1:1:2', 'fwd')], rev = [mkOk('1:1:1', 'rev'), mkOk('1:1:2', 'rev')];
        expect(proposedChar(fwd[0] as never)).toBe('美');
        expect(proposedChar(rev[0] as never)).toBe('美');
        const g = (cs: unknown[]) => sameCharGroups(cs as never, () => false).map(x => [x.char, x.items.map(c => c.a)]);
        expect(g(fwd)).toEqual([['美', ['1:1:1', '1:1:2']]]);
        expect(g(rev)).toEqual(g(fwd));
        // 确认出去的字相同，名次随各自的候选位置（fwd 第 1、rev 第 3）
        expect(groupPick(fwd[0] as never, '美')).toEqual({ src: 'cand', rank: 1 });
        expect(groupPick(rev[0] as never, '美')).toEqual({ src: 'cand', rank: 3 });
        // 识别首选没有落在候选里（参校字自己的识别名次不是 1）：也不进组
        expect(groupable(mk('1:1:3', '美', [{ c: '美' }, ocr2('羨')]) as never)).toBe(false);
    });

    it('有识别名次、没有参校本字的格不进组（没有第二路证据）；没有识别名次的书照旧按候选首位', () => {
        const noRef = { ...cell('1:1:1'), cands: { top: 3, list: [{ c: '美', ocr: { rank: 1, s: 0.99 } }, { c: '羨' }] } };
        expect(ocrUnbacked(noRef as never)).toBe(true);
        expect(groupable(noRef as never)).toBe(false);
        expect(groupable(withCands('1:1:2', '美', '羨') as never)).toBe(true);
        expect(refCharOf({ ...cell('1:1:3'), cands: { top: 3, list: [{ c: '羨' }, { c: '美', src: ['ref'] }] } } as never)).toBe('美');
        expect(refCharOf(cell('1:1:4', { ref: { c: '曰日' } }) as never)).toBeNull();
    });

    it('字表 GROUP_EXCLUDED_CHARS：建议字是「從」的格整个不进组，不管候选里有没有「从」', () => {
        expect(GROUP_EXCLUDED_CHARS.has('從')).toBe(true);
        expect(groupable(withCands('1:1:1', '從', '久') as never)).toBe(false);
        expect(sameCharGroups([withCands('1:1:1', '從'), withCands('1:1:2', '從')] as never, () => false)).toEqual([]);
        expect(groupable(withCands('1:1:1', '爾') as never)).toBe(true);
    });

    it('groupPick：字在这格候选里排第几就是第几名；不在候选里的看是不是机器读字；己已巳卡取组内字的序', () => {
        expect(groupPick(withCands('1:1:1', '甲', '乙', '曰') as never, '曰')).toEqual({ src: 'cand', rank: 3 });
        expect(groupPick(cell('1:1:2', { c: '曰' }) as never, '曰')).toEqual({ src: 'machine' });
        expect(groupPick(cell('1:1:3', { c: '日' }) as never, '曰')).toEqual({ src: 'custom' });
        expect(groupPick(cell('1:1:4', { c: '已', pendingReason: 'hard_pair', grp: { m: ['己', '已', '巳'] } }) as never, '巳')).toEqual({ src: 'cand', rank: 3 });
    });
});

describe('submitReviewBatch', () => {
    const d = (a: string, char: string) => ({ book: 'b1', vol: 'vol01', a, choice: 'char' as const, char, item: 'pi_000000000001', t: 1_700_000_000_000 });
    const resp = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    it('一个请求交整批，aid 在顶层，每票带自己的 t；逐票回结果', async () => {
        const f = jest.fn(async () => resp(200, { success: false, results: [{ ok: true }, { ok: false, error: 'item 无效' }] }));
        const r = await submitReviewBatch([d('1:1:1', '曰'), d('1:1:2', '曰')], 'aid1', f as unknown as typeof fetch);
        expect(r).toEqual([null, 'item 无效']);
        expect(f).toHaveBeenCalledTimes(1);
        const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
        expect(body.aid).toBe('aid1');
        expect(body.votes.map((v: { a: string; t: number }) => [v.a, v.t])).toEqual([['1:1:1', 1_700_000_000_000], ['1:1:2', 1_700_000_000_000]]);
    });
    it('429 不重试、整批同一条文案；5xx 与断网整批重试一次；超过一批上限不发', async () => {
        const f429 = jest.fn(async () => resp(429, {}));
        expect(await submitReviewBatch([d('1:1:1', '曰')], 'a', f429 as unknown as typeof fetch, 1000, 0)).toEqual(['提交太频繁，请稍后再试']);
        expect(f429).toHaveBeenCalledTimes(1);
        const f500 = jest.fn().mockResolvedValueOnce(resp(500, { error: '服务器错误' })).mockResolvedValueOnce(resp(200, { success: true, results: [{ ok: true }] }));
        expect(await submitReviewBatch([d('1:1:1', '曰')], 'a', f500 as unknown as typeof fetch, 1000, 0)).toEqual([null]);
        expect(f500).toHaveBeenCalledTimes(2);
        const fNet = jest.fn(async () => { throw new Error('x'); });
        expect((await submitReviewBatch([d('1:1:1', '曰'), d('1:1:2', '曰')], 'a', fNet as unknown as typeof fetch, 1000, 0)).every(e => /网络/.test(e ?? ''))).toBe(true);
        expect(fNet).toHaveBeenCalledTimes(2);
        const many = Array.from({ length: 51 }, (_, i) => d(`1:1:${i + 1}`, '曰'));
        const fNone = jest.fn();
        expect((await submitReviewBatch(many, 'a', fNone as unknown as typeof fetch))[0]).toMatch(/最多/);
        expect(fNone).not.toHaveBeenCalled();
    });
});

describe('真实 guji-cord 形状（96mid1ogzk vol02 第 3 页节选）', () => {
    const real = {
        $schema: 'https://open-guji.org/schema/cord/v0.1.json', book_id: '96mid1ogzk', volume: 2,
        pages: [
            { page: 1, image: { width: 957, height: 1359 }, canvas: { id: 'https://data.kaiyuanguji.com/iiif/96mid1ogzk/canvas/02/0001', seq: '0001', width: 957, height: 1359 }, cells: [] },
            { page: 3, image: { width: 2345, height: 3122 }, canvas: { id: 'https://data.kaiyuanguji.com/iiif/96mid1ogzk/canvas/02/0003', seq: '0003', width: 2345, height: 3122 },
              cells: [{ a: '3:1:1', box: [1862, 332, 163, 128], id: 'gdgzygfc5gy' }, { a: '3:1:2', box: [1858, 451, 163, 131], id: 'gmzn45qh7xw' }],
              marks: [{ kind: 'blank', slot: 3, col: 1, box: [1, 2, 3, 4] }] },
        ],
    };
    it('取到 xywh 框、四位 seq 字符串与 canvas 宽', () => {
        const c = parseCord(real);
        expect(c.boxes.get('3:1:2')).toEqual([1858, 451, 163, 131]);
        expect(c.pages.get(3)).toEqual({ seq: '0003', width: 2345, height: 3122 });
        expect(resolveCrop({ a: '3:1:1' }, c)).toEqual({ box: [1862, 332, 163, 128], seq: '0003', canvasWidth: 2345, canvasHeight: 3122, boxFrom: 'cord' });
    });
    it('marks 里的非字格不当作字格', () => {
        expect(parseCord(real).boxes.size).toBe(2);
    });

    it('parseCord 从 canvas id 取 IIIF 册目录（01，不是 URL 的 vol01）', () => {
        const c = parseCord({ pages: [{ page: 1, canvas: { id: 'https://data.kaiyuanguji.com/iiif/96mid1ogzk/canvas/01/0001', seq: '0001', width: 957 }, cells: [] }] });
        expect(c.iiifVol).toBe('01');
        expect(parseCord({ pages: [] }).iiifVol).toBeNull();
    });
});

describe('guji-proof/0.2 新字段（GUJI-557）', () => {
    it('0.1 数据一个新字段都没有，照旧可用', () => {
        const r = parsePending(pending);
        expect(r.cells[0]).toEqual({ a: '3:1:2', c: '天', cand: [{ c: '夭', src: ['lib'] }, { c: '天', src: ['ocr'] }] });
        expect(r.cells[0].img).toBeUndefined();
        expect(preselect(r.cells[0])).toBeNull();
    });

    it('全字段解析；类型不对的键各自丢弃，不连累其他键', () => {
        const e = parseExtras({
            why: ['a_code', 3, ''], cls: 'replace_align', lib_top: [{ c: '己', s: 0.91 }, { c: 5, s: 1 }, { c: '已' }],
            lib: { verdict: 'ok', cov: 0.9, wmax: 'x' }, ctx: { c: '巳', margin: 0.2, src: 'm' }, ref: { c: '己', op: 'coord' },
            ocr: [{ c: '己', src: 'a' }, { src: 'b' }], stale: { c: '已', state: 'stale' }, occ: { c: '印', ref_blank: true },
            img: { s: 'p0009.webp', x: 0, y: 96, w: 96, h: 96 }, ex: { 己: [{ s: 'ex-1.webp', x: 0, y: 0, w: 96, h: 96 }] },   // 旧单还带这两个键：不再读
        });
        expect(e.why).toEqual(['a_code']);
        expect(e.libTop).toEqual([{ c: '己', s: 0.91 }]);
        expect(e.lib).toEqual({ verdict: 'ok', cov: 0.9 });
        expect(e.ocr).toEqual([{ c: '己', src: 'a' }]);
        expect(e.occ).toEqual({ c: '印', refBlank: true });
        expect('img' in e).toBe(false);          // 不再用单格图、例字（2026-12-04）
        expect('ex' in e).toBe(false);
    });

    it('alt（相似字）：逐项容错、去重、最多 30 个；旧单带的字形图 g 不再读', () => {
        const items = [
            { c: '𡚁', s: 0.91, p: '弊', src: 'v,zi', g: { s: 'alt-001.webp', x: 0, y: 0, w: 96, h: 96 } },
            { c: '弊', s: 0.88, p: '弊', src: 'piv', g: { s: '../x.webp', x: 0, y: 0, w: 96, h: 96 } },
            { c: '𡚁', s: 0.5 }, { c: '两字' }, { s: 1 }, 'x',
            ...Array.from({ length: 40 }, (_, i) => ({ c: String.fromCodePoint(0x4e00 + i) })),
        ];
        const alt = parseExtras({ alt: items }).alt ?? [];
        expect(alt[0]).toEqual({ c: '𡚁', s: 0.91, p: '弊', src: 'v,zi' });
        expect(alt[1]).toEqual({ c: '弊', s: 0.88, p: '弊', src: 'piv' });
        expect(alt.filter(a => a.c === '𡚁')).toHaveLength(1);
        expect(alt).toHaveLength(ALT_MAX);
        expect(parseExtras({ alt: 'x' }).alt).toBeUndefined();
        expect(parseExtras({ alt: [] }).alt).toBeUndefined();
    });

    it('不是对象就是空', () => {
        expect(parseExtras('x')).toEqual({});
    });

    it('复审格：note 截到 200 字，prior 要有字才收', () => {
        const e = parseExtras({ note: '旧裁 山，新票 由，请定', prior: { c: '山', id: 'ev1', ts: '2026-10-22T08:00:00Z' } });
        expect(e.note).toBe('旧裁 山，新票 由，请定');
        expect(e.prior).toEqual({ c: '山', id: 'ev1', ts: '2026-10-22T08:00:00Z' });
        expect(parseExtras({ note: 'x'.repeat(300) }).note?.length).toBe(200);
        expect(parseExtras({ prior: { id: 'ev1' } }).prior).toBeUndefined();
        expect(parseExtras({ note: 3 }).note).toBeUndefined();
    });

    it('parsePending 带出 0.2 字段（规范键 cell）', () => {
        const r = parsePending({ rev: 'r2', cells: [{ cell: '9:7:17', review: 'pending', img: { s: 'p0009.webp', x: 0, y: 0, w: 96, h: 96 }, why: ['none'] }] });
        expect('img' in r.cells[0]).toBe(false);
        expect(r.cells[0].why).toEqual(['none']);
    });

    it('why：已知码映射中文短语，未知码显示「其他疑点」不露原码', () => {
        expect(whyLabel('none')).not.toBe('none');
        for (const code of ['near_form', 'ctx_garble_shape', 'replace_align', 'context_vs_ref', 'iron_ex_missing', 'context_blank_cell']) expect(whyLabel(code)).not.toBe(code);
        expect(whyLabel('some_future_code')).toBe('其他疑点');
        expect(whyLabel('vision_flag')).not.toMatch(/[A-Za-z]/);
        expect(whyLabels(['none', 'ctx_garble_shape', 'vision_flag'])).toEqual(['和本书别处字形都不像', '看图复核认为字可能错了']);
        expect(whyLabels(['none'])).toEqual(['机器没把握']);
        expect(whyLabels(['context_narrow_col', 'context_narrow_slice'])).toHaveLength(1);
    });

    it('候选取 cand 与 lib_top 前 3 的并集、最多显示 3 个并带库分数，多的进「更多」', () => {
        const { top, more } = shownCandidates({
            a: '1:1:1', cand: [{ c: '己' }, { c: '已' }],
            libTop: [{ c: '已', s: 0.9 }, { c: '巳', s: 0.8 }, { c: '以', s: 0.7 }, { c: '目', s: 0.6 }],
        });
        expect(top.map(x => x.c)).toEqual(['己', '已', '巳']);
        expect(top[1].score).toBe(0.9);
        expect(more.map(x => x.c)).toEqual(['以']);
    });

    it('cands/1：序号即名次、前 top 个显示其余进「更多」；有 cands 就不再看 cand／lib_top', () => {
        const cands = parseCands({ v: 'cands/1', by: 'cv0.9.12 fuse=f1', top: 3, list: [
            { c: '臼', p: 0.4, src: { ref: 1, a: 1 } }, { c: '曰', src: { a: 1, ctx: 1 } }, { c: '日' }, { c: '白' }, { c: '曰' }, { c: '臼曰' }, { c: '目', p: 2 }], p_other: null });
        expect(cands?.list.map(x => x.c)).toEqual(['臼', '曰', '日', '白', '目']);   // 重复字、多字、脏数据丢掉
        expect(cands?.list[0]).toEqual({ c: '臼', p: 0.4, src: ['ref', 'a'], a: 1 });
        expect(cands?.list[4].p).toBeUndefined();   // p 越界不收
        const { top, more } = shownCandidates({ a: '1:1:1', cands, cand: [{ c: '以' }], libTop: [{ c: '日', s: 0.9 }] });
        expect(top.map(x => x.c)).toEqual(['臼', '曰', '日']);
        expect(top[0].src).toEqual(['ref', 'a']);   // 来源键全带（卡上来源小词用）
        expect(top[2].score).toBe(0.9);   // 库分数仍按字带上
        expect(more.map(x => x.c)).toEqual(['白', '目']);
    });

    it('parseExtras 读 cands；版本不认、没有有效字都当没有，回退旧候选', () => {
        expect(parseExtras({ cands: { v: 'cands/1', top: 2, list: [{ c: '甲' }, { c: '乙' }] } }).cands).toMatchObject({ top: 2 });
        expect(parseExtras({ cands: { v: 'cands/9', list: [{ c: '甲' }] } }).cands).toBeUndefined();
        expect(parseExtras({ cands: { v: 'cands/1', list: [{ c: 'ab' }] } }).cands).toBeUndefined();
        expect(shownCandidates({ a: 'x', libTop: [{ c: '曰', s: 0.9 }] }).top.map(x => x.c)).toEqual(['曰']);
        // 没有任何候选时，AI 倾向字补成候选（来源 AI 文意）；有候选时不补
        const aiOnly = shownCandidates({ a: 'x', c: '瀧', ai: { c: '隴', k: 'mid' } } as never).top;
        expect(aiOnly.map(x => x.c)).toEqual(['隴']);
        expect(candSourceWord(aiOnly[0], { a: 'x', c: '瀧' } as never)).toBe('AI 文意');
        expect(shownCandidates({ a: 'x', ai: { c: '隴' }, libTop: [{ c: '曰', s: 0.9 }] } as never).top.map(x => x.c)).toEqual(['曰']);
    });

    it('点 cands 候选时随票带 cands_by；点别处不带', () => {
        expect(pickFields({ src: 'cand', rank: 2 }, 'cv0.9.12 fuse=f1')).toEqual({ pick_src: 'cand', pick_rank: 2, cands_by: 'cv0.9.12 fuse=f1' });
        expect(pickFields({ src: 'alt', rank: 2 }, 'x')).toEqual({ pick_src: 'alt', pick_rank: 2 });
        expect(pickFields({ src: 'cand', rank: 1 })).toEqual({ pick_src: 'cand', pick_rank: 1 });
        expect(pickFields({ src: 'cand', rank: 4 }, undefined, false)).toEqual({ pick_src: 'cand', pick_rank: 4, pick_shown: false });
        expect(pickFields({ src: 'alt', rank: 2 }, undefined, true)).toEqual({ pick_src: 'alt', pick_rank: 2 });
    });

    it('参校本字排第一、带来源，同字合并（GUJI-683）', () => {
        const { top } = shownCandidates({
            a: '1:1:1', ref: { c: '臼' }, cand: [{ c: '曰', src: ['lib'] }, { c: '臼', src: ['ocr'] }],
            libTop: [{ c: '曰', s: 0.9 }, { c: '日', s: 0.8 }],
        });
        expect(top.map(x => x.c)).toEqual(['臼', '曰', '日']);
        expect(top[0].src).toEqual(['ref', 'ocr']);
        expect(top[1].score).toBe(0.9);
        // ref 不是单个字（脏数据）就不当候选
        expect(shownCandidates({ a: 'x', ref: { c: '臼曰' }, libTop: [{ c: '曰', s: 0.9 }] }).top.map(x => x.c)).toEqual(['曰']);
    });

    it('「文意猜测」只是字形库首选的回声、或原因说上下文不可信时不显示；「看不出」照显示', () => {
        const libTop = [{ c: '曰', s: 0.9 }];
        expect(ctxWorthShowing({ a: 'x', ctx: { c: '曰' }, libTop })).toBe(false);
        expect(ctxWorthShowing({ a: 'x', ctx: { c: '臼' }, libTop })).toBe(true);
        expect(ctxWorthShowing({ a: 'x', ctx: { c: '臼' }, libTop, why: ['ctx_garble_shape'] })).toBe(false);
        expect(ctxWorthShowing({ a: 'x', ctx: { c: '' }, libTop })).toBe(true);
        expect(ctxWorthShowing({ a: 'x', libTop })).toBe(false);
        // 点校倾向字：即使和库首位相同、或有 ctx_garble，也显示
        expect(ctxWorthShowing({ a: 'x', ctx: { c: '曰', src: 'punct_llm' }, libTop, why: ['ctx_garble_shape'] })).toBe(true);
    });

    it('阅读页横幅：总表列了按 n；取到总表却没列就不请；取不到总表才看 book-text 的待审单（GUJI-683）', () => {
        const idx = { b1: { '001': { rev: 'r', n: 3 }, '002': { rev: 'r', n: 0 } } };
        const ch = { file: '004.char.json', proofing: true };
        expect(proofInvite(idx, 'b1', '001', ch)).toBe('yes');
        expect(proofInvite(idx, 'b1', '002', ch)).toBe('no');
        expect(proofInvite(idx, 'b1', '004', ch)).toBe('no');
        expect(proofInvite(null, 'b1', '004', ch)).toBe('no');
        expect(proofInvite(null, 'b1', '004', { ...ch, pending_file: '004.pending.json' })).toEqual({ pendingFile: '004.pending.json' });
        expect(proofInvite(null, 'b1', '004', { file: '004.char.json', pending_file: '004.pending.json' })).toBe('no');
    });

    it('预勾：只有 stale 预选其字；occ 不预选', () => {
        expect(preselect({ a: 'x', stale: { c: '已' } })).toEqual({ choice: 'char', char: '已' });
        expect(preselect({ a: 'x', occ: { refBlank: true } })).toBeNull();
        expect(preselect({ a: 'x', stale: { c: '已' }, occ: {} })).toEqual({ choice: 'char', char: '已' });
        expect(preselect({ a: 'x' })).toBeNull();
    });
});

describe('上下文（char_file 阅读顺序）', () => {
    // 文件里页、列故意乱序：阅读顺序按页升序、列升序（右→左），列内照文件顺序
    const charRaw = { pages: [
        { page: 10, columns: [{ col: 1, cells: [{ a: '10:1:1', c: '丙' }] }] },
        { page: 9, columns: [
            { col: 2, cells: [{ a: '9:2:1', c: '乙' }, { a: '9:2:2a', c: '小' }, { a: '9:2:2b', c: '注' }] },
            { col: 1, cells: [{ a: '9:1:1', c: '甲' }, { a: 'bad', c: '×' }, { a: '9:1:2' }] },
        ] },
        null,
    ] };
    const order = readingOrder(charRaw);
    it('有表格的页照文件先后：表后面的正文列号小，也排在表后面；没有表格的页照旧按列号', () => {
        const col = (n: number, c: string, kind?: string) => ({ col: n, ...(kind ? { kind, tab: 1 } : {}), cells: c ? [{ a: `1:${n}:1`, c }] : [] });
        const text = (columns: unknown[]) => readingOrder({ pages: [{ page: 1, columns }] }).map(x => x.c).join('');
        expect(text([col(1010101, '甲', 'table'), col(1010102, '', 'table'), col(1010103, '乙', 'table'), col(5, '丙')])).toBe('甲乙丙');
        expect(text([col(2, '乙'), col(1, '甲')])).toBe('甲乙');
    });
    it('跨列跨页排好，坏格号跳过，缺字记空串', () => {
        expect(order.map(s => s.a)).toEqual(['9:1:1', '9:1:2', '9:2:1', '9:2:2a', '9:2:2b', '10:1:1']);
        expect(order[1].c).toBe('');
    });
    it('前后各取 n 个，跨列、跨页补；不在顺序里返回 null', () => {
        const pos = positionIndex(order);
        const ctx = contextAround(order, pos, '9:2:1', 2)!;
        expect(ctx.before.map(s => s.c)).toEqual(['甲', '']);
        expect(ctx.after.map(s => s.c)).toEqual(['小', '注']);
        expect(contextAround(order, pos, '10:1:1', 3)!.after).toEqual([]);
        expect(contextAround(order, pos, '1:1:1')).toBeNull();
    });
    it('抬头格（末位 -1）留在阅读顺序里，排在本列第一格之前', () => {
        const o = readingOrder({ pages: [{ page: 43, columns: [{ col: 7, cells: [{ a: '43:7:-1', c: '玉' }, { a: '43:7:1', c: '甲' }] }] }] });
        expect(o.map(s => s.a)).toEqual(['43:7:-1', '43:7:1']);
    });
    it('标点挂到字位：before 挂字前、after 挂字后；分段、标题不挂；有 u 按 u 找格', () => {
        const ch = { pages: [{ page: 9, columns: [{ col: 1, cells: [{ a: '9:1:1', c: '甲', u: 1 }, { a: '9:1:2', c: '乙', u: 2 }, { a: '9:1:3', c: '丙', u: 3 }] }] }] };
        const o = attachPunct(readingOrder(ch), { punctuations: [
            { mark: '「', kind: 'point', pos: 'before', anchor: '9:1:1', u: 1 },
            { mark: '，', kind: 'point', pos: 'after', anchor: 'stale', u: 2 },
            { mark: '。', kind: 'point', pos: 'after', anchor: '9:1:3', u: 3 },
            { mark: '」', kind: 'point', pos: 'after', anchor: '9:1:3', u: 3 },
            { mark: '\n\n', kind: 'break', pos: 'after', anchor: '9:1:1', u: 1 },
            { mark: '#', kind: 'heading', pos: 'before', anchor: '9:1:2', u: 2 },
            { mark: '，', kind: 'point', pos: 'after', u: 99 },
            null,
        ] }, ch);
        expect(o.map(s => `${s.pre ?? ''}${s.c}${s.post ?? ''}`).join('')).toBe('「甲乙，丙。」');
        const ctx = contextAround(o, positionIndex(o), '9:1:2', 1)!;
        expect(ctx.self?.post).toBe('，');
    });
    it('char 没上 u：按 anchor 找格；没有标点数据原样返回', () => {
        const ch = { pages: [{ page: 9, columns: [{ col: 1, cells: [{ a: '9:1:1', c: '甲' }, { a: '9:1:2', c: '乙' }] }] }] };
        const base = readingOrder(ch);
        expect(attachPunct(base, { punctuations: [{ mark: '，', kind: 'point', pos: 'after', anchor: '9:1:1' }] }, ch)[0].post).toBe('，');
        expect(attachPunct(base, null, ch)).toBe(base);
        expect(attachPunct(base, { punctuations: 'x' }, ch)).toBe(base);
    });
    it('坏数据不抛', () => {
        expect(readingOrder(null)).toEqual([]);
        expect(readingOrder({ pages: 'x' })).toEqual([]);
    });
    it('pageColOf 认夹注半格', () => {
        expect(pageColOf('90:1:3a')).toEqual([90, 1]);
        expect(pageColOf('x')).toBeNull();
        expect(pageColOf('43:7:-1')).toEqual([43, 7]);
        expect(pageColOf('96mid1ogzk|43:7:-1')).toEqual([43, 7]);
        expect(pageColOf('43:7:--1')).toBeNull();
    });
});

describe('机器判读标签', () => {
    it('类别用大白话，未知类别原样', () => {
        expect(classLabel('replace_align').name).toBe('参校本改过字');
        expect(classLabel('lib_miss').hint).toContain('生僻字');
        expect(classLabel('future')).toEqual({ name: 'future' });
        expect(classLabel('seg_defect').name).toBe('切坏格');
        expect(whyLabel('seg_defect')).toContain('书影');
        expect(whyLabel('symbol')).toBe('可能是符号');
    });
    it('原因码全是中文，不含英文和术语', () => {
        for (const code of ['none', 'near_form', 'ctx_garble_shape', 'replace_align', 'iron_ex_missing', 'context_vs_ref', 'vision_flag', 'nonchar', 'unknown_x']) {
            expect(whyLabel(code)).not.toMatch(/[A-Za-z]/);
            expect(whyLabel(code)).not.toMatch(/铁证|载体|墨形|cov/);
        }
    });
    it('参校本对位方式：未知的不显示原码', () => {
        expect(refOpLabel('replace')).toContain('改过字');
        expect(refOpLabel('coord')).toBe('');
    });
    it('cls_sub 读进 clsSub', () => {
        expect(parseExtras({ cls: 'replace_align', cls_sub: 'manual' }).clsSub).toBe('manual');
    });
});

describe('COS 上的待审单（中心库发布）', () => {
    const res = (status: number, body?: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
    beforeEach(() => resetProofIndexCache());

    it('总表解析与各章状态', () => {
        const idx = parseProofIndex({ books: { b1: { '001': { rev: '001-r3', n: 4 }, '002': { n: 0 }, bad: { n: 'x' } } } });
        expect(idx).toEqual({ b1: { '001': { n: 4 }, '002': { n: 0 } } });   // 旧总表里的 rev 不读
        expect(proofState(idx, 'b1', '001')).toBe('open');
        expect(proofState(idx, 'b1', '002')).toBe('done');
        expect(proofState(idx, 'b1', '003')).toBe('unknown');
        expect(proofState(null, 'b1', '001')).toBe('unknown');
        expect(parseProofIndex({})).toBeNull();
    });
    it('总表只取一次；取不到给 null', async () => {
        const f = jest.fn(async () => res(200, { books: { b1: { '001': { rev: 'r', n: 1 } } } }));
        await loadProofIndex(f as unknown as typeof fetch, 'https://x/proof');
        await loadProofIndex(f as unknown as typeof fetch, 'https://x/proof');
        expect(f).toHaveBeenCalledTimes(1);
        expect(f).toHaveBeenCalledWith('https://x/proof/index.json');
        resetProofIndexCache();
        expect(await loadProofIndex((async () => res(404)) as unknown as typeof fetch)).toBeNull();
        resetProofIndexCache();
        expect(await loadProofIndex((async () => { throw new Error('net'); }) as unknown as typeof fetch)).toBeNull();
    });
    it('loadPendingDoc：只读 /api/pending；没有、坏了、读不到都给 null，不退回 COS；坏参数不发请求', async () => {
        const doc = { cells: [{ cell: '1:1:1' }] };
        const f1 = jest.fn(async () => res(200, doc));
        expect(await loadPendingDoc('b1', '001', f1 as unknown as typeof fetch)).toEqual(doc);
        expect(f1).toHaveBeenCalledWith('/api/pending?book=b1&vol=001');
        expect(f1).toHaveBeenCalledTimes(1);
        for (const bad of [async () => res(404), async () => res(200, { success: false })]) {
            const f = jest.fn(bad);
            expect(await loadPendingDoc('b1', '001', f as unknown as typeof fetch)).toBeNull();
            expect(f).toHaveBeenCalledTimes(1);          // 确定没有：只问一次接口，没有第二次去 COS
        }
        // 暂时读不到（网络错、503）：再取一次接口（仍然只问 /api/pending），仍失败给 null；重试取到就用
        for (const bad of [async () => { throw new Error('net'); }, async () => res(503)]) {
            const f = jest.fn(bad);
            expect(await loadPendingDoc('b1', '001', f as unknown as typeof fetch)).toBeNull();
            expect(f).toHaveBeenCalledTimes(2);
        }
        let k = 0;
        const flaky = jest.fn(async () => (++k === 1 ? res(503) : res(200, doc)));
        expect(await loadPendingDoc('b1', '001', flaky as unknown as typeof fetch)).toEqual(doc);
        expect(flaky).toHaveBeenCalledTimes(2);
        const f5 = jest.fn(async () => res(200, doc));
        expect(await loadPendingDoc('b/1', '001', f5 as unknown as typeof fetch)).toBeNull();
        expect(f5).not.toHaveBeenCalled();
    });
    it('loadProofing：COS 有待审单就用它，章按文件名找（不看 proofing 标记）', async () => {
        const index = { chapters: [{ file: '001', title: '卷首', cord_file: '001.cord.json' }] };
        const getFile = jest.fn(async () => cord);
        const r = await loadProofing({
            getManifest: async () => ({ versions: [{ key: 'default' }] }), getIndex: async () => index, getFile,
            getCosPending: async () => pending,
        }, 'b1', '001');
        expect(r.status).toBe('ok');
        if (r.status !== 'ok') return;
        expect(r.pendingFile).toBe('001.pending.json');
        expect(r.chapterTitle).toBe('卷首');
        expect('rev' in r.pending).toBe(false);
        expect(getFile.mock.calls.map(c => (c as unknown[])[2])).toEqual(['001.cord.json']);
        expect(pickChapterByStem(index, '002')).toBeNull();
    });
    it('loadProofing：现拼单子没有就是 none，不退回 book-text 的 pending_file；目录里没这章也给待审单', async () => {
        const index = { chapters: [{ file: 'vol01.json', vol: 'vol01', proofing: true, pending_file: 'vol01.pending.json' }] };
        const getFile = jest.fn(async () => pending);
        const base = { getManifest: async () => ({ versions: [{ key: 'default' }] }), getIndex: async () => index, getFile };
        const r1 = await loadProofing({ ...base, getCosPending: async () => null }, 'b1', 'vol01');
        expect(r1.status).toBe('none');
        expect(getFile).not.toHaveBeenCalled();
        const r2 = await loadProofing({ ...base, getManifest: async () => { throw new Error('x'); }, getCosPending: async () => pending }, 'b1', '009');
        expect(r2.status === 'ok' && r2.cord).toBeNull();
    });
});

describe('pending_reason（待审原因，cv review/pending_reason.py）', () => {
    it('认得的值原样带出，认不出的按 unknown', async () => {
        const { parseExtras, reasonGroupKey, reasonGroupLabel, isSegDefect } = await import('../proofing');
        const a = parseExtras({ pending_reason: 'group_abstain', pending_reason_detail: 'fc', cls: 'near_form' });
        expect(a.pendingReason).toBe('group_abstain');
        expect(a.pendingReasonDetail).toBe('fc');
        expect(reasonGroupKey(a)).toBe('r:group_abstain');
        expect(reasonGroupLabel('r:group_abstain').name).toBe('形近字·没把握');
        expect(parseExtras({ pending_reason: 'no_such' }).pendingReason).toBe('unknown');
        expect(parseExtras({ pending_reason: 3 }).pendingReason).toBe('unknown');
        expect(isSegDefect({ pendingReason: 'seg_defect' })).toBe(true);
    });
    it('老单没有 pending_reason 时退回 cls', async () => {
        const { parseExtras, reasonGroupKey, reasonGroupLabel } = await import('../proofing');
        const b = parseExtras({ cls: 'occluded' });
        expect(b.pendingReason).toBeUndefined();
        expect(reasonGroupKey(b)).toBe('occluded');
        expect(reasonGroupLabel('occluded').name).toBe('有遮挡');
        expect(reasonGroupKey({})).toBe('other');
    });
    it('筛选大类：新单按 category、老单按 cls，认不出归其他', async () => {
        const { actionGroupKey } = await import('../proofing');
        expect(actionGroupKey({ pendingReason: 'ref_gap' })).toBe('ref');
        expect(actionGroupKey({ pendingReason: 'ref_lacuna' })).toBe('ref');
        expect(actionGroupKey({ pendingReason: 'hard_pair' })).toBe('near');
        expect(actionGroupKey({ pendingReason: 'group_abstain' })).toBe('near');
        expect(actionGroupKey({ pendingReason: 'garble_gate' })).toBe('glyph');
        expect(actionGroupKey({ pendingReason: 'symbol_cell' })).toBe('glyph');
        expect(actionGroupKey({ pendingReason: 'seg_defect' })).toBe('seg');
        expect(actionGroupKey({ pendingReason: 'variant_pair' })).toBe('variant');
        expect(actionGroupKey({ pendingReason: 'unknown' })).toBe('other');
        expect(actionGroupKey({ cls: 'other' })).toBe('other');
        expect(actionGroupKey({ cls: 'lib_miss' })).toBe('glyph');
        expect(actionGroupKey({ cls: 'weird' })).toBe('other');
        expect(actionGroupKey({})).toBe('other');
    });
    it('遮挡格快速确认：新单按 pending_reason 认，参校本缺的不快速确认', async () => {
        const { quickPick } = await import('../proofing');
        const base = { ref: { c: '春' } } as any;
        expect(quickPick({ ...base, pendingReason: 'occluded_with_ref' })).toEqual({ group: 'occluded', char: '春' });
        expect(quickPick({ ...base, pendingReason: 'occluded_no_ref' })).toBeNull();
        expect(quickPick({ ...base, cls: 'occluded' })).toEqual({ group: 'occluded', char: '春' });
        expect(quickPick({ ...base, cls: 'occluded', occ: { refBlank: true } })).toBeNull();
        expect(quickPick({ ...base, pendingReason: 'hard_pair' })).toBeNull();
    });
});


describe('sent（点校标点专名号句子）', () => {
    const base = { rev: 'vol01-r1', cells: [{ cell: '1:1:2', review: 'pending' }] };
    const sent = (over: object = {}) => ({ t: '甲乙丙', at: '1:1:1', n: 3, cells: ['1:1:1', '1:1:2', '1:1:3'], h: 'x', marks: [{ kind: 'punct', ch: '「', pos: 0 }, { kind: 'entity', type: 'person', start: 0, end: 2, status: 'matched' }, { kind: 'punct', ch: '。', pos: 3 }], ...over });
    it('按格号挂到待审格上', () => {
        const c = parsePending({ ...base, sent: [sent()] }).cells[0];
        expect(c.sent?.t).toBe('甲乙丙');
        expect(c.sent?.marks).toHaveLength(3);
    });
    it('格数与字数对不上、或没有 sent 时不挂', () => {
        expect(parsePending({ ...base, sent: [sent({ cells: ['1:1:2'] })] }).cells[0].sent).toBeUndefined();
        expect(parsePending(base).cells[0].sent).toBeUndefined();
    });
    it('越界的标记丢弃', () => {
        const c = parsePending({ ...base, sent: [sent({ marks: [{ kind: 'punct', ch: '。', pos: 9 }, { kind: 'entity', type: 'x', start: 2, end: 9 }] })] }).cells[0];
        expect(c.sent?.marks).toEqual([]);
    });
});


describe('AI 三层摘要 ai', () => {
    it('缺省不出；字段容错；链接只收 http(s)', () => {
        expect(parseExtras({}).ai).toBeUndefined();
        expect(parseExtras({ ai: { c: '甲' } }).ai).toBeUndefined();   // 没有一句话结论就不显示
        const ai = parseExtras({
            dnote: '旧', ai: {
                c: '由', k: 'high', st: 'released', lv: 'L2', s: '倾向由', d: '详情',
                log: [{ src: '维基', r: '同字', t: '见', u: 'https://a/b' }, { src: 'x', r: '乱写', t: 'y' }, { src: 'z', r: '查无', t: 'q', u: 'javascript:1' }],
                refs: [{ u: 'https://a/b', t: '甲' }, { u: 'ftp://x' }],
            },
        }).ai!;
        expect(ai).toMatchObject({ c: '由', k: 'high', st: 'released', lv: 'L2', s: '倾向由', d: '详情' });
        expect(ai.log).toEqual([{ src: '维基', r: '同字', t: '见', u: 'https://a/b' }, { src: 'z', r: '查无', t: 'q' }]);
        expect(ai.refs).toEqual([{ u: 'https://a/b', t: '甲' }]);
    });
});

describe('ai.out_of_cands 与 released', () => {
    it('out_of_cands 读成 oot；released 只收有 u 和有效 ai 的', () => {
        expect(parseExtras({ ai: { s: '倾向由', out_of_cands: true } }).ai?.oot).toBe(true);
        expect(parseExtras({ ai: { s: '倾向由' } }).ai?.oot).toBeUndefined();
        const p = parsePending({ cells: [], released: [{ u: 7, ai: { s: '同字', st: 'released' } }, { u: 'x', ai: { s: 'a' } }, { u: 8 }, { u: 9, book: 'b1', ai: { s: 'x' } }] });
        expect(p.released).toEqual([{ u: 7, ai: { s: '同字', st: 'released' } }, { u: 9, book: 'b1', ai: { s: 'x' } }]);
        expect(parsePending({ cells: [] }).released).toEqual([]);
    });
});

describe('点校查证备注与来源链接', () => {
    it('refs 只收 http(s)、最多 5 条；dnote 透传', () => {
        const ex = parseExtras({ dnote: '查不到', refs: [{ u: 'https://a/b', t: '甲' }, { u: 'javascript:1', t: 'x' }, ...Array.from({ length: 8 }, (_, i) => ({ u: `https://e/${i}` }))] });
        expect(ex.dianNote).toBe('查不到');
        expect(ex.refs).toHaveLength(5);
        expect(ex.refs?.[0]).toEqual({ u: 'https://a/b', t: '甲' });
        expect(ex.refs?.every(r => r.u.startsWith('https://'))).toBe(true);
    });
});

describe('合审组合键与目录', () => {
    it('rawA 去掉「册|」前缀，单册格号原样', async () => {
        const { rawA, mergedKey, pageColOf } = await import('../proofing');
        expect(rawA(mergedKey('005', '9:7:17'))).toBe('9:7:17');
        expect(rawA('9:7:17')).toBe('9:7:17');
        expect(pageColOf(mergedKey('005', '9:7:17'))).toEqual([9, 7]);
    });
    it('volTitle 册号前缀＋章名（位数不限）', async () => {
        const { volTitle } = await import('../proofing');
        expect(volTitle('014', '紀事本末類（卷四十九）')).toBe('014 紀事本末類（卷四十九）');
        expect(volTitle('014')).toBe('册 014');
        expect(volTitle('01', '地理類')).toBe('01 地理類');
        expect(volTitle('a1', '卷一')).toBe('卷一');
    });
    it('buildToc 按册号数字序，标题缺省「册 号」', async () => {
        const { buildToc } = await import('../proofing');
        const idx = { b: { '010': { rev: 'r', n: 1 }, '002': { rev: 'r2', n: 0 } } };
        expect(buildToc(idx, 'b', new Map([['002', '卷二']])).map(e => [e.vol, e.title, e.n])).toEqual([['002', '002 卷二', 0], ['010', '册 010', 1]]);
        expect(buildToc(null, 'b')).toEqual([]);
    });
});

describe('alignFacsToCord：半叶编号的书影对到 cord 页序', () => {
    const cord = parseCord({ pages: [
        { page: 1, canvas: { seq: '0001', width: 2568, height: 2672 }, cells: [] },
        { page: 2, canvas: { seq: '0002', width: 1764, height: 2616 }, cells: [] },
    ] });
    it('seq 对得上：原样', () => {
        const m = alignFacsToCord([{ seq: '0001' }, { seq: '0002' }], cord);
        expect([...m.keys()]).toEqual(['0001', '0002']);
    });
    it('seq 对不上、页数相同、尺寸一致：按顺序对位（史记 0006a/0006c）', () => {
        const a = { seq: '0006a', width: 2568, height: 2672 };
        const b = { seq: '0006c', width: 1764, height: 2616 };
        const m = alignFacsToCord([a, b], cord);
        expect(m.get('0001')).toBe(a);
        expect(m.get('0002')).toBe(b);
    });
    it('只有封面 seq 碰巧相同、其余是半叶编号：仍按顺序对位（康熙字典）', () => {
        const a = { seq: '0001', width: 2568, height: 2672 };
        const b = { seq: '0002a', width: 1764, height: 2616 };
        const m = alignFacsToCord([a, b], cord);
        expect(m.get('0001')).toBe(a);
        expect(m.get('0002')).toBe(b);
    });
    it('页数不同或尺寸对不上：不乱对位', () => {
        expect(alignFacsToCord([{ seq: '0006a' }], cord).has('0001')).toBe(false);
        expect(alignFacsToCord([{ seq: '0006a', width: 1, height: 1 }, { seq: '0006c' }], cord).has('0001')).toBe(false);
    });
});

describe('待审单 grp／dout（manager#1075）', () => {
    it('grp.m 是己已巳卡候选；dout 只收单字；旧单没有照旧', () => {
        const base = { a: '1:1:1', c: '巳', pendingReason: 'hard_pair' } as never;
        const withG = { ...(base as object), ...parseExtras({ grp: { id: 'jyz', m: ['己', '已', '巳', '包'] } }) } as never;
        expect(hardPairChoices(withG)).toEqual(['己', '已', '巳', '包']);
        expect(hardPairChoices(base)).toEqual(['己', '已', '巳']);
        expect(parseExtras({ grp: { m: ['日'] } }).grp).toBeUndefined();
        expect(parseExtras({ dout: ['曰', '日曰', '曰'] }).dout).toEqual(['曰']);
    });
});

describe('册号位数不同也认成同一册（用户 11-27）', () => {
    const index = { b1: { '001': { rev: '001-r1', n: 3 }, '010': { rev: '010-r1', n: 0 } } };
    it('canonicalProofVol：/1、/01 换成总表的 001；总表有的、合审、认不出的原样', () => {
        expect(canonicalProofVol(index, 'b1', '1')).toBe('001');
        expect(canonicalProofVol(index, 'b1', '01')).toBe('001');
        expect(canonicalProofVol(index, 'b1', '10')).toBe('010');
        expect(canonicalProofVol(index, 'b1', '001')).toBe('001');
        expect(canonicalProofVol(index, 'b1', '_all')).toBe('_all');
        expect(canonicalProofVol(index, 'b1', '5')).toBe('5');
        expect(canonicalProofVol(null, 'b1', '1')).toBe('1');
        expect(canonicalProofVol(index, 'b2', '1')).toBe('1');
    });
    it('按章目录找章也认数值相同', () => {
        const idx = { chapters: [{ file: '001.json', proofing: true, pending_file: '001.pending.json' }, { file: '002.json', proofing: true, pending_file: '002.pending.json' }] };
        expect(pickProofingChapter(idx, '2')?.file).toBe('002.json');
        expect(pickChapterByStem(idx, '02')?.file).toBe('002.json');
        expect(pickChapterByStem(idx, '3')).toBeNull();
    });
});

describe('现算剩余格数盖到总表上', () => {
    const idx = { bk: { '001': { rev: '001-r2', n: 55 }, '002': { rev: '002-r1', n: 9 } }, other: { '001': { rev: 'x', n: 1 } } };
    const resp = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    it('applyLiveCounts：改总表已有章的 n，rev 不动，没算到的章沿用，总表没列但现算 n>0 的章补进去，不改入参', () => {
        const out = applyLiveCounts(idx, 'bk', { '001': 15, '003': 4, '004': 0 })!;
        expect(out.bk).toEqual({ '001': { rev: '001-r2', n: 15 }, '002': { rev: '002-r1', n: 9 }, '003': { n: 4 } });
        expect(out.other).toBe(idx.other);
        expect(idx.bk['001'].n).toBe(55);
        expect(applyLiveCounts(idx, 'bk', null)).toBe(idx);
        expect(applyLiveCounts(null, 'bk', { '001': 1 })).toBeNull();
        // 总表整本书没列（发站时这本书一格待审都没有）：现算有待审格就补出来；全是 0 就什么都不加
        expect(applyLiveCounts(idx, 'nope', { '001': 1 })!.nope).toEqual({ '001': { n: 1 } });
        expect(applyLiveCounts(idx, 'nope', { '001': 0 })!.nope).toEqual({});
    });
    it('loadLiveCounts：取到给格数表（丢掉坏值）；失败、非 2xx、书号坏都给 null', async () => {
        expect(await loadLiveCounts('bk', resp(200, { counts: { '001': 15, '002': -1, '003': 'x' } }))).toEqual({ '001': 15 });
        expect(await loadLiveCounts('bk', resp(503, {}))).toBeNull();
        expect(await loadLiveCounts('bk', (async () => { throw new Error('x'); }) as unknown as typeof fetch)).toBeNull();
        expect(await loadLiveCounts('a/b', resp(200, { counts: {} }))).toBeNull();
    });
    it('loadProofIndexLive：现算取不到就是静态总表', async () => {
        resetProofIndexCache();
        const real = globalThis.fetch;
        globalThis.fetch = (async (u: unknown) => String(u).includes('index.json')
            ? new Response(JSON.stringify({ books: idx }), { status: 200 })
            : new Response('{}', { status: 503 })) as unknown as typeof fetch;
        try {
            expect((await loadProofIndexLive('bk'))!.bk['001'].n).toBe(55);
        } finally { globalThis.fetch = real; resetProofIndexCache(); }
    });
});

describe('cands/1 候选字线（CV3）', () => {
    const raw = { v: 'cands/1', by: 'x', top: 2, p_other: null, list: [
        { c: '太', p: null, fam: '太', src: { ref: 1, a: 0.9 } },
        { c: '大', p: null, fam: '大', src: { c: 0.8 } },
        { c: '大', src: {} },                                   // 重复，丢
        { c: '夫', fam: '扶', src: { a: 0.5, zz: 1 } },           // 未知来源键丢
        { c: 'ab', src: {} },                                   // 不是单字，丢
    ] };
    it('有 cands 就照表显示：前 top 个在外，其余进「更多」，不再拼 ref／lib_top', () => {
        const cell = { a: '1:1:1', c: '大', ref: { c: '以' }, libTop: [{ c: '目', s: 0.9 }], ...parseExtras({ cands: raw }) };
        const { top, more } = shownCandidates(cell);
        expect(top.map(x => x.c)).toEqual(['太', '大']);
        expect(more.map(x => x.c)).toEqual(['夫']);
    });
    it('读者提的字标「读者」；读者原因的卡归「其他/复审」', async () => {
        const { actionGroupKey } = await import('../proofing');
        expect(candSourceWord({ c: '提', src: ['reader'] }, { a: '1:1:1', c: '題' })).toBe('读者');
        expect(actionGroupKey({ pendingReason: 'reader_report' })).toBe('other');
    });
    it('来源小词：现字、参校、字形、图像…最多两个', () => {
        const cell = { a: '1:1:1', c: '大' };
        expect(candSourceWord({ c: '太', src: ['ref', 'a'] }, cell)).toBe('参校·字形');
        expect(candSourceWord({ c: '大', src: ['c'] }, cell)).toBe('现字·图像');
        expect(candSourceWord({ c: '於' }, { a: '1', prior: { c: '於' } })).toBe('上次人裁');
        expect(candSourceWord({ c: '天', score: 0.5 }, cell)).toBe('字形');
    });
});

describe('cutConflict：条目 u 与框是否同源', () => {
    const char = { pages: [{ page: 11, columns: [{ col: 12, cells: [{ a: '11:12:2', c: '虚', u: 969 }, { a: '11:12:4', c: '第', u: 971 }] }] }] };
    const order = readingOrder(char);
    const pos = positionIndex(order);
    it('char 里该格的 u 与条目 u 相同：不冲突，并给出 uBox', () => {
        expect(cutConflict({ a: '11:12:2', u: 969 }, order, pos)).toEqual({ conflict: false, uBox: 969 });
    });
    it('不同（条目 u 取自新切分、框来自旧切分）：冲突', () => {
        expect(cutConflict({ a: '11:12:2', u: 971 }, order, pos).conflict).toBe(true);
    });
    it('格号在 char 里没有、但 u 在别的格上：冲突；u 哪都没有：查不了，不算冲突', () => {
        expect(cutConflict({ a: '11:12:9', u: 971 }, order, pos).conflict).toBe(true);
        expect(cutConflict({ a: '11:12:9', u: 5 }, order, pos).conflict).toBe(false);
    });
    it('整格拆成半格（卡是旧整格号、char 里同 u 在 a／b 半格上）：不冲突；u 对不上仍冲突', () => {
        const ch = { pages: [{ page: 225, columns: [{ col: 1, cells: [{ a: '225:1:2a', c: '卷', u: 36168 }, { a: '225:1:2b', c: '數', u: 36169 }] }] }] };
        const o = readingOrder(ch);
        const p = positionIndex(o);
        expect(cutConflict({ a: '225:1:2', u: 36168 }, o, p)).toEqual({ conflict: false, uBox: 36168 });
        expect(cutConflict({ a: '225:1:2', u: 36169 }, o, p).conflict).toBe(false);
        expect(cutConflict({ a: '225:1:3', u: 36168 }, o, p).conflict).toBe(true);
    });
    it('条目自带框、没有 u、没有 char：不查', () => {
        expect(cutConflict({ a: '11:12:2', u: 971, box: [1, 2, 3, 4] }, order, pos).conflict).toBe(false);
        expect(cutConflict({ a: '11:12:2' }, order, pos).conflict).toBe(false);
        expect(cutConflict({ a: '11:12:2', u: 971 }, [], new Map()).conflict).toBe(false);
    });
});

describe('chapterFileVariants：章号写法互认', () => {
    it('001.char.json → 先原名，再 1／01', () => {
        expect(chapterFileVariants('001.char.json')).toEqual(['001.char.json', '1.char.json', '01.char.json']);
        expect(chapterFileVariants('01.cord.json')).toEqual(['01.cord.json', '1.cord.json', '001.cord.json']);
    });
    it('不是章号开头的文件名原样', () => {
        expect(chapterFileVariants('vol01.char.json')).toEqual(['vol01.char.json']);
    });
});

describe('glyph_ocr1（单字识别首位）', () => {
    it('读 {c,s}；无效的不收', () => {
        const p = parsePending({ cells: [
            { a: '1:1:1', c: '口', item: 'pi_000000000001', glyph_ocr1: { c: '髡', s: 0.97 } },
            { a: '1:1:2', c: '口', item: 'pi_000000000002', glyph_ocr1: { c: '髡字', s: 0.9 } },
            { a: '1:1:3', c: '口', item: 'pi_000000000003' },
        ] });
        expect(p.cells[0].glyphOcr1).toEqual({ c: '髡', s: 0.97 });
        expect(p.cells[1].glyphOcr1).toBeUndefined();
        expect(p.cells[2].glyphOcr1).toBeUndefined();
    });
});

describe('isStaleDone：重新挂出／有了候选的卡重新出现，没重挂的维持隐藏', () => {
    const withCands = { cands: { list: [{ c: '水' }] } };
    it('只有「认不出的字」且已有候选：作废', () => {
        expect(isStaleDone('认不出的字', withCands)).toBe(true);
        expect(isStaleDone('认不出的字', {})).toBe(false);
        expect(isStaleDone('认不出的字', { cands: { list: [] } })).toBe(false);
    });
    it('选了字、符号等回应，没重挂：不动', () => {
        expect(isStaleDone('「水」', withCands)).toBe(false);
        expect(isStaleDone('符号、篆字等', withCands, 3)).toBe(false);
        expect(isStaleDone(undefined, withCands)).toBe(false);
    });
    it('recheck 卡：老记录（没记回应时版本）只有没选字的回应重新出现', () => {
        expect(isStaleDone('字框切分错误', { recheck: true, itemVer: 9 })).toBe(true);
        expect(isStaleDone('其他', { recheck: true, itemVer: 9 })).toBe(true);
        expect(isStaleDone('「疾」', { recheck: true, itemVer: 7 })).toBe(false);
        expect(isStaleDone('「疾」＋认不出的字', { recheck: true, itemVer: 7 })).toBe(false);
    });
    it('recheck 卡：记了点选时刻→recheck_since 更晚才重新出现；更早或相等继续隐藏', () => {
        expect(isStaleDone('「疾」', { recheck: true, recheckSince: 2000 }, 1000)).toBe(true);
        expect(isStaleDone('「疾」', { recheck: true, recheckSince: 1000 }, 1000)).toBe(false);
        expect(isStaleDone('「疾」', { recheck: true, recheckSince: 500 }, 1000)).toBe(false);
        expect(isStaleDone('字框切分错误', { recheck: true, recheckSince: 500 }, 1000)).toBe(false);
    });
    it('parsePending 读出 recheck', () => {
        const p = parsePending({ cells: [{ cell: '1:1:1', recheck: true, recheck_since: '2026-12-23T13:00:00Z', id: 'pi_d87940921a68', ver: 9 }, { cell: '1:1:2', id: 'pi_922076666f7c', ver: 2 }] });
        expect(p.cells.map(c => [c.recheck, c.itemVer, c.recheckSince])).toEqual([[true, 9, Date.parse('2026-12-23T13:00:00Z')], [undefined, 2, undefined]]);
    });
});

describe('字对整簇（12-24）', () => {
    it('parseExtras 只收两个不同的单字', () => {
        expect(parseExtras({ ask_char: '蘇', cur_char: '蓆' })).toMatchObject({ askChar: '蘇', curChar: '蓆' });
        expect(parseExtras({ ask_char: '蘇', cur_char: '蘇' }).askChar).toBeUndefined();
        expect(parseExtras({ ask_char: '蘇蘓', cur_char: '蓆' }).askChar).toBeUndefined();
    });
    it('pairGroups：按（ask,cur）分簇，≥2 格才成簇，混用字、已有人裁、切分缺陷的格不进', () => {
        const c = (a: string, ask: string, cur: string, extra: object = {}) => ({ a, item: `pi_${a.replace(/:/g, '')}`, askChar: ask, curChar: cur, ...extra }) as never;
        const gs = pairGroups([c('1:1:1', '蘇', '蓆'), c('1:1:2', '蘇', '蓆'), c('1:1:3', '蘇', '蓆', { prior: { c: '蓆' } }), c('1:1:4', '彙', '彚'), c('1:1:5', '己', '已'), c('1:1:6', '己', '已')], () => false);
        expect(gs.map(g => [g.key, g.items.length])).toEqual([['蓆蘇', 2]]);   // 簇键＝排序后的字对
    });
});

describe('字对整簇：二选一（ask_opts）', () => {
    it('ask_opts 两个不同单字 → 字对，pairOpts；与「书文现为」簇分开', () => {
        expect(parseExtras({ ask_opts: ['增', '増'] })).toMatchObject({ askChar: '增', curChar: '増', pairOpts: true });
        expect(parseExtras({ ask_opts: ['增'] }).askChar).toBeUndefined();
        const c = (a: string, extra: object) => ({ a, item: `pi_${a.replace(/:/g, '')}`, askChar: '增', curChar: '増', ...extra }) as never;
        const gs = pairGroups([c('1:1:1', {}), c('1:1:2', {}), c('1:1:3', { pairOpts: true }), c('1:1:4', { pairOpts: true })], () => false);
        expect(gs.map(g => [g.key, !!g.opts, g.items.length])).toEqual([['増增', true, 4]]);   // 12-24 KX：同一对字（含二选一与书文现为簇、[X,Y] 与 [Y,X]）并成一簇；混了二选一就不写「書文現為」
        const rev = pairGroups([c('1:1:1', {}), c('1:1:2', {}), { ...c('1:1:3', {}), askChar: '増', curChar: '增' }], () => false);
        expect(rev.map(g => [g.key, !!g.opts, g.items.length])).toEqual([['増增', true, 3]]);   // 朝向不一致也并，且不写「書文現為」
        const same = pairGroups([c('1:1:1', {}), c('1:1:2', {})], () => false);
        expect(same.map(g => [g.key, !!g.opts])).toEqual([['増增', false]]);
    });
});

describe('字对整簇：簇内排序与聚类簇号', () => {
    const c = (a: string, extra: object = {}) => ({ a, item: `pi_${a.replace(/:/g, '')}`, askChar: '增', curChar: '増', ...extra }) as never;
    it('cluster_ord 升序（0 最不像在前）；没写次序的排最前；混版本只信最新版', () => {
        const gs = pairGroups([c('1:1:1', { clusterOrd: 2, clusterVer: 'v2' }), c('1:1:2'), c('1:1:3', { clusterOrd: 0, clusterVer: 'v2' }), c('1:1:4', { clusterOrd: 0, clusterVer: 'v1' }), c('1:1:5', { clusterOrd: 1, clusterVer: 'v2' })], () => false);
        expect(gs[0].items.map(x => x.a)).toEqual(['1:1:2', '1:1:4', '1:1:3', '1:1:5', '1:1:1']);
    });
    it('同字对内 cluster_no 不同才拆簇，不写就一簇', () => {
        const gs = pairGroups([c('1:1:1', { clusterNo: 1 }), c('1:1:2', { clusterNo: 1 }), c('1:1:3', { clusterNo: 2 }), c('1:1:4', { clusterNo: 2 })], () => false);
        expect(gs.map(g => [g.no, g.items.length])).toEqual([[1, 2], [2, 2]]);
    });
    it('parseExtras 读 cluster_ord／cluster_no／cluster_ver', () => {
        expect(parseExtras({ cluster_ord: 3, cluster_no: 2, cluster_ver: 'cv3-x-v1' })).toMatchObject({ clusterOrd: 3, clusterNo: 2, clusterVer: 'cv3-x-v1' });
        expect(parseExtras({ cluster_ord: -1 }).clusterOrd).toBeUndefined();
    });
});


describe('同字逐图确认组（KX 12-24）', () => {
    const c = (a: string, ch: string, extra: object = {}) => ({ a, item: `pi_${a.replace(/:/g, '')}`, c: ch, cands: { top: 2, list: [{ c: ch }, { c: '甲' }] }, ...extra }) as never;
    const vol = (cell: { a: string }) => (cell.a.startsWith('4') ? '04' : '03');
    it('现字＝候选首位、同册同字≥2 格成组；被同字归并挡掉的备注格也进；混用字、复审格、现字不是首位的不进', () => {
        const cells = [c('3:1:1', '戟', { note: '候选戟' }), c('3:1:2', '戟'), c('4:1:1', '戟', { note: 'x' }), c('4:1:2', '戟'),
            c('3:2:1', '日'), c('3:2:2', '日'), c('3:3:1', '上', { prior: { c: '上' } }), c('3:3:2', '上'),
            { ...c('3:4:1', '太'), cands: { top: 2, list: [{ c: '大' }, { c: '太' }] } }, c('3:4:2', '太')] as never[];
        const gs = viewGroups(cells, () => false, vol as never);
        expect(gs.map(g => [g.key, g.char, g.items.length])).toEqual([['03|戟', '戟', 2], ['04|戟', '戟', 2]]);   // 日是混用字、上有一格复审、太一格不是首位
        expect(viewGroups(cells, x => (x as { a: string }).a === '3:1:2', vol as never)).toHaveLength(1);
    });
});


describe('备注提示别的字（noteHint，KX 12-24）', () => {
    it('提取措辞里的字；没关键词不算；关键词在 200 字之后解析时也算（noteFlag）', () => {
        expect(noteHint('图上像「去」，书文疑错')).toEqual({ flag: true, alt: '去' });
        expect(noteHint('图上像甬/俞')).toEqual({ flag: true, alt: '甬' });
        expect(noteHint('KX 12-23 看图：原图是「大」，与建议字「太」不符')).toEqual({ flag: true, alt: '大' });
        expect(noteHint('KX 12-22 看图读法：大（站上现字 太）')).toEqual({ flag: true, alt: '大' });
        expect(noteHint('书文疑错，文意读作大')).toEqual({ flag: true, alt: '大' });
        expect(noteHint('与建议字不符')).toEqual({ flag: true });
        expect(noteHint('图不清，现字对')).toEqual({ flag: false });
        const long = parseExtras({ note: `${'补'.repeat(250)}图上像去` });
        expect(long.note).toHaveLength(200);
        expect(long.noteFlag).toBe(true);
        expect(long.noteAlt).toBe('去');
        expect(parseExtras({ note: '没有关键词' }).noteFlag).toBeUndefined();
    });
});

describe('书文上站标记 released（精校目录区分未上站册）', () => {
    it('parseProofIndex 只收布尔 released；applyLiveCounts 补进的章在「总表带标记」时记未上站，老总表不猜', () => {
        const idx = parseProofIndex({ books: { bk: { '01': { n: 3, released: true }, '02': { n: 5, released: false }, '03': { n: 1, released: 'x' } } } })!;
        expect(idx.bk).toEqual({ '01': { n: 3, released: true }, '02': { n: 5, released: false }, '03': { n: 1 } });
        expect(applyLiveCounts(idx, 'bk', { '02': 4, '09': 2 })!.bk['09']).toEqual({ n: 2, released: false });
        expect(applyLiveCounts(idx, 'bk', { '02': 4 })!.bk['02']).toEqual({ n: 4, released: false });
        const old = parseProofIndex({ books: { bk: { '01': { n: 3 } } } })!;
        expect(applyLiveCounts(old, 'bk', { '09': 2 })!.bk['09']).toEqual({ n: 2 });
    });
    it('buildToc 把 released=false 带进目录项，已上站与没标记的不带', async () => {
        const { buildToc } = await import('../proofing');
        const idx = parseProofIndex({ books: { bk: { '01': { n: 3, released: true }, '02': { n: 5, released: false }, '03': { n: 1 } } } });
        expect(buildToc(idx, 'bk').map(e => [e.vol, e.released])).toEqual([['01', undefined], ['02', false], ['03', undefined]]);
    });
});

describe('上没上站以书文章目录为准（12-28 07、08、10、18、99 册误标）', () => {
    const idx = parseProofIndex({ books: { bk: { '01': { n: 3, released: true }, '02': { n: 5, released: true } } } })!;
    const shipped = new Set(['01', '02', '07', '08']);
    it('册在书文目录里、总表没列、现算有格：算已上站，进合审', async () => {
        const { buildToc } = await import('../proofing');
        const out = applyLiveCounts(idx, 'bk', { '07': 1, '08': 2 }, shipped)!;
        expect(out.bk['07']).toEqual({ n: 1, released: true });
        expect(buildToc(out, 'bk').filter(e => e.n > 0 && e.released !== false).map(e => e.vol)).toEqual(['01', '02', '07', '08']);
    });
    it('章目录里确实没有的册仍标未上站；章目录读不到（null／没传）时沿用总表判法', () => {
        expect(applyLiveCounts(idx, 'bk', { '09': 1 }, shipped)!.bk['09']).toEqual({ n: 1, released: false });
        expect(applyLiveCounts(idx, 'bk', { '09': 1 }, null)!.bk['09']).toEqual({ n: 1, released: false });
        expect(applyLiveCounts(idx, 'bk', { '07': 1 }, null)!.bk['07']).toEqual({ n: 1, released: false });
    });
    it('总表里写着 released=false、但书文目录已发：改按已上站；老总表没标记、目录读到了：按目录判', () => {
        const old = parseProofIndex({ books: { bk: { '01': { n: 3, released: false } } } })!;
        expect(applyLiveCounts(old, 'bk', { '01': 3 }, shipped)!.bk['01']).toEqual({ n: 3, released: true });
        const noflag = parseProofIndex({ books: { bk: { '01': { n: 3 } } } })!;
        expect(applyLiveCounts(noflag, 'bk', { '09': 1 }, shipped)!.bk['09']).toEqual({ n: 1, released: false });
    });
    it('册号位数不同（07／007）也认得；chapterStems 取 file／char_file 主干，空目录给 null', () => {
        expect(applyLiveCounts(idx, 'bk', { '007': 1 }, new Set(['07']))!.bk['007'].released).toBe(true);
        expect([...chapterStems({ chapters: [{ file: '01' }, { char_file: '02.char.json' }, {}] })!]).toEqual(['01', '02']);
        expect(chapterStems({ chapters: [] })).toBeNull();
    });
});

describe('holdConflicts：提交一定被挡的卡收起', () => {
    const order = readingOrder({ pages: [{ page: 1, columns: [{ col: 1, cells: [{ a: '1:1:1', u: 5, c: '甲' }, { a: '1:1:2', u: 6, c: '乙' }] }] }] });
    const data = (cells: { a: string; u?: number }[]) => ({ cells, released: [] });
    it('同格号 u 不同、u 在别的格号的卡收起并计数', () => {
        const r = holdConflicts(data([{ a: '1:1:1', u: 5 }, { a: '1:1:2', u: 5 }, { a: '1:1:9', u: 6 }]), order);
        expect(r.cells.map(c => c.a)).toEqual(['1:1:1']);
        expect(r.held).toBe(2);
    });
    it('对得上、没 u、没书文时原样给', () => {
        const d = data([{ a: '1:1:1', u: 5 }, { a: '1:1:2' }]);
        expect(holdConflicts(d, order)).toBe(d);
        const e = data([{ a: '1:1:2', u: 5 }]);
        expect(holdConflicts(e, [])).toBe(e);
    });
});

describe('cord v0.5 切缝（cells[].cut）', () => {
    const cord = { pages: [{ page: 3, canvas: { seq: '0003', width: 1000, height: 1500 }, cells_sha: 'S1',
        cells: [
            { a: '3:1:1', box: [100, 200, 50, 60], cut: { t: [[95, 190], [125, 198], [155, 190]], b: [[95, 265], [155, 265]] } },
            { a: '3:1:2', box: [100, 270, 50, 60], cut: { t: [[95, 300], [90, 300]], b: [[95, 340], [155, 340]] } },
            { a: '3:1:3', box: [100, 340, 50, 60] },
        ] }] };
    it('解析合法的 cut，坏的不收', () => {
        const c = parseCord(cord);
        expect(c.cuts?.get('3:1:1')?.t).toHaveLength(3);
        expect(c.cuts?.has('3:1:2')).toBe(false);
        expect(parseCutLines({ t: [[0, 0]], b: [[0, 1], [2, 1]] })).toBeNull();
    });
    it('框取自 cord 时卡上带切缝、来源与页指纹；条目自带框时不带切缝', () => {
        const c = parseCord(cord);
        const cr = resolveCrop({ a: '3:1:1' } as never, c)!;
        expect(cr.boxFrom).toBe('cord');
        expect(cr.cut?.b).toEqual([[95, 265], [155, 265]]);
        expect(cr.pageSha).toBe('S1');
        const own = resolveCrop({ a: '3:1:1', box: [1, 2, 3, 4] } as never, c)!;
        expect(own.boxFrom).toBe('item');
        expect(own.cut).toBeUndefined();
    });
    it('同页邻格：不含本格、带切缝', () => {
        const n = pageNeighbors({ a: '3:1:2' }, parseCord(cord));
        expect(n.map(x => x.a).sort()).toEqual(['3:1:1', '3:1:3']);
        expect(n.find(x => x.a === '3:1:1')?.cut).toBeDefined();
        expect(pageNeighbors({ a: '3:1:2' }, null)).toEqual([]);
    });
});
