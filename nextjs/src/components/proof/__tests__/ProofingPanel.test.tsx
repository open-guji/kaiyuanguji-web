/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, waitFor, fireEvent, cleanup, within } from '@testing-library/react';

const loadProofing = jest.fn();
const loadFacsimile = jest.fn();
const loadProofIndex = jest.fn();
const routerReplace = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: routerReplace }) }));
jest.mock('book-index-ui', () => ({ createTextApi: () => ({}), adaptCharCord: () => [] }));
jest.mock('@/lib/transport', () => ({ getTransport: () => ({}) }));
jest.mock('@/components/common/SourceContext', () => ({ useSource: () => ({ source: 'cos' }) }));
// 裁图：jsdom 里图不会加载；桩按 src 里带 broken 的算「没取到」，其余算画好
jest.mock('@/components/proof/CellCrop', () => {
    const React = require('react');
    return { __esModule: true, default: ({ src, onResult }: { src: string; onResult?: (ok: boolean) => void }) => { React.useEffect(() => { onResult?.(!src.includes('broken')); }, []); return React.createElement('canvas'); }, loadPageImage: async () => null, readingTierOf: () => null, BIG_CARD: 120, PAD_SMALL: 0.35, PAD_BIG: 0.5, OUTSIDE_DIM: 0.3 };
});
jest.mock('@/lib/text-file', () => ({ getJson: async () => null }));
jest.mock('@/lib/facsimile', () => ({ loadFacsimile: (...a: unknown[]) => loadFacsimile(...a) }));
jest.mock('@/lib/proofing', () => ({ ...jest.requireActual('@/lib/proofing'), loadProofing: (...a: unknown[]) => loadProofing(...a), loadProofIndex: () => loadProofIndex(), loadProofIndexLive: () => loadProofIndex() }));

import { ProofingPanel, hotkeyTarget } from '../ProofingPanel';
import { applyUiLocale } from '@/lib/ui-locale';

/** 讨论区里的用法：册号规整、目录链接都走 hrefOf */
const hrefOf = (book: string) => (v: string) => `/discuss?book=${book}&vol=${v}`;
const ProofingClient = ({ book, vol }: { book: string; vol: string }) => <ProofingPanel book={book} vol={vol} hrefOf={hrefOf(book)} />;

/** 条目 id（没有批号：提交与本机存档都按条目）：由格号造一个稳定的 */
const iid = (a: string) => `pi_${a.replace(/\D/g, '').padStart(12, '0')}`;
const withItems = (cells: unknown[]) => cells.map(c => { const o = c as { a: string; item?: string }; return o.item ? o : { ...o, item: iid(o.a) }; });
const ok = (cells: unknown[]) => ({ status: 'ok', pending: { cells: withItems(cells) }, cord: null, versionKey: 'default', pendingFile: '001.pending.json' });

// jsdom 不加载图片：按 src 触发 onload／onerror
let failUrls: RegExp | null = null;
beforeEach(() => {
    loadProofing.mockReset();
    loadFacsimile.mockReset().mockResolvedValue([]);
    loadProofIndex.mockReset().mockResolvedValue(null);
    routerReplace.mockReset();
    failUrls = null;
    localStorage.clear();                                       // 「只看还没回应的」缺省勾着：别让上一个用例记的「已提交」把卡藏了
    Object.defineProperty(global.Image.prototype, 'src', {
        configurable: true,
        set(this: HTMLImageElement, v: string) {
            setTimeout(() => (failUrls?.test(v) ? this.onerror?.(new Event('error')) : this.onload?.(new Event('load'))), 0);
        },
    });
});
afterEach(cleanup);

describe('精校页显示（GUJI-557）', () => {
    it('0 格且总表没列这一章：说名单还没发布，不说已校完', async () => {
        loadProofing.mockResolvedValue(ok([]));
        render(<ProofingClient book="b1" vol="005" />);
        await screen.findByText('这一章的待校对名单还没有发布，请稍后再来。');
        expect(screen.queryByText('这一章的字都已校完，谢谢！')).toBeNull();
    });

    it('0 格且总表列了这一章（n=0）：才说已校完', async () => {
        loadProofIndex.mockResolvedValue({ b1: { '001': { n: 0 } } });
        loadProofing.mockResolvedValue(ok([]));
        render(<ProofingClient book="b1" vol="001" />);
        await screen.findByText('这一章的字都已校完，谢谢！');
    });

    it('不再显示单格图：卡片只用整页图＋坐标裁图，没有框就说没有页图', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '9:7:17', c: '己' }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await waitFor(() => expect(loadFacsimile).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('sprite-crop')).toBeNull();
        expect(screen.getByText('这格没有页图')).toBeTruthy();
        expect(screen.queryByTestId('context')).toBeNull(); // 没有 char_file 就没有上下文行
    });

    it('0.1 数据（无任何新字段）照常渲染，没有依据区、原因行', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '3:1:2', c: '天', cand: [{ c: '夭' }] }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByText('夭');
        expect(screen.queryByText('依据')).toBeNull();
        expect(screen.queryByTestId('why')).toBeNull();
        expect(screen.queryByTestId('preselect')).toBeNull();
    });

    it('why：「原因：」加短语，未知码不露英文；ref 显示「参校本作 X」；候选带分数，多的在「更多」里', async () => {
        loadProofing.mockResolvedValue(ok([{
            a: '1:1:1', c: '己', why: ['none', 'future_code'], ref: { c: '已' }, cand: [{ c: '己' }, { c: '已' }],
            libTop: [{ c: '巳', s: 0.7 }, { c: '以', s: 0.6 }, { c: '目', s: 0.5 }, { c: '日', s: 0.4 }],
        }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const why = (await screen.findByTestId('why')).textContent ?? '';
        expect(why).toBe('原因：其他疑点');
        expect(why).not.toMatch(/[A-Za-z]/);
        expect(screen.getByText(/参校本作「已」/)).toBeTruthy();
        expect(screen.queryByText('以')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^还有 \d+ 个$/ }));
        expect(screen.getByText('以')).toBeTruthy();
    });

    it("why 只有 none 时显示『原因：机器没把握』，不回退显示 cls 原值", async () => {
        loadProofing.mockResolvedValue(ok([{ a: '2:1:1', c: '天', why: ['none'], cls: 'other', cand: [{ c: '夭' }] }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const t = (await screen.findByTestId('why')).textContent;
        expect(t).toBe('原因：机器没把握');
        expect(t).not.toContain('other');
    });

    it('「非字」发 ai_confirm_none（不是已停用的 none）、不带字；抬头格（-1）给正常字符、非字、认不出的字；n 键选中非字', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '5:9:-1', c: '大', cand: [{ c: '大' }, { c: '太' }] }, { a: '5:9:3', c: '人', cand: [{ c: '人' }] }]));
        render(<ProofingClient book="b1n" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        expect(hotkeyTarget('n')).toBe('n');
        expect(screen.getByTestId('hotkey-hint').textContent).toContain('n 非字');
        const head = within(document.getElementById('cell-5:9:-1')!);
        expect(head.getAllByRole('radio').map(r => (r as HTMLInputElement).value)).toEqual(['char', 'ai_confirm_none', 'unrec']);
        expect(head.getByRole('radio', { name: '非字' })).toBeTruthy();
        const normal = within(document.getElementById('cell-5:9:3')!);
        expect(normal.getAllByRole('radio').map(r => (r as HTMLInputElement).value)).toEqual(['char', 'ai_confirm_none', 'cut', 'jiazhu', 'figure', 'unrec', 'damaged', 'unsure']);
        // 抬头格选非字、点字（带着已选的字）再确认：只发 ai_confirm_none，不带字
        fireEvent.click(head.getByRole('radio', { name: '非字' }));
        fireEvent.click(head.getByRole('button', { name: '太' }));
        fireEvent.click(head.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const sent = JSON.parse(fetchSpy.mock.calls[0][1].body);
        expect(sent).toMatchObject({ a: '5:9:-1', choice: 'ai_confirm_none' });
        expect(sent.char).toBeUndefined();
        expect(sent.pick_src).toBeUndefined();
        // 本机记作 ai_confirm_none（旧版 none 票记的是「非字」，读出时会丢掉，两者不能混）
        await waitFor(() => expect(Object.values(JSON.parse(localStorage.getItem('kyg-cr-done:i:b1n:vol01') ?? '{}'))).toEqual(['ai_confirm_none']));
        localStorage.clear();
    });

    it('stale 预选其字，不自动提交；单选组缺省「正常字符」，occ 不预选「其他」', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '己', stale: { c: '已' } }, { a: '1:1:2', c: '日', occ: { refBlank: true } }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByText(/以前有人判为「已」/);
        expect(screen.queryByText(/先替你选了「图上没有字」/)).toBeNull();
        for (const r of screen.getAllByRole('radio', { name: '正常字符' })) expect(r).toBeChecked();
        for (const r of screen.getAllByRole('radio', { name: '其他' })) expect(r).not.toBeChecked();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    // 相似字（以字找字，用户 10-19）：出待审单时算好，页面只显示；缺省展开 10 个
    const alt = Array.from({ length: 14 }, (_, i) => ({
        c: String.fromCodePoint(0x5f0a + i), s: 0.9 - i * 0.01, p: '弊', src: 'v',
    }));

    it('alt 有就显示相似字：缺省 10 个，「再看 4 个」展开全部；点一个就提交', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '弊', alt }]));
        render(<ProofingClient book="b5" vol="vol01" />);
        const grid = await screen.findByTestId('alt-grid');
        expect(grid.querySelectorAll('button[aria-label^="选「"]')).toHaveLength(10);
        expect(grid.querySelector('[role=img]')).toBeNull();   // 不再带字形图，直接是字
        fireEvent.click(screen.getByRole('button', { name: '再看 4 个' }));
        expect(grid.querySelectorAll('button[aria-label^="选「"]')).toHaveLength(14);
        fireEvent.click(screen.getByRole('button', { name: `选「${alt[2].c}」` }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toMatchObject({ choice: 'char', char: alt[2].c, pick_src: 'alt', pick_rank: 3, pivot: '弊' });
    });

    it('grp／dout：标「同组字」一排和「AI 文意（候选外）」一排，不预选', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '弊', grp: { id: 'g1', m: ['弊', '獘'] }, dout: ['蔽'] }]));
        render(<ProofingClient book="b5" vol="vol01" />);
        const g = await screen.findByTestId('grp-row');
        expect(g.textContent).toContain('同组字');
        expect(within(g).getAllByRole('button')).toHaveLength(2);
        expect(within(screen.getByTestId('dout-row')).getByRole('button', { name: '选「蔽」' })).toBeTruthy();
        expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    });

    it('己已巳卡（hard_pair）：候选只给己已巳三个，没有「还有 N 个」和相似字；手写、备注、错误类型仍在', async () => {
        loadProofing.mockResolvedValue(ok([{
            a: '1:1:1', c: '巳', pendingReason: 'hard_pair', cand: [{ c: '巳' }, { c: '已' }],
            libTop: [{ c: '已', s: 0.7 }, { c: '以', s: 0.6 }, { c: '目', s: 0.5 }, { c: '日', s: 0.4 }], alt,
        }]));
        render(<ProofingClient book="b11" vol="vol01" />);
        await screen.findByTestId('why');
        expect(screen.getByRole('button', { name: '己' })).toBeTruthy();
        expect(screen.getByRole('button', { name: '已' })).toBeTruthy();
        expect(screen.getByRole('button', { name: '巳' })).toBeTruthy();
        expect(screen.queryByText('以')).toBeNull();
        expect(screen.queryByRole('button', { name: /^还有 \d+ 个$/ })).toBeNull();
        expect(screen.queryByTestId('alt-grid')).toBeNull();
        expect(screen.getByLabelText('另写一字')).toBeTruthy();
        expect(screen.getByLabelText('备注')).toBeTruthy();
        expect(screen.getAllByRole('radio', { name: '其他' }).length).toBe(1);
    });

    it('紧凑卡（用户 11-27 样稿）：cands 照表出候选带来源小词；底部有「其他」；备注一输入就另起一行', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '1:1:3', c: '大', cands: { top: 2, list: [{ c: '太', src: ['ref'] }, { c: '大', src: ['c'] }, { c: '夫', src: ['a'] }] } }]));
        render(<ProofingClient book="b13" vol="vol01" />);
        const card = within((await screen.findAllByTestId('cell-card'))[0]);
        expect(card.getByRole('button', { name: '太' }).textContent).toContain('参校');
        expect(card.getByRole('button', { name: '大' }).textContent).toContain('现字');
        expect(card.queryByRole('button', { name: '夫' })).toBeNull();
        fireEvent.click(card.getByRole('button', { name: '还有 1 个' }));
        expect(card.getByRole('button', { name: '夫' })).toBeTruthy();
        expect(card.getByRole('radio', { name: '其他' })).toBeTruthy();
        const note = card.getByLabelText('备注') as HTMLTextAreaElement;
        expect(note.placeholder).toBe('备注（选填）');
        expect(note.style.flex).not.toContain('100%');
        fireEvent.change(note, { target: { value: '很长的备注' } });
        expect((card.getByLabelText('备注') as HTMLTextAreaElement).style.flex).toContain('100%');
        // 选了非正常字的项后仍能选字，点「确认提交」才交
        fireEvent.click(card.getByRole('radio', { name: '其他' }));
        fireEvent.click(card.getByRole('button', { name: '太' }));
        expect(card.getByTestId('kind-draft').textContent).toContain('太');
        expect(card.getByTestId('kind-confirm').textContent).toBe('确认提交');
    });

    it('已提交且没选中的格收成一行（样稿 F）：显示交了什么，点「改」展开', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        global.fetch = fetchSpy as unknown as typeof fetch;
        loadProofing.mockResolvedValue(ok([{ a: '2:1:1', c: '曰', cand: [{ c: '曰' }, { c: '日' }] }, { a: '2:1:2', c: '己', cand: [{ c: '己' }] }]));
        render(<ProofingClient book="b14" vol="vol01" />);
        fireEvent.click(await screen.findByTestId('only-open'));      // 取消「只看还没回应的」，交过的格才留在列表里
        const first = (await screen.findAllByTestId('cell-card'))[0];
        fireEvent.click(within(first).getByRole('button', { name: '曰' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        // 交完自动跳到下一张，这一格收起
        await waitFor(() => expect(document.getElementById('cell-2:1:1')!.getAttribute('data-collapsed')).toBe('1'));
        const row = within(document.getElementById('cell-2:1:1')!);
        expect(row.getByTestId('done-badge').textContent).toBe('已提交「曰」');
        expect(row.queryByRole('radio', { name: '其他' })).toBeNull();
        fireEvent.click(row.getByRole('button', { name: '改' }));
        await waitFor(() => expect(document.getElementById('cell-2:1:1')!.getAttribute('data-collapsed')).toBeNull());
        localStorage.clear();
    });

    it('日曰卡（hard_pair）：只给日、曰两个候选', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '1:1:2', c: '曰', pendingReason: 'hard_pair', libTop: [{ c: '目', s: 0.5 }], alt }]));
        render(<ProofingClient book="b12" vol="vol01" />);
        await screen.findByTestId('why');
        expect(screen.getByRole('button', { name: '日' })).toBeTruthy();
        expect(screen.getByRole('button', { name: '曰' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: '己' })).toBeNull();
        expect(screen.queryByTestId('alt-grid')).toBeNull();
    });

    it('本站字体显示不出来的字（私用区、Jigmo 缺的 U+2B81E 等）显示码位，悬停是原字；提交的仍是原字', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const g = '\u{2B81E}';                                  // 扩 D 里 Jigmo 唯一缺的字
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: g, ref: { c: g }, cand: [{ c: g }], alt: [{ c: g, s: 0.9, p: '弊' }, { c: '弊', s: 0.8 }] }]));
        render(<ProofingClient book="b10" vol="vol01" />);
        const grid = await screen.findByTestId('alt-grid');
        expect(grid.textContent).toContain('U+2B81E');
        expect(grid.textContent).not.toContain(g);
        expect(screen.getByText(/参校本作「U\+2B81E」/)).toBeTruthy();
        const cps = screen.getAllByTestId('zi-cp');
        expect(cps.length).toBeGreaterThanOrEqual(3);
        expect(cps[0].getAttribute('title')).toBe(g);
        // 候选按钮、相似字按钮的无障碍名称都是原字（读屏不念码位）
        const named = screen.getAllByRole('button', { name: `选「${g}」` });
        expect(named.length).toBe(2);
        fireEvent.click(named[1]);
        await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toMatchObject({ char: g, pick_src: 'alt', pick_rank: 1 });
    });

    it('不再每卡常驻特殊符号；cv 给的候选里有符号才出现；选了非正常字符项后选字不自动交，点「确认」才连字、备注一起交（用户 10-25）', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        localStorage.clear();                                   // 别的用例在同一册下记过「已提交」
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '', cand: [{ c: '口' }, { c: '○' }] }, { a: '1:1:2', c: '日', cand: [{ c: '曰' }] }]));
        render(<ProofingClient book="b11" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(await screen.findByTestId('only-open'));      // 取消「只看还没回应的」：这条用例要在交过的卡上接着点
        expect(screen.queryByTestId('symbols')).toBeNull();
        expect(screen.queryAllByRole('button', { name: /^□/ })).toHaveLength(0);
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        const cards = screen.getAllByTestId('cell-card');
        const c0 = within(cards[0]);
        expect(c0.getByRole('radio', { name: '正常字符' })).toBeChecked();   // 缺省正常字符，没有确认按钮
        expect(c0.queryByTestId('kind-confirm')).toBeNull();
        // 选「字框切分错误」：不交；再点候选里的符号：也不交，只记下
        fireEvent.click(c0.getByRole('radio', { name: '字框切分错误' }));
        fireEvent.click(c0.getByRole('button', { name: '○' }));
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(c0.getByRole('button', { name: '○' }).getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(c0.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ a: '1:1:1', choice: 'cut', char: '○', pick_src: 'cand', pick_rank: 2 });
        expect((await screen.findByTestId('done-badge')).textContent).toContain('已提交');
        const open0 = () => fireEvent.click(cards[0]);           // 交完跳到下一张，这格收成一行（样稿 F）：点它展开
        open0();
        // 换成「小注或其他格式」再确认：字还带着
        fireEvent.click(c0.getByRole('radio', { name: '小注或其他格式' }));
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        fireEvent.click(c0.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1)).toMatchObject({ a: '1:1:1', choice: 'jiazhu', char: '○' });
        open0();
        // 交过之后改备注：照原来的字和项再交
        fireEvent.change(c0.getByLabelText('备注'), { target: { value: '是圈不是口' } });
        fireEvent.click(screen.getByRole('button', { name: '更新备注' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        expect(body(2)).toMatchObject({ a: '1:1:1', choice: 'jiazhu', char: '○', note: '是圈不是口' });
        expect(screen.queryByRole('button', { name: '更新备注' })).toBeNull();
        open0();
        // 切回「正常字符」：点字直接交 char，备注照带
        fireEvent.click(c0.getByRole('radio', { name: '正常字符' }));
        expect(c0.queryByTestId('kind-confirm')).toBeNull();
        fireEvent.click(c0.getByRole('button', { name: '○' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(4));
        expect(body(3)).toMatchObject({ a: '1:1:1', choice: 'char', char: '○', note: '是圈不是口' });
        // 正常字符下点字直接交；选「其他」再点字不交，确认时连字一起交
        const c1 = within(screen.getAllByTestId('cell-card')[1]);
        fireEvent.click(c1.getByRole('radio', { name: '其他' }));
        fireEvent.click(c1.getByRole('button', { name: '曰' }));
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        fireEvent.click(c1.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(5));
        expect(body(4)).toMatchObject({ a: '1:1:2', choice: 'unsure', char: '曰', pick_src: 'cand', pick_rank: 1 });
        localStorage.clear();                                   // 别让后面的用例以为这两格回应过
    });

    it('单字识别首位：有 glyph_ocr1 才显示一行，候选里的该字标「识别①」，低把握标「低」，不改次序', async () => {
        loadProofing.mockResolvedValue(ok([
            { a: '1:1:1', c: '口', cand: [{ c: '日' }, { c: '曰' }], glyphOcr1: { c: '曰', s: 0.97 } },
            { a: '1:1:2', c: '口', cand: [{ c: '日' }], glyphOcr1: { c: '日', s: 0.31 } },
            { a: '1:1:3', c: '口', cand: [{ c: '日' }] },
        ]));
        render(<ProofingClient book="b13" vol="vol01" />);
        const cards = await screen.findAllByTestId('cell-card');
        const c0 = within(cards[0]);
        expect(c0.getByTestId('glyph-ocr1').textContent).toContain('0.97');
        expect(c0.queryByTestId('glyph-ocr1-low')).toBeNull();
        expect(c0.getByRole('button', { name: /曰/ }).textContent).toContain('识别①');
        expect(within(cards[1]).getByTestId('glyph-ocr1-low')).toBeTruthy();
        expect(within(cards[2]).queryByTestId('glyph-ocr1')).toBeNull();
    });

    it('破损、阙字（damaged）：带不带字都能交；其他＝unsure；字框、符号各映射到各自的档', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        localStorage.clear();
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '口', cand: [{ c: '日' }] }]));
        render(<ProofingClient book="b13" vol="vol01" />);
        const card = within((await screen.findAllByTestId('cell-card'))[0]);
        fireEvent.click(await screen.findByTestId('only-open'));      // 取消「只看还没回应的」：这条用例要在交过的卡上接着点
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        fireEvent.click(card.getByRole('radio', { name: '破损、阙字' }));
        fireEvent.click(card.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ choice: 'damaged' });
        expect(body(0).char).toBeUndefined();
        fireEvent.click(card.getByRole('button', { name: '日' }));
        fireEvent.click(card.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1)).toMatchObject({ choice: 'damaged', char: '日' });
        fireEvent.click(card.getByRole('radio', { name: '其他' }));
        fireEvent.click(card.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        expect(body(2)).toMatchObject({ choice: 'unsure' });
        localStorage.clear();
    });

    it('选「字框切分错误」时提示：字外的框线（八角书名框、边栏）不算切坏；别的档不出这句', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '古', cand: [{ c: '舌' }] }]));
        render(<ProofingClient book="b14" vol="vol01" />);
        const card = within((await screen.findAllByTestId('cell-card'))[0]);
        expect(card.queryByTestId('cut-hint')).toBeNull();
        fireEvent.click(card.getByRole('radio', { name: '字框切分错误' }));
        expect(card.getByTestId('cut-hint').textContent).toMatch(/框线.*不算切坏/);
        fireEvent.click(card.getByRole('radio', { name: '其他' }));
        expect(card.queryByTestId('cut-hint')).toBeNull();
        localStorage.clear();
    });

    it('提交带上选字来源：候选按钮第几个、机器读字、自己写；「其他」带上已选的字和来源', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const clickFrom = Date.now();
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '未', cand: [{ c: '己' }, { c: '已' }] }]));
        render(<ProofingClient book="b9" vol="vol01" />);
        fireEvent.click(await screen.findByTestId('only-open'));      // 取消「只看还没回应的」：这条用例要在交过的卡上接着点
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        fireEvent.click(await screen.findByRole('button', { name: '已' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ char: '已', pick_src: 'cand', pick_rank: 2 });
        // 12-22：点选时刻 t（点下去那一刻，不晚于现在）、卡上外显的候选字（cands_shown，不含机器字和自己写的）随票
        expect(Number.isInteger(body(0).t) && body(0).t >= clickFrom && body(0).t <= Date.now()).toBe(true);
        expect(body(0).cands_shown).toBe('己已');
        await screen.findByTestId('done-badge');                       // 提交完成（按钮不再忙）再点下一个
        await waitFor(() => expect(screen.getByRole('button', { name: '未' })).not.toBeDisabled());
        fireEvent.click(screen.getByRole('button', { name: '未' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1)).toMatchObject({ char: '未', pick_src: 'machine' });
        expect(body(1).pick_rank).toBeUndefined();
        fireEvent.change(screen.getByLabelText('另写一字'), { target: { value: '末' } });
        fireEvent.click(screen.getByRole('button', { name: '提交这个字' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        expect(body(2)).toMatchObject({ char: '末', pick_src: 'custom' });
        fireEvent.click(screen.getByRole('radio', { name: '其他' }));
        fireEvent.click(screen.getByTestId('kind-confirm'));              // 「另写一字」框里还是「末」
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(4));
        expect(body(3)).toMatchObject({ choice: 'unsure', char: '末', pick_src: 'custom' });
    });

    it('格式（12-20）：cv 找到圈的格预选「圈」并标机器识别；字照常定，票里带 fmt；选「无」撤误检带 {kind:none}；没框的格不带 fmt', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const fcord = {
            boxes: new Map([['9:1:2', [100, 200, 50, 60]], ['9:1:3', [100, 300, 50, 60]]]),
            frames: new Map([['9:1:2', { k: 'c', p: [125, 230, 28] }]]),
            pages: new Map([[9, { seq: '0009', width: 1000, height: 1500 }]]),
            iiifVol: '01',
        };
        loadProofing.mockResolvedValue({
            status: 'ok', cord: fcord, order: [{ a: '9:1:2', c: '二' }, { a: '9:1:3', c: '三' }], versionKey: 'default', pendingFile: '001.pending.json',
            pending: { cells: withItems([{ a: '9:1:2', c: '二', cand: [{ c: '二' }] }, { a: '9:1:3', c: '三', cand: [{ c: '三' }] }]) },
        });
        loadFacsimile.mockResolvedValue([{ seq: '0009', url: 'https://x/0009/full/1200,/0/default.webp', hiresUrl: 'https://x/0009/full/1000,/0/default.webp', width: 1000, height: 1500 }]);
        render(<ProofingClient book="b14" vol="vol01" />);
        const cards = await screen.findAllByTestId('cell-card');
        const c1 = within(cards[0]);
        expect((c1.getByTestId('fmt-kind') as HTMLSelectElement).value).toBe('circle');
        expect(c1.getByTestId('fmt-machine')).toBeTruthy();
        fireEvent.click(c1.getByRole('button', { name: /二/ }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        expect(body(0)).toMatchObject({ choice: 'char', char: '二', fmt: { kind: 'circle' } });
        // 没框的格：缺省无，不带 fmt
        const c2 = within((await screen.findAllByTestId('cell-card')).find(el => el.id === 'cell-9:1:3')!);
        expect((c2.getByTestId('fmt-kind') as HTMLSelectElement).value).toBe('none');
        fireEvent.click(c2.getByRole('button', { name: /三/ }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1).fmt).toBeUndefined();
    });

    it('「异体字形」「磨损、污渍」勾选：各自独立，勾了随票带 approx／no_glyph_lib；不勾不带', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '8:6:5', c: '悉', cand: [{ c: '悉' }] }, { a: '8:6:6', c: '有', cand: [{ c: '有' }] }]));
        render(<ProofingClient book="b15" vol="vol01" />);
        const cards = await screen.findAllByTestId('cell-card');
        const c1 = within(cards[0]);
        expect(c1.getByTestId('variant-box').getAttribute('title')).toMatch(/Unicode 未收/);
        fireEvent.click(c1.getByLabelText(/异体字形/));
        fireEvent.click(c1.getByRole('button', { name: /悉/ }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        expect(body(0)).toMatchObject({ choice: 'char', char: '悉', approx: true });
        expect(body(0).no_glyph_lib).toBeUndefined();
        const c2 = within((await screen.findAllByTestId('cell-card')).find(el => el.id === 'cell-8:6:6')!);
        fireEvent.click(c2.getByRole('button', { name: /有/ }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1).approx).toBeUndefined();
    });

    it('叠格（圈十五）：.1/.2 并成一张卡，一个框写「十五」自动拆成两票，各带自己的条目、格号和单字', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([
            { a: '27:7:4', c: '增', u: 4 },
            { a: '27:7:5.1', c: '士', u: 5 },
            { a: '27:7:5.2', c: '丑', u: 6 },
        ]));
        render(<ProofingClient book="b9" vol="vol01" />);
        const card = await screen.findByTestId('stack-card');
        expect(screen.getAllByTestId('cell-card')).toHaveLength(1);        // 叠格不再各占一张卡：只剩 27:7:4 一张普通卡
        expect(within(card).getAllByTestId('stack-member')).toHaveLength(2);
        expect(within(card).getByTestId('stack-chip').textContent).toMatch(/叠着 2 个字/);
        const input = within(card).getByLabelText('自上而下写这一格里的 2 个字');
        const submit = within(card).getByRole('button', { name: '提交这 2 个字' });
        expect(submit).toBeDisabled();
        fireEvent.change(input, { target: { value: '十' } });              // 数目不对：说明，不让交
        expect(within(card).getByTestId('stack-preview').textContent).toMatch(/叠了 2 个字.*写了 1 个/);
        expect(submit).toBeDisabled();
        fireEvent.change(input, { target: { value: '十五' } });
        expect(within(card).getByTestId('stack-preview').textContent).toMatch(/上「十」.*＝\.1.*下「五」.*＝\.2/);
        fireEvent.click(submit);
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        expect(body(0)).toMatchObject({ a: '27:7:5.1', item: iid('27:7:5.1'), u: 5, choice: 'char', char: '十', pick_src: 'custom' });
        expect(body(1)).toMatchObject({ a: '27:7:5.2', item: iid('27:7:5.2'), u: 6, choice: 'char', char: '五', pick_src: 'custom' });
    });

    it('叠格：点「分开审」退回逐格卡；只有 .1 没有 .2 的不成组', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '27:7:5.1', c: '士', u: 5 }, { a: '27:7:5.2', c: '丑', u: 6 }, { a: '28:1:2.1', c: '甲', u: 7 }]));
        render(<ProofingClient book="b9" vol="vol01" />);
        const card = await screen.findByTestId('stack-card');
        expect(screen.getAllByTestId('cell-card')).toHaveLength(1);        // 28:1:2.1 单独一项：照旧一张普通卡
        fireEvent.click(within(card).getByRole('button', { name: '分开审' }));
        await waitFor(() => expect(screen.queryByTestId('stack-card')).toBeNull());
        expect(screen.getAllByTestId('cell-card')).toHaveLength(3);
    });

    it('卡片带 cands/1：按名次出候选（旧字段不再用），点第二个带 pick_rank=2 和 cands_by', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '未', cand: [{ c: '旧' }],
            cands: { v: 'cands/1', by: 'cv0.9.12 fuse=f1', top: 3, list: [{ c: '末' }, { c: '朱' }, { c: '未' }, { c: '本' }] } }]));
        render(<ProofingClient book="b9" vol="vol01" />);
        fireEvent.click(await screen.findByTestId('only-open'));
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        expect(screen.queryByRole('button', { name: '旧' })).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: '朱' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ char: '朱', pick_src: 'cand', pick_rank: 2, cands_by: 'cv0.9.12 fuse=f1' });
    });

    it('GUJI-683：参校本字是第一个候选并标「参校本」；没机器字不放大「？」；夹注档按真实含义写；备注随提交带上', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '9:7:17', ref: { c: '臼' }, libTop: [{ c: '曰', s: 0.9 }], ctx: { c: '曰' } }]));
        render(<ProofingClient book="b10" vol="vol01" />);
        const card = (await screen.findAllByTestId('cell-card'))[0];
        const refBtn = await screen.findByRole('button', { name: /^臼/ });
        expect(refBtn.querySelector('[data-testid=cand-ref]')?.textContent).toContain('参校');
        expect(card.querySelector('[data-testid=no-machine-char]')).toBeTruthy();
        expect(card.textContent).not.toContain('文意猜测');              // 上下文字＝库首选，只是回声
        expect(screen.queryByRole('button', { name: '这是夹注小字' })).toBeNull();
        expect(screen.getByRole('radio', { name: '小注或其他格式' })).toBeTruthy();
        fireEvent.change(screen.getByLabelText('备注'), { target: { value: '  看上面一横  ' } });
        fireEvent.click(refBtn);
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toMatchObject({ char: '臼', note: '看上面一横', pick_src: 'cand', pick_rank: 1 });
    });

    it('GUJI-689：快捷键选候选／单选组、j 换卡；回应后自动跳到下一张没回应的；只看未回应；切分错了带上框里的字', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([
            { a: '1:1:1', c: '己', cand: [{ c: '己' }, { c: '已' }] },
            { a: '1:1:2', c: '日', cand: [{ c: '曰' }] },
            { a: '1:1:3', c: '人', cand: [{ c: '入' }] },
        ]));
        render(<ProofingClient book="b11" vol="vol01" />);
        const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);
        const sel = () => screen.getAllByTestId('cell-card').find(el => el.getAttribute('data-selected') === '1')?.id;
        await screen.findAllByTestId('cell-card');
        expect(screen.getByTestId('hotkey-hint').textContent).toContain('1–9');
        expect(sel()).toBe('cell-1:1:1');
        fireEvent.keyDown(document, { key: '2' });                    // 第 2 个候选「已」
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ a: '1:1:1', char: '已', pick_src: 'cand', pick_rank: 2 });
        await waitFor(() => expect(sel()).toBe('cell-1:1:2'));        // 自动跳到下一张
        fireEvent.keyDown(document, { key: 'j' });
        expect(sel()).toBe('cell-1:1:3');
        fireEvent.keyDown(document, { key: 'k' });
        expect(sel()).toBe('cell-1:1:2');
        fireEvent.keyDown(document, { key: 'o' });                    // 其他：只选中单选，不交
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(within(document.getElementById('cell-1:1:2')!).getByRole('radio', { name: '其他' })).toBeChecked();
        fireEvent.click(within(document.getElementById('cell-1:1:2')!).getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1)).toMatchObject({ a: '1:1:2', choice: 'unsure' });
        // 输入框里打字不触发快捷键；切分错了带上框里的一个字
        const input = within(document.getElementById('cell-1:1:3')!).getByLabelText('另写一字');
        fireEvent.keyDown(input, { key: 'o' });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        fireEvent.change(input, { target: { value: '入' } });
        const c3 = within(document.getElementById('cell-1:1:3')!);
        fireEvent.click(c3.getByRole('radio', { name: '字框切分错误' }));
        fireEvent.click(c3.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        expect(body(2)).toMatchObject({ a: '1:1:3', choice: 'cut', char: '入' });
        // 只看未回应缺省勾着：交上的卡马上收起（10-26），三张都交完一张不剩；取消勾选又都回来
        expect(screen.getByTestId('only-open')).toBeChecked();
        await waitFor(() => expect(screen.queryAllByTestId('cell-card')).toHaveLength(0));
        fireEvent.click(screen.getByTestId('only-open'));
        expect(screen.queryAllByTestId('cell-card')).toHaveLength(3);
    });

    it('相似字的字形图没传上去就只显示字；没有 alt 不渲染', async () => {
        failUrls = /alt-001/;
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '弊', alt: alt.slice(0, 3) }, { a: '1:1:2', c: '日' }]));
        render(<ProofingClient book="b6" vol="vol01" />);
        const grid = await screen.findByTestId('alt-grid');
        await waitFor(() => expect(grid.querySelector('[role=img]')).toBeNull());
        expect(grid.textContent).toContain(alt[0].c);
        expect(screen.getAllByTestId('alt-grid')).toHaveLength(1);
    });

    // 左栏整页＋上下文（用户 10-18 反馈）
    const cord = {
        boxes: new Map([['9:1:2', [100, 200, 50, 60]], ['9:2:1', [40, 200, 50, 60]], ['10:1:1', [100, 100, 50, 60]]]),
        pages: new Map([[9, { seq: '0009', width: 1000, height: 1500 }], [10, { seq: '0010', width: 1000, height: 1500 }]]),
        iiifVol: '01',
    };
    const order = [
        { a: '9:1:1', c: '甲' }, { a: '9:1:2', c: '乙' }, { a: '9:1:3', c: '丙' }, { a: '9:2:1', c: '丁' }, { a: '10:1:1', c: '戊' },
    ];
    const facs = [
        { seq: '0009', url: 'https://x/0009/full/1200,/0/default.webp', hiresUrl: 'https://x/0009/full/1000,/0/default.webp', width: 1000, height: 1500 },
        { seq: '0010', url: 'https://x/0010/full/1200,/0/default.webp', hiresUrl: 'https://x/0010/full/1000,/0/default.webp', width: 1000, height: 1500 },
    ];
    const full = () => ({
        status: 'ok', cord, order, versionKey: 'default', pendingFile: '001.pending.json',
        pending: { cells: withItems([
            { a: '9:1:2', c: '乙', why: ['near_form'], cls: 'near_form', libTop: [{ c: '乙', s: 0.99 }, { c: '己', s: 0.98 }], lib: { verdict: 'unsure', cov: 0.99, wmax: 10.8 }, ctx: { c: '', margin: 0.18, src: 'prior' } },
            { a: '9:2:1', c: '丁' },
            { a: '10:1:1', c: '戊' },
        ]) },
    });

    it('左栏显示第一张卡所在整页，红框框住它；同页其他待审格虚线框', async () => {
        loadProofing.mockResolvedValue(full());
        loadFacsimile.mockResolvedValue(facs);
        render(<ProofingClient book="b5" vol="vol01" />);
        const panel = await screen.findByTestId('page-panel');
        expect(panel.textContent).toContain('第 9 页');
        await waitFor(() => expect(panel.querySelector('img')?.getAttribute('src')).toBe(facs[0].url));
        const boxes = screen.getAllByTestId('page-box');
        expect(boxes).toHaveLength(2); // 第 10 页那格不画在这页上
        const on = boxes.find(b => b.dataset.selected)!;
        expect(on.getAttribute('aria-label')).toContain('第 9 页 第 1 列第 2 字');
        expect(on.style.left).toBe(`${((100 - 50 * 0.12) / 1000) * 100}%`);
    });


    it('点另一张卡：左栏换页、红框跟过去', async () => {
        loadProofing.mockResolvedValue(full());
        loadFacsimile.mockResolvedValue(facs);
        render(<ProofingClient book="b5" vol="vol01" />);
        const cards = await screen.findAllByTestId('cell-card');
        fireEvent.click(cards[2]);
        const panel = screen.getByTestId('page-panel');
        expect(panel.textContent).toContain('第 10 页');
        expect(cards[2].dataset.selected).toBe('1');
        await waitFor(() => expect(panel.querySelector('img')?.getAttribute('src')).toBe(facs[1].url));
    });

    it('点整页上的虚线框：选中那张卡', async () => {
        loadProofing.mockResolvedValue(full());
        loadFacsimile.mockResolvedValue(facs);
        render(<ProofingClient book="b5" vol="vol01" />);
        const other = (await screen.findAllByTestId('page-box')).find(b => !b.dataset.selected)!;
        fireEvent.click(other);
        expect(screen.getAllByTestId('cell-card')[1].dataset.selected).toBe('1');
    });

    it('卡片上有前后文：本位红框、别的待审格标色', async () => {
        loadProofing.mockResolvedValue(full());
        render(<ProofingClient book="b5" vol="vol01" />);
        const ctx = (await screen.findAllByTestId('context'))[0];
        expect(ctx.textContent).toContain('甲乙丙丁戊');
        expect(ctx.querySelector('[data-testid=ctx-at]')?.textContent).toBe('乙');
        expect(ctx.querySelector('[title="格 9:2:1 也在待审"]')?.textContent).toBe('丁');
    });

    it('这章已标点：上下文带上标点，本位前后的也带', async () => {
        const punctOrder = [
            { a: '9:1:1', c: '甲', pre: '「' }, { a: '9:1:2', c: '乙', post: '，' }, { a: '9:1:3', c: '丙' }, { a: '9:2:1', c: '丁', post: '。」' }, { a: '10:1:1', c: '戊' },
        ];
        loadProofing.mockResolvedValue({ ...full(), order: punctOrder });
        render(<ProofingClient book="b5" vol="vol01" />);
        const ctx = (await screen.findAllByTestId('context'))[0];
        expect(ctx.textContent).toContain('「甲乙，丙丁。」戊');
        expect(ctx.querySelector('[data-testid=ctx-at]')?.textContent).toBe('乙');
        expect(screen.getAllByTestId('ctx-punct').length).toBeGreaterThan(0);
    });

    it('机器判断：两句大白话常显，细节可展开，不出现英文码', async () => {
        loadProofing.mockResolvedValue(full());
        render(<ProofingClient book="b5" vol="vol01" />);
        const ev = (await screen.findAllByTestId('evidence'))[0];
        expect(ev.textContent).toContain('比字形：和本书别处的「乙」「己」都很像，分不出是哪个');
        expect(ev.textContent).toContain('文意猜测：看不出是哪个字');
        expect(ev.textContent).toContain('更多机器判断');
        expect(ev.textContent).toContain('「乙」99%');
        // 给公众看的字里不出现英文码和缩写
        const card = screen.getAllByTestId('cell-card')[0].textContent ?? '';
        expect(card).not.toMatch(/[A-Za-z]{2,}/);
    });
});

describe('只看还没回应的（缺省勾上，用户 10-24）', () => {
    it('打开时已回应过的格藏起来；取消勾选就回来', async () => {
        localStorage.setItem('kyg-cr-done:i:b7:vol01', JSON.stringify({ [iid('1:1:1')]: '「甲」' }));
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '甲' }, { a: '1:1:2', c: '乙' }]));
        render(<ProofingClient book="b7" vol="vol01" />);
        await waitFor(() => expect(screen.queryAllByTestId('cell-card')).toHaveLength(1));
        expect(screen.getByTestId('only-open')).toBeChecked();
        fireEvent.click(screen.getByTestId('only-open'));
        await waitFor(() => expect(screen.queryAllByTestId('cell-card')).toHaveLength(2));
    });
});

describe('点完后重取一次（KX 12-25：早开的页签看不到后挂的格）', () => {
    it('手上这份都回应完：只重取一次；有新挂的格提示「又有 N 格待審」，点了载入；没有新格就不提示', async () => {
        localStorage.setItem('kyg-cr-done:i:b9:vol01', JSON.stringify({ [iid('1:1:1')]: '「甲」' }));
        loadProofing.mockResolvedValueOnce(ok([{ a: '1:1:1', c: '甲' }])).mockResolvedValue(ok([{ a: '1:1:1', c: '甲' }, { a: '1:1:2', c: '乙' }]));
        render(<ProofingClient book="b9" vol="vol01" />);
        expect(await screen.findByTestId('fresh-pending')).toBeTruthy();
        expect(screen.getByTestId('fresh-pending').textContent).toContain('又有 1 格待審');
        expect(loadProofing).toHaveBeenCalledTimes(2);                                     // 载入一次＋点完后重取一次
        fireEvent.click(screen.getByTestId('fresh-load'));
        await waitFor(() => expect(screen.queryAllByTestId('cell-card')).toHaveLength(1));   // 新格 1:1:2 出现（旧格本机已回应、默认藏）
        expect(screen.queryByTestId('fresh-pending')).toBeNull();
    });

    it('重取没有新格：不出提示', async () => {
        localStorage.setItem('kyg-cr-done:i:b9:vol01', JSON.stringify({ [iid('1:1:1')]: '「甲」' }));
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '甲' }]));
        render(<ProofingClient book="b9" vol="vol01" />);
        await waitFor(() => expect(loadProofing).toHaveBeenCalledTimes(2));
        await new Promise(r => setTimeout(r, 20));
        expect(screen.queryByTestId('fresh-pending')).toBeNull();
        expect(loadProofing).toHaveBeenCalledTimes(2);                                     // 只重取这一次
    });
});

describe('旧版「非字」票不算已回应（none 12-12 起下游丢弃，条目仍待审）', () => {
    it('本机记着的「非字」「图上没有字」「字＋非字」读出时丢掉，格重新出现、不计入已回应；现在的非字（ai_confirm_none）和别的回应照旧算', async () => {
        localStorage.setItem('kyg-cr-done:i:b8:vol01', JSON.stringify({
            [iid('1:1:1')]: '非字', [iid('1:1:2')]: '图上没有字', [iid('1:1:3')]: '「甲」＋非字',
            [iid('1:1:4')]: 'ai_confirm_none', [iid('1:1:5')]: '「乙」', [iid('1:1:6')]: '其他',
        }));
        loadProofing.mockResolvedValue(ok(['1:1:1', '1:1:2', '1:1:3', '1:1:4', '1:1:5', '1:1:6', '1:1:7'].map(a => ({ a, c: '甲' }))));
        render(<ProofingClient book="b8" vol="vol01" />);
        await waitFor(() => expect(screen.queryAllByTestId('cell-card').map(e => e.id)).toEqual(['cell-1:1:1', 'cell-1:1:2', 'cell-1:1:3', 'cell-1:1:7']));
        expect(document.body.textContent).toContain('您已回应 3 / 7');
        localStorage.clear();
    });
});

describe('复审格（cv republish --recheck）', () => {
    it('说明和已有判断常显在机器判断最前面，不用展开', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '9:7:17', c: '由', note: '旧裁 山，新票 由，请定', prior: { c: '山', ts: '2026-10-22T08:00:00Z' } }]));
        render(<ProofingClient book="b5" vol="vol01" />);
        expect((await screen.findByTestId('recheck-note')).textContent).toContain('再看一次：旧裁 山，新票 由，请定');
        expect(screen.getByTestId('recheck-prior').textContent).toContain('2026-10-22 判为「山」。这次提交的选择会替代它');
    });
});

describe('切坏格一类（GUJI-624）', () => {
    it('有两类以上时出类别筛选；点「切坏格」只留切坏格，点「全部」回来', async () => {
        loadProofing.mockResolvedValue(ok([
            { a: '9:7:17', c: '己', cls: 'near_form' },
            { a: '89:7:2', c: '', cls: 'seg_defect', why: ['seg_defect'] },
            { a: '89:7:3', c: '', cls: 'seg_defect', why: ['seg_defect'] },
        ]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const bar = await screen.findByTestId('class-filter');
        expect(bar.textContent).toContain('全部 3');
        expect(bar.textContent).toContain('看整页/切分 2');
        fireEvent.click(screen.getByRole('button', { name: '看整页/切分 2' }));
        await waitFor(() => expect(screen.getAllByTestId('cell-card')).toHaveLength(2));
        expect(screen.getAllByPlaceholderText('看书影写字')).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: '全部 3' }));
        await waitFor(() => expect(screen.getAllByTestId('cell-card')).toHaveLength(3));
    });

    it('只有一类时不出筛选条', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '9:7:17', c: '己', cls: 'near_form' }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByTestId('cell-card');
        expect(screen.queryByTestId('class-filter')).toBeNull();
        expect(screen.getByPlaceholderText('另写一字')).toBeTruthy();
    });
});

describe('校对面板顶部信息条', () => {
    it('有册名、回应进度和「返回阅读」（指回这一章）；不再有独立页的页头与说明', async () => {
        loadProofing.mockResolvedValue({ ...ok([{ a: '9:1:1', c: '甲', why: [] }]), chapterTitle: '卷首' });
        render(<ProofingClient book="b1" vol="001" />);
        const bar = await screen.findByTestId('proofing-bar');
        expect(within(bar).getByRole('link', { name: /返回阅读/ })).toHaveAttribute('href', '/read/b1/001');
        expect(bar).toHaveTextContent('卷首');
        expect(bar).toHaveTextContent('您已回应 0 / 1');
        expect(screen.queryByTestId('proofing-header')).toBeNull();
        expect(screen.queryByTestId('proofing-intro')).toBeNull();
    });
    it('取不到待校对的字时仍有信息条和返回阅读', async () => {
        loadProofing.mockResolvedValue({ status: 'none' });
        render(<ProofingClient book="b1" vol="002" />);
        await waitFor(() => expect(screen.getByText('这一章暂时没有待校对的字。')).toBeTruthy());
        expect(screen.getByRole('link', { name: /返回阅读/ })).toHaveAttribute('href', '/read/b1/002');
    });
});

describe('精校页：符号、篆字等＝图形（char v0.3 图片格，GUJI-742）', () => {
    let fetchSpy: jest.Mock;
    beforeEach(() => {
        fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        localStorage.clear(); // 已回应记录按条目存，别让上一条用例的「已提交」带过来
    });
    const body = (i: number) => JSON.parse(fetchSpy.mock.calls[i][1].body);

    it('选「符号、篆字等」不再另出说明框（说明写在备注里），也不直接提交', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '148:2:14', c: '口', cand: [{ c: '日' }] }]));
        render(<ProofingClient book="b12" vol="005" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(screen.getByRole('radio', { name: '符号、篆字等' }));
        expect(screen.queryByLabelText('图形说明')).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('备注里写的说明随确认交上：choice=figure、alt＝备注，不带字；快捷键 g 同样选中', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '148:2:14', c: '口', cand: [{ c: '日' }] }]));
        render(<ProofingClient book="b12" vol="005" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(await screen.findByTestId('only-open'));      // 取消「只看还没回应的」：这条用例要在交过的卡上接着点
        fireEvent.keyDown(document, { key: 'g' });
        fireEvent.change(await screen.findByLabelText('备注'), { target: { value: ' 左半圈连一实点 ' } });
        fireEvent.click(screen.getByRole('button', { name: '日' }));      // 选字不影响：图形没有字，提交时丢掉
        fireEvent.click(screen.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ book: 'b12', a: '148:2:14', choice: 'figure', alt: '左半圈连一实点', note: '左半圈连一实点' });
        expect(body(0).char).toBeUndefined();
        expect(await screen.findByTestId('done-badge')).toBeTruthy();
    });

    it('说明可空：不带 alt 也能提交', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '148:2:14', c: '口' }]));
        render(<ProofingClient book="b12" vol="005" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(screen.getByRole('radio', { name: '符号、篆字等' }));
        fireEvent.click(screen.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(body(0)).toMatchObject({ choice: 'figure' });
        expect(body(0).alt).toBeUndefined();
    });

    it('已交图形后切回「正常字符」再选字：改交 char，不再带图形', async () => {
        loadProofing.mockResolvedValue(ok([{ a: '148:2:14', c: '口', cand: [{ c: '日' }] }]));
        render(<ProofingClient book="b12" vol="005" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(await screen.findByTestId('only-open'));      // 取消「只看还没回应的」：这条用例要在交过的卡上接着点
        fireEvent.click(screen.getByRole('radio', { name: '符号、篆字等' }));
        fireEvent.click(screen.getByTestId('kind-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        fireEvent.click(await screen.findByRole('radio', { name: '正常字符' }));
        fireEvent.click(await screen.findByRole('button', { name: /日/ }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        expect(body(1)).toMatchObject({ choice: 'char', char: '日' });
        expect(body(1).alt).toBeUndefined();
    });
});

describe('同字归并（12-22 批量确认）', () => {
    /** 每格都有自己的框（同字归并只收有框的格：没图读者没法核对）；页码取格号第一段 */
    const okc = (cells: unknown[]) => {
        const cs = withItems(cells) as { a: string }[];
        const boxes = new Map(cs.map((c, i) => [c.a, [100 + i, 200, 50, 60]] as [string, number[]]));
        const pages = new Map([...new Set(cs.map(c => Number(c.a.split(':')[0])))].map(n => [n, { seq: String(n).padStart(4, '0'), width: 1000, height: 1500 }] as [number, { seq: string; width: number; height: number }]));
        return { status: 'ok', pending: { cells: cs }, cord: { boxes, pages, iiifVol: null }, versionKey: 'default', pendingFile: '001.pending.json' };
    };
    const cd = (a: string, ...cs: string[]) => ({ a, c: cs[0], cands: { top: 3, list: cs.map(c => ({ c })) } });
    // 每页都有书影（同字归并只收书影取得到的格）
    beforeEach(() => { loadFacsimile.mockResolvedValue(Array.from({ length: 12 }, (_, i) => { const seq = String(i + 1).padStart(4, '0'); return { seq, url: `https://x/${seq}/1200.webp`, hiresUrl: `https://x/${seq}/1000.webp`, width: 1000, height: 1500 }; })); });
    const okBatch = (n: number) => ({ ok: true, status: 200, json: async () => ({ success: true, results: Array.from({ length: n }, () => ({ ok: true })) }) });

    it('字对整簇：同一对（ask,cur）的格一簇，剔除一格后一次确认成「图上的字」：每票 via=pair、带簇键与当时展示的格；不进同字归并', async () => {
        const fetchSpy = jest.fn().mockResolvedValue(okBatch(2));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const pr = (a: string, ask: string, cur: string) => ({ ...cd(a, cur, ask), askChar: ask, curChar: cur, note: `异体字：图上是${ask}还是${cur}？` });
        loadProofing.mockResolvedValue(okc([pr('3:1:1', '蘇', '蓆'), pr('3:1:2', '蘇', '蓆'), pr('3:1:3', '蘇', '蓆'), pr('3:2:1', '彙', '彚'), { ...pr('3:2:2', '己', '已'), askChar: '己', curChar: '已' }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('pair-tile');
        expect(tiles).toHaveLength(3);                                    // 蘇／蓆 一簇 3 格；彙／彚 只 1 格不成簇；混用字 己已 不进
        expect(screen.queryByTestId('same-char-review')).toBeNull();
        expect(screen.getByTestId('pair-head').textContent).toContain('圖上是「蘇」還是「蓆」');
        fireEvent.click(tiles[2]);                                        // 剔除 3:1:3
        expect(screen.getByTestId('pair-confirm-ask').textContent).toBe('這 2 格都是「蘇」，1 格剔除');
        fireEvent.click(screen.getByTestId('pair-confirm-ask'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
        expect(body.votes.map((v: { a: string }) => v.a)).toEqual(['3:1:1', '3:1:2']);
        expect(body.votes.every((v: { choice: string; char: string; via: string; grp: string; grp_n: number; grp_shown: string }) => v.choice === 'char' && v.char === '蘇' && v.via === 'pair' && v.grp === '蓆蘇' && v.grp_n === 3 && v.grp_shown === '3:1:1,3:1:2,3:1:3')).toBe(true);
    });

    it('字对整簇：裁图没取到的格不算进「這 N 格」，也不会被确认', async () => {
        const fetchSpy = jest.fn().mockResolvedValue(okBatch(2));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadFacsimile.mockResolvedValue(Array.from({ length: 12 }, (_, i) => { const seq = String(i + 1).padStart(4, '0'); return { seq, url: `https://x/${seq}/1200.webp`, hiresUrl: i === 2 ? `https://x/broken${seq}/1000.webp` : `https://x/${seq}/1000.webp` }; }));
        const pr = (a: string) => ({ ...cd(a, '蓆', '蘇'), askChar: '蘇', curChar: '蓆' });
        loadProofing.mockResolvedValue(okc([pr('1:1:1'), pr('2:1:1'), pr('3:1:1')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('pair-tile');
        await waitFor(() => expect(screen.getByTestId('pair-confirm-ask').textContent).toBe('這 2 格都是「蘇」'));
        expect(screen.getByTestId('pair-pending').textContent).toContain('沒有圖的格不會被確認（1 格）');
        fireEvent.click(screen.getByTestId('pair-confirm-ask'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body).votes.map((v: { a: string }) => v.a)).toEqual(['1:1:1', '2:1:1']);
    });

    it('字对整簇：确认后出现「撤銷這一簇」，点了给每格补一张 unsure 票（via=pair_undo），格回到簇里', async () => {
        const fetchSpy = jest.fn().mockResolvedValue(okBatch(2));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const pr = (a: string) => ({ ...cd(a, '蓆', '蘇'), askChar: '蘇', curChar: '蓆' });
        loadProofing.mockResolvedValue(okc([pr('1:1:1'), pr('2:1:1')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('pair-tile');
        await waitFor(() => expect(screen.getByTestId('pair-confirm-ask').textContent).toBe('這 2 格都是「蘇」'));
        fireEvent.click(screen.getByTestId('pair-confirm-ask'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('pair-tile')).toBeNull();                    // 确认后簇收起
        fireEvent.click(await screen.findByTestId('pair-undo'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        const undo = JSON.parse(fetchSpy.mock.calls[1][1].body);
        expect(undo.votes.every((v: { char?: string }) => v.char === undefined)).toBe(true);   // 撤销票不带 char（带了会被下游挂起成 guess）
        expect(undo.votes.map((v: { a: string; choice: string; via: string; grp: string }) => [v.a, v.choice, v.via, v.grp])).toEqual([['1:1:1', 'unsure', 'pair_undo', '蓆蘇'], ['2:1:1', 'unsure', 'pair_undo', '蓆蘇']]);
        await waitFor(() => expect(screen.getAllByTestId('pair-tile')).toHaveLength(2));   // 两格回到簇里
        expect(screen.queryByTestId('pair-log-item')).toBeNull();
    });

    it('字对整簇：大簇分块顺序发（每块≤6 票、同时只一个在路上）；中间一块失败：提示「已存 X／Y」，已存的格留在撤销名单、没存的回待审', async () => {
        let live = 0, maxLive = 0;
        const sizes: number[] = [];
        const fetchSpy = jest.fn().mockImplementation(async (_u: string, init: { body: string }) => {
            const n = JSON.parse(init.body).votes.length;
            sizes.push(n);
            live++; maxLive = Math.max(maxLive, live);
            await new Promise(r => setTimeout(r, 5));
            live--;
            if (sizes.length === 2) return { ok: false, status: 400, json: async () => ({ success: false, error: '坏了' }) };
            return okBatch(n);
        });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const pr = (i: number) => ({ ...cd(`${(i % 12) + 1}:1:${i + 1}`, '蓆', '蘇'), askChar: '蘇', curChar: '蓆' });
        loadProofing.mockResolvedValue(okc(Array.from({ length: 14 }, (_, i) => pr(i))));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('pair-tile');
        await waitFor(() => expect(screen.getByTestId('pair-confirm-ask').textContent).toBe('這 14 格都是「蘇」'));
        fireEvent.click(screen.getByTestId('pair-confirm-ask'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        expect(sizes).toEqual([6, 6, 2]);
        expect(maxLive).toBe(1);
        await waitFor(() => expect(screen.getByText(/已存 8／14 格，其餘 6 格沒存上/)).toBeTruthy());
        await waitFor(() => expect(screen.getAllByTestId('pair-tile')).toHaveLength(6));    // 没存上的 6 格回到簇里
        expect(screen.getByTestId('pair-log').textContent).toContain('8');                  // 已存的 8 格仍可撤销
    });

    it('同字逐图确认组：现字＝候选首位、被备注挡出同字歸並的格成组，备注摆在图下；确认票 via=group、带 grp，出「撤銷」入口；图没画好前不能确认', async () => {
        const fetchSpy = jest.fn().mockResolvedValue(okBatch(2));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const vc = (a: string, note: string) => ({ ...cd(a, '戟', '㦸'), note });
        loadProofing.mockResolvedValue(okc([vc('1:1:1', '候选戟'), vc('2:1:1', '书文㦸'), vc('3:1:1', '另一条')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('view-char-tile');
        expect(tiles).toHaveLength(3);
        expect(screen.queryByTestId('same-char-review')).toBeNull();
        expect(screen.getAllByTestId('view-char-note').map(n => n.textContent)).toEqual(['候选戟', '书文㦸', '另一条']);
        expect(screen.getByTestId('view-char-review').textContent).toContain('請逐張看圖');
        await waitFor(() => expect((screen.getByTestId('view-char-confirm') as HTMLButtonElement).disabled).toBe(false));   // 图都画好了才能点
        fireEvent.click(tiles[2]);                                                        // 剔除第三格
        fireEvent.click(screen.getByTestId('view-char-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
        expect(body.votes.map((v: { a: string }) => v.a)).toEqual(['1:1:1', '2:1:1']);
        expect(body.votes.every((v: { choice: string; char: string; via: string; grp: string; grp_n: number }) => v.choice === 'char' && v.char === '戟' && v.via === 'group' && v.grp === '戟戟' && v.grp_n === 3)).toBe(true);
        expect(await screen.findByTestId('pair-undo')).toBeTruthy();                      // 撤销入口与整簇共用
    });

    it('同字逐图确认组：备注提示可能是别的字（文意读作、图上像、原图是…）的格默认剔除；「都是別的字」填字后把默认剔除的格确认成那个字，其余格仍可确认成现字', async () => {
        const fetchSpy = jest.fn().mockImplementation(async (_u: string, init: { body: string }) => okBatch(JSON.parse(init.body).votes.length));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const vc = (a: string, note: string) => ({ ...cd(a, '太', '大'), note });
        loadProofing.mockResolvedValue(okc([vc('1:1:1', '书文疑错，文意读作大'), vc('2:1:1', '图上像大'), vc('3:1:1', '备注一'), vc('4:1:1', '备注二')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('view-char-tile');
        expect(tiles).toHaveLength(4);
        expect(tiles.map(t => t.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false', 'false']);   // 备注提示别的字的两格默认剔除
        expect(tiles[0].textContent).toContain('默認剔除');
        await waitFor(() => expect((screen.getByTestId('view-char-confirm') as HTMLButtonElement).disabled).toBe(false));
        expect(screen.getByTestId('view-char-confirm').textContent).toBe('確認這 2 格都是「太」，2 格剔除');
        // 备注指出是「大」→ 一个按钮把默认剔除的两格确认成大
        expect(screen.getByTestId('view-char-other-confirm').textContent).toContain('這 2 格（默認剔除的）都是「大」');
        fireEvent.click(screen.getByTestId('view-char-other-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
        expect(body.votes.map((v: { a: string; char: string; via: string; grp: string }) => [v.a, v.char, v.via, v.grp])).toEqual([['1:1:1', '大', 'group', '太太'], ['2:1:1', '大', 'group', '太太']]);
    });

    it('同字逐图确认组：默认剔除的格按备注指的字分堆（像「去」的、像「土」的各一个按钮），备注没指出字的单独填字；备注关键词在 200 字之后（noteFlag）也默认剔除', async () => {
        const fetchSpy = jest.fn().mockImplementation(async (_u: string, init: { body: string }) => okBatch(JSON.parse(init.body).votes.length));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const vc = (a: string, note: string, extra: object = {}) => ({ ...cd(a, '上', '去'), note, ...extra });
        loadProofing.mockResolvedValue(okc([vc('1:1:1', '图上像「去」'), vc('2:1:1', '图上像去'), vc('3:1:1', '图上像土'), vc('4:1:1', '备注很长', { noteFlag: true }), vc('5:1:1', '备注')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('view-char-tile');
        expect(tiles.map(t => t.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true', 'true', 'false']);   // 第 4 格关键词在被截断的备注之外，靠 noteFlag 默认剔除
        const btns = screen.getAllByTestId('view-char-other-confirm');
        expect(btns.map(b => [b.getAttribute('data-alt'), b.textContent])).toEqual([['去', '這 2 格（默認剔除的）都是「去」'], ['土', '這 1 格（默認剔除的）都是「土」']]);
        await waitFor(() => expect((btns[0] as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(btns[0]);                                                          // 只把像「去」的两格定成去
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body).votes.map((v: { a: string; char: string }) => [v.a, v.char])).toEqual([['1:1:1', '去'], ['2:1:1', '去']]);
        // 备注没指出字的格（第 4 格）单独填字
        fireEvent.change(await screen.findByTestId('view-char-other-input'), { target: { value: '土' } });
        expect(screen.getByTestId('view-char-free').textContent).toContain('1 格備註沒指出是哪個字');
    });

    it('同字逐图确认组：默认剔除后一堆里不足 2 格的不成组（1 格提示别的字＋1 格没提示）；全是提示别的字的格仍成组', async () => {
        loadProofing.mockResolvedValue(okc([{ ...cd('1:1:1', '作', '俗'), note: '图上像俗' }, { ...cd('2:1:1', '作', '俗'), note: '备注' },
            { ...cd('3:1:1', '太', '大'), note: '图上像大' }, { ...cd('4:1:1', '太', '大'), note: '文意读作大' }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('view-char-tile');
        expect(tiles).toHaveLength(2);                                                    // 只有太组（两格都默认剔除）
        expect(screen.getByTestId('view-char-groups').textContent).toContain('太');
        expect(screen.getByTestId('view-char-groups').textContent).not.toContain('作');
    });

    it('字对整簇：整簇提交失败时不留「撤銷」入口（格已恢复为待审）', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ success: false, error: '坏了' }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const pr = (a: string) => ({ ...cd(a, '蓆', '蘇'), askChar: '蘇', curChar: '蓆' });
        loadProofing.mockResolvedValue(okc([pr('1:1:1'), pr('2:1:1')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('pair-tile');
        await waitFor(() => expect(screen.getByTestId('pair-confirm-ask').textContent).toBe('這 2 格都是「蘇」'));
        fireEvent.click(screen.getByTestId('pair-confirm-ask'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
        await waitFor(() => expect(screen.queryByTestId('pair-log-item')).toBeNull());
    });

    it('字对整簇：撤销入口刷新页面后还在（55 分钟内可撤、格仍在待审单上），过期的只留说明', async () => {
        const pr = (a: string) => ({ ...cd(a, '蓆', '蘇'), askChar: '蘇', curChar: '蓆' });
        loadProofing.mockResolvedValue(okc([pr('1:1:1'), pr('2:1:1')]));
        localStorage.setItem('kyg-pair-log:b1:vol01', JSON.stringify([
            { id: 1, ts: Date.now() - 10 * 60000, char: '蘇', grp: '蘇蓆', shown: ['1:1:1', '2:1:1'], keys: ['1:1:1', '2:1:1', '9:9:9'] },
            { id: 2, ts: Date.now() - 70 * 60000, char: '蓆', grp: '蘇蓆', shown: ['1:1:1'], keys: ['1:1:1'] }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const items = await screen.findAllByTestId('pair-log-item');
        expect(items).toHaveLength(2);                                    // 10 分钟前的可撤销；70 分钟前的只剩说明
        expect(items[0].textContent).toContain('剛才把 2 格定成「蘇」');       // 9:9:9 已不在待审单上（已落字）→ 不算
        expect(items[0].querySelector('[data-testid=pair-undo]')).toBeTruthy();
        expect(items[1].querySelector('[data-testid=pair-undo]')).toBeNull();
        expect(screen.getByTestId('pair-undo-expired').textContent).toContain('已過 55 分鐘');
        localStorage.clear();
    });

    it('建议同字的格排成一组（≥2 格才有）；剔除一格后确认：一个请求交其余各格，每票带 via=group、各自候选名次，剔除的留在下面逐格卡', async () => {
        const fetchSpy = jest.fn().mockResolvedValue(okBatch(2));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(okc([cd('3:1:1', '王', '玉'), cd('3:1:2', '王', '玉'), cd('3:1:3', '玉', '王'), cd('3:1:4', '王'), { a: '3:2:1', c: '天', cands: { top: 3, list: [{ c: '夭' }] } }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('same-char-tile');
        expect(tiles).toHaveLength(3);                                   // 王 组：3:1:1、3:1:2、3:1:4（3:1:3 建议的是玉，只此一格，不成组）
        expect(screen.getByTestId('same-char-groups').textContent).toContain('3');
        expect(screen.getByTestId('same-char-near')).toBeTruthy();       // 王 是形近字，提示务必逐格看图
        expect(screen.getAllByTestId('cell-card')).toHaveLength(5);      // 逐格卡照常都在
        fireEvent.click(tiles[1]);                                       // 剔除 3:1:2
        expect(tiles[1].getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByTestId('same-char-confirm').textContent).toBe('確認這 2 格都是「王」，1 格剔除');
        fireEvent.click(screen.getByTestId('same-char-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
        expect(body.votes).toHaveLength(2);
        expect(body.aid).toBeTruthy();
        expect(body.votes.map((v: { a: string }) => v.a)).toEqual(['3:1:1', '3:1:4']);
        expect(body.votes.every((v: { choice: string; char: string; via: string; pick_src: string; t: number; item: string }) => v.choice === 'char' && v.char === '王' && v.via === 'group' && v.pick_src === 'cand' && v.t > 0 && /^pi_/.test(v.item))).toBe(true);
        expect(body.votes[0]).toMatchObject({ pick_rank: 1, pick_shown: true, cands_shown: '王玉' });
        // 交过的两格收起，剔除的 3:1:2 和其余格还在
        await waitFor(() => expect(screen.getAllByTestId('cell-card').map(c => c.id)).toEqual(['cell-3:1:2', 'cell-3:1:3', 'cell-3:2:1']));
        expect(screen.queryByTestId('same-char-review')).toBeNull();     // 只剩剔除的一格，不再成组
        await waitFor(() => expect(Object.keys(JSON.parse(localStorage.getItem('kyg-cr-done:i:b1:vol01') ?? '{}')).sort()).toEqual([iid('3:1:1'), iid('3:1:4')]));
    });

    it('同字归并可改为常见候选字或任意自定义单字，主按钮联动后一次提交；多字提示并禁用确认', async () => {
        const fetchSpy = jest.fn().mockResolvedValue(okBatch(2));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(okc([cd('3:1:1', '㣲', '微'), cd('3:1:2', '㣲', '微')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('same-char-tile');
        const chip = screen.getByTestId('same-char-alt-chip');
        expect(chip.getAttribute('data-char')).toBe('微');
        expect(screen.getByTestId('same-char-confirm').textContent).toBe('確認這 2 格都是「㣲」');

        // 手动输入多字：禁用确认并提示
        fireEvent.change(screen.getByTestId('same-char-other-input'), { target: { value: '微細' } });
        expect((screen.getByTestId('same-char-confirm') as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId('same-char-other-warn').textContent).toContain('單個字');

        // 输入自定义单字再改回原字
        fireEvent.change(screen.getByTestId('same-char-other-input'), { target: { value: '徴' } });
        expect(screen.getByTestId('same-char-confirm').textContent).toBe('確認這 2 格都是「徴」');
        fireEvent.click(screen.getByTestId('same-char-other-reset'));
        expect(screen.getByTestId('same-char-confirm').textContent).toBe('確認這 2 格都是「㣲」');

        // 一键点候选字「微」，主按钮联动并一次提交
        fireEvent.click(chip);
        expect(chip.getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByTestId('same-char-confirm').textContent).toBe('確認這 2 格都是「微」');
        fireEvent.click(screen.getByTestId('same-char-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
        expect(body.votes).toHaveLength(2);
        expect(body.votes.every((v: { choice: string; char: string; via: string }) => v.choice === 'char' && v.char === '微' && v.via === 'group')).toBe(true);
    });

    it('后台某票没交上：只恢复那一格并报错，本机只记交成的', async () => {
        (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: false, results: [{ ok: true }, { ok: false, error: '服务器错误' }] }) });
        loadProofing.mockResolvedValue(okc([cd('3:1:1', '羨', '美'), cd('3:1:2', '羨', '美')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('same-char-tile');
        fireEvent.click(screen.getByTestId('same-char-confirm'));
        expect((await screen.findByTestId('sync-failed')).textContent).toMatch(/^没交上（服务器错误/);
        await waitFor(() => expect(screen.getAllByTestId('cell-card').map(c => c.id)).toEqual(['cell-3:1:2']));
        expect(Object.keys(JSON.parse(localStorage.getItem('kyg-cr-done:i:b1:vol01') ?? '{}'))).toEqual([iid('3:1:1')]);
    });

    it('整批没发出去：每格恢复为待审；全部剔除时按钮不可点，可以「這批都留給逐格細看」', async () => {
        (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({ success: false }) });
        loadProofing.mockResolvedValue(okc([cd('3:1:1', '羨', '美'), cd('3:1:2', '羨', '美')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('same-char-tile');
        fireEvent.click(screen.getByTestId('same-char-confirm'));
        await screen.findByTestId('sync-failed');
        await waitFor(() => expect(screen.getAllByTestId('same-char-tile')).toHaveLength(2));   // 恢复回归并卡里
        const tiles = screen.getAllByTestId('same-char-tile');
        tiles.forEach(t => fireEvent.click(t));
        expect((screen.getByTestId('same-char-confirm') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId('same-char-skip'));
        expect(screen.queryByTestId('same-char-review')).toBeNull();
        expect(screen.getAllByTestId('cell-card')).toHaveLength(2);
    });

    it('已回应的、挪去细看的、复审格不进组；一组超过 40 格每次只排 40', async () => {
        (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue(okBatch(40));
        const cells = Array.from({ length: 45 }, (_, i) => cd(`4:1:${i + 1}`, '羨', '美'));
        cells[0] = { ...cells[0], prior: { c: '美' } } as never;
        loadProofing.mockResolvedValue(okc(cells));
        render(<ProofingClient book="b1" vol="vol01" />);
        expect(await screen.findAllByTestId('same-char-tile')).toHaveLength(40);
        expect(screen.getByTestId('same-char-review').textContent).toContain('共 44 個');
        fireEvent.click(screen.getByTestId('same-char-confirm'));
        await waitFor(() => expect(screen.getAllByTestId('same-char-tile')).toHaveLength(4));
    });

    it('书影取不到的页：这页的格不进组（没图读者没法核对）', async () => {
        loadFacsimile.mockResolvedValue([]);
        loadProofing.mockResolvedValue(okc([cd('3:1:1', '羨', '美'), cd('3:1:2', '羨', '美')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        await waitFor(() => expect(loadFacsimile).toHaveBeenCalled());
        expect(screen.queryByTestId('same-char-review')).toBeNull();
    });

    it('建议從的格整个不进组（字表）；识别首选与建议字不同且把握高的格不进组（爾／尔），建议字就是识别首选的（从）照常成组', async () => {
        const withOcr = (a: string, ...list: unknown[]) => ({ a, c: (list[0] as { c: string }).c, ref: { c: (list.find(x => (x as { ref?: boolean }).ref) as { c: string } | undefined)?.c ?? (list[0] as { c: string }).c }, cands: { top: 3, list } });
        loadProofing.mockResolvedValue(okc([
            cd('3:1:1', '從', '久'), cd('3:1:2', '從', '久'),                                   // 字表挡住
            withOcr('3:4:1', { c: '爾' }, { c: '尔', ocr: { rank: 1, s: 0.99 } }), withOcr('3:4:2', { c: '爾' }, { c: '尔', ocr: { rank: 1, s: 0.99 } }),   // 识别首选是尔：不成组
            withOcr('3:2:1', { c: '从', ocr: { rank: 1, s: 0.998 } }, { c: '從' }), withOcr('3:2:2', { c: '从', ocr: { rank: 1, s: 0.998 } }, { c: '從' }),  // 从：图与建议字一致，成组
        ]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByTestId('same-char-review');
        const text = [...screen.getByTestId('same-char-groups').querySelectorAll('button:not([data-testid])')].map(b => b.textContent).join(',');
        expect(text).toContain('从');
        expect(text).not.toContain('從');
        expect(text).not.toContain('爾');
    });

    it('没有自己的框的格、占位符（〓）不进组；组多于 14 个时多的折起来', async () => {
        (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue(okBatch(2));
        const base = [cd('3:1:1', '羨', '美'), cd('3:1:2', '羨', '美'), cd('3:1:3', '〓'), cd('3:1:4', '〓')];
        const r = okc(base) as { cord: { boxes: Map<string, number[]> } };
        r.cord.boxes.delete('3:1:2');                                   // 这格没有框：只剩 1 格，羨 不成组
        loadProofing.mockResolvedValue(r);
        const { unmount } = render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        expect(screen.queryByTestId('same-char-review')).toBeNull();
        unmount();
        const chars = [...'一二三四五六七八九十甲乙丙丁戊辛庚'];
        loadProofing.mockResolvedValue(okc(chars.flatMap((c, i) => [cd(`5:${i + 1}:1`, c), cd(`5:${i + 1}:2`, c)])));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByTestId('same-char-review');
        const chips = () => screen.getByTestId('same-char-groups').querySelectorAll('button:not([data-testid])').length;
        expect(chips()).toBe(14);
        fireEvent.click(screen.getByTestId('same-char-more'));
        expect(chips()).toBe(17);
    });
});

describe('快速确认（用户 10-24）', () => {
    const occ = (a: string, r: string, x = 0) => ({ a, c: r, cls: 'occluded', why: ['occluded'], ref: { c: r }, occ: { c: r } });

    it('quickPick：只收遮挡且参校本有字；字组里的字（形近靠文意、异体按刻形）、复审、参校本无字、以前判过别的字、非遮挡都不收', () => {
        const { quickPick } = jest.requireActual('@/lib/proofing');
        expect(quickPick(occ('1:1:1', '欽'))).toEqual({ group: 'occluded', char: '欽' });
        expect(quickPick(occ('1:1:1', '曰'))).toBeNull();      // 日曰要靠文意
        expect(quickPick(occ('1:1:1', '巻'))).toBeNull();      // 卷巻按刻形定码位
        expect(quickPick({ a: '1', cls: 'occluded', ref: { c: '欽' }, occ: { refBlank: true } })).toBeNull();
        expect(quickPick({ a: '1', cls: 'occluded' })).toBeNull();
        expect(quickPick({ a: '1', cls: 'other', ref: { c: '天' }, libTop: [{ c: '天', s: 0.9 }] })).toBeNull();
        expect(quickPick({ ...occ('1', '欽'), prior: { c: '歆' } })).toBeNull();
        expect(quickPick({ ...occ('1', '欽'), stale: { c: '歆' } })).toBeNull();
    });

    it('快速確認的名次按参校本字在这张卡候选里的位置记，候选先后调了也不记错（识别首选排前面时参校字是第 3）', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        const mk = (a: string) => ({ ...occ(a, '欽'), cands: { top: 3, list: [{ c: '歆', ocr: { rank: 1, s: 0.9 } }, { c: '飲' }, { c: '欽' }] } });
        loadProofing.mockResolvedValue(ok([mk('3:1:1'), mk('3:1:2')]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('quick-tile');
        fireEvent.click(screen.getByTestId('quick-confirm'));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        const bodies = fetchSpy.mock.calls.map(c => JSON.parse(c[1].body));
        expect(bodies.map(b => [b.char, b.pick_src, b.pick_rank])).toEqual([['欽', 'cand', 3], ['欽', 'cand', 3]]);
    });

    it('合条件的格进网格、不进逐格卡片；勾一格存疑后确认：其余按参校本提交，存疑的挪到下面逐格细看', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([occ('3:1:1', '欽'), occ('3:1:2', '定', 96), occ('3:1:3', '四', 192), { a: '3:2:1', c: '天', cand: [{ c: '夭' }] }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        const tiles = await screen.findAllByTestId('quick-tile');
        expect(tiles).toHaveLength(3);
        expect(screen.getAllByTestId('cell-card')).toHaveLength(1);       // 只剩不合条件的那格
        fireEvent.click(tiles[1]);
        expect(tiles[1].getAttribute('aria-pressed')).toBe('true');
        const btn = screen.getByTestId('quick-confirm');
        expect(btn.textContent).toBe('确认这 2 格，1 格存疑挪去细看');
        fireEvent.click(btn);
        await waitFor(() => expect(screen.queryByTestId('quick-review')).toBeNull());
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        const bodies = fetchSpy.mock.calls.map(c => JSON.parse(c[1].body));
        expect(bodies.map(b => [b.a, b.choice, b.char, b.pick_src, b.pick_rank])).toEqual([['3:1:1', 'char', '欽', 'cand', 1], ['3:1:3', 'char', '四', 'cand', 1]]);
        const cards = screen.getAllByTestId('cell-card');
        expect(cards.map(c => c.id)).toEqual(['cell-3:2:1', 'cell-3:1:2']);  // 存疑的排在最后
        expect(JSON.parse(localStorage.getItem('kyg-cr-defer:i:b1:vol01') ?? '[]')).toEqual([iid('3:1:2')]);
    });

    it('只有一类时不出分类按钮；后台提交失败的格恢复为待审并报错', async () => {
        const fetchSpy = jest.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) })
            .mockResolvedValue({ ok: false, status: 429, json: async () => ({ success: false }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([occ('3:1:1', '欽'), occ('3:1:2', '定', 96), occ('3:1:3', '四', 192)]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByTestId('quick-review');
        expect(screen.getByTestId('quick-review').textContent).toContain('选「符号、篆字等」');   // GUJI-737：图形先标存疑，到下面卡片选
        expect(screen.queryByTestId('quick-groups')).toBeNull();
        fireEvent.click(screen.getByTestId('quick-confirm'));
        expect((await screen.findByTestId('sync-failed')).textContent).toMatch(/^没交上（提交太频繁/);
        expect(screen.getAllByTestId('quick-tile')).toHaveLength(2);     // 没交上的恢复回网格里
        expect(Object.keys(JSON.parse(localStorage.getItem('kyg-cr-done:i:b1:vol01') ?? '{}'))).toEqual([iid('3:1:1')]);   // 本机只记服务端确认过的
    });

    it('乐观提交：接口还没回就先收起这一格，成功后才落本机存档', async () => {
        let finish!: (v: unknown) => void;
        const fetchSpy = jest.fn().mockReturnValue(new Promise(r => { finish = r; }));
        (global as { fetch?: unknown }).fetch = fetchSpy;
        loadProofing.mockResolvedValue(ok([{ a: '5:1:1', c: '己', cand: [{ c: '已' }, { c: '巳' }] }, { a: '5:1:2', c: '日', cand: [{ c: '曰' }] }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(screen.getAllByRole('button', { name: /选「已」|^已/ })[0]);
        await waitFor(() => expect(screen.getAllByTestId('cell-card')).toHaveLength(1));    // 接口没回，已经收起
        expect(localStorage.getItem('kyg-cr-done:i:b1:vol01')).toBeNull();
        finish({ ok: true, json: async () => ({ success: true }) });
        await waitFor(() => expect(localStorage.getItem('kyg-cr-done:i:b1:vol01')).not.toBeNull());
        expect(JSON.parse(localStorage.getItem('kyg-cr-done:i:b1:vol01') ?? '{}')).toHaveProperty([iid('5:1:1')]);
    });

    it('乐观提交最终失败：恢复为待审并显示错误', async () => {
        (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({ success: false }) });
        loadProofing.mockResolvedValue(ok([{ a: '5:1:1', c: '己', cand: [{ c: '已' }, { c: '巳' }] }]));
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        fireEvent.click(screen.getAllByRole('button', { name: /选「已」|^已/ })[0]);
        expect((await screen.findByTestId('sync-failed')).textContent).toContain('已恢复为待审');
        expect(screen.getAllByTestId('cell-card')).toHaveLength(1);
        expect(screen.getByTestId('cell-error').textContent).toContain('没交上');
        expect(localStorage.getItem('kyg-cr-done:i:b1:vol01')).toBeNull();
    });
});

describe('合审（跨册）与目录', () => {
    const index = { b9: { '001': { n: 1 }, '002': { n: 2 }, '003': { n: 0 } } };
    const volOk = (rev: string, cells: unknown[]) => ({ status: 'ok', pending: { cells: withItems(cells) }, cord: null, versionKey: 'default', pendingFile: `${rev}.pending.json` });
    const setup = () => {
        loadProofIndex.mockResolvedValue(index);
        loadProofing.mockImplementation(async (_d: unknown, _b: string, v: string) =>
            v === '001' ? volOk('001-r1', [{ a: '1:1:1', c: '己', cand: [{ c: '已', score: 0.9 }] }])
                : volOk('002-r2', [{ a: '1:1:1', c: '巳', cand: [{ c: '已', score: 0.8 }] }, { a: '1:1:2', c: '己' }]));
    };

    it('合审：只载入还有待审的册，同格号不同册各自一张卡，册标题带剩余数', async () => {
        setup();
        render(<ProofingClient book="b9" vol="_all" />);
        await waitFor(() => expect(screen.getAllByTestId('cell-card')).toHaveLength(3));
        expect(loadProofing.mock.calls.map(c => c[2]).sort()).toEqual(['001', '002']);   // 003（n=0）不载
        const heads = screen.getAllByTestId('vol-head').map(h => h.textContent);
        expect(heads[0]).toContain('册 001'); expect(heads[0]).toContain('剩 1 格');
        expect(heads[1]).toContain('剩 2 格');
    });

    it('合审：待审太多时只载前 200 格，后面的册不载，并提示', async () => {
        loadProofIndex.mockResolvedValue({ b9: { '001': { n: 150 }, '002': { n: 150 }, '003': { n: 150 } } });
        const many = (n: number) => Array.from({ length: n }, (_, i) => ({ a: `1:1:${i + 1}`, c: '己' }));
        loadProofing.mockImplementation(async (_d: unknown, _b: string, v: string) => volOk(`${v}-r`, many(150)));
        render(<ProofingClient book="b9" vol="_all" />);
        const note = await screen.findByTestId('merged-capped');
        expect(note.textContent).toContain('先载入了前 200 格');
        expect(loadProofing.mock.calls.map(c => c[2]).sort()).toEqual(['001', '002']);   // 003 不载
    });

    it('合审：点「现在就载入更多」接着载后面的册；目录里没载入的册点了是链接', async () => {
        loadProofIndex.mockResolvedValue({ b9: { '001': { n: 150 }, '002': { n: 150 }, '003': { n: 150 } } });
        const many = (n: number) => Array.from({ length: n }, (_, i) => ({ a: `1:1:${i + 1}`, c: '己' }));
        loadProofing.mockImplementation(async (_d: unknown, _b: string, v: string) => volOk(`${v}-r`, many(150)));
        render(<ProofingClient book="b9" vol="_all" />);
        const more = await screen.findByTestId('merged-more');
        await waitFor(() => expect(within(screen.getByTestId('proof-toc')).getAllByTestId('toc-item').length).toBeGreaterThan(2));
        const item3 = within(screen.getByTestId('proof-toc')).getAllByTestId('toc-item').find(i => (i.textContent ?? '').includes('003'));
        expect(item3).toHaveAttribute('href', '/discuss?book=b9&vol=003');
        fireEvent.click(more);
        await waitFor(() => expect(loadProofing.mock.calls.map(c => c[2]).sort()).toEqual(['001', '002', '003']));
        await waitFor(() => expect(screen.queryByTestId('merged-capped')).toBeNull());
    });

    it('合审：前面的册全是已回应过的，就往后补载，没回应的排在前面', async () => {
        loadProofIndex.mockResolvedValue({ b9: { '001': { n: 250 }, '002': { n: 5 } } });
        const many = (n: number) => Array.from({ length: n }, (_, i) => ({ a: `1:1:${i + 1}`, c: '己' }));
        localStorage.setItem('kyg-cr-done:i:b9:001', JSON.stringify(Object.fromEntries(many(250).map(c => [iid(c.a), { choice: 'ok' }]))));
        loadProofing.mockImplementation(async (_d: unknown, _b: string, v: string) => v === '001' ? volOk('r1', many(250)) : volOk('r2', many(5)));
        render(<ProofingClient book="b9" vol="_all" />);
        await waitFor(() => expect(loadProofing.mock.calls.map(c => c[2]).sort()).toEqual(['001', '002']));
    });

    it('合审：提交带本格所在册的 vol、条目 id、原格号（不带 rev）；已回应按册各存一份（与单册页共用）', async () => {
        setup();
        const fetchSpy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        (global as { fetch?: unknown }).fetch = fetchSpy;
        render(<ProofingClient book="b9" vol="_all" />);
        await waitFor(() => expect(screen.getAllByTestId('cell-card')).toHaveLength(3));
        const second = screen.getAllByTestId('cell-card')[1];   // 002 册第一格
        fireEvent.click(within(second).getByRole('button', { name: '已' }));
        await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toMatchObject({ book: 'b9', vol: '002', a: '1:1:1', item: iid('1:1:1') });
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body).rev).toBeUndefined();
        await waitFor(() => expect(JSON.parse(localStorage.getItem('kyg-cr-done:i:b9:002') ?? '{}')[iid('1:1:1')]).toBeTruthy());
        expect(localStorage.getItem('kyg-cr-done:i:b9:001')).toBeNull();
    });

    it('单册页有目录：列有待审的册，合审排第一，已清空的册勾选后才列', async () => {
        setup();
        render(<ProofingClient book="b9" vol="002" />);
        const toc = await screen.findByTestId('proof-toc');
        await waitFor(() => expect(within(toc).getAllByTestId('toc-item').length).toBeGreaterThan(1));
        const items = within(toc).getAllByTestId('toc-item').map(i => i.textContent ?? '');
        expect(items[0]).toContain('全部（合审）');
        expect(items.some(t => t.includes('册 003'))).toBe(false);
        fireEvent.click(within(toc).getByTestId('toc-show-all'));
        expect(within(toc).getAllByTestId('toc-item').some(i => (i.textContent ?? '').includes('册 003'))).toBe(true);
        expect(within(toc).getAllByTestId('toc-item')[0]).toHaveAttribute('href', '/discuss?book=b9&vol=_all');
    });
});

describe('目录数字随回应更新', () => {
    it('答一格，目录里这册的剩余数当场减一；现读待审单比总表少，以现读为准', async () => {
        loadProofIndex.mockResolvedValue({ b8: { '001': { n: 5 } } });
        loadProofing.mockResolvedValue({ status: 'ok', pending: { cells: withItems([{ a: '1:1:1', c: '己', cand: [{ c: '已', score: 0.9 }] }, { a: '1:1:2', c: '巳' }]) }, cord: null, versionKey: 'default', pendingFile: '001.pending.json' });
        (global as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
        render(<ProofingClient book="b8" vol="001" />);
        const toc = await screen.findByTestId('proof-toc');
        await waitFor(() => expect(within(toc).getAllByTestId('toc-item')[1].textContent).toContain('2'));   // 总表写 5，现读 2
        fireEvent.click(within(screen.getAllByTestId('cell-card')[0]).getByRole('button', { name: '已' }));
        await waitFor(() => expect(within(toc).getAllByTestId('toc-item')[1].textContent).toContain('1'));
    });
});

describe('册号位数不同（用户 11-27）', () => {
    it('/1 换到总表的 /001 再载，不按 1 去取待审单', async () => {
        loadProofIndex.mockResolvedValue({ b9: { '001': { rev: '001-r1', n: 1 } } });
        render(<ProofingClient book="b9" vol="1" />);
        await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/discuss?book=b9&vol=001'));
        expect(loadProofing).not.toHaveBeenCalled();
    });
    it('总表里就是这个写法：不跳', async () => {
        loadProofIndex.mockResolvedValue({ b9: { '001': { rev: '001-r1', n: 1 } } });
        loadProofing.mockResolvedValue(ok([{ a: '1:1:1', c: '己' }]));
        render(<ProofingClient book="b9" vol="001" />);
        await waitFor(() => expect(loadProofing).toHaveBeenCalled());
        expect(routerReplace).not.toHaveBeenCalled();
    });
});

describe('框过期提示（12-23，条目带框与 cord 页切分指纹）', () => {
    const cordOf = (sha?: string) => ({
        boxes: new Map([['3:1:1', [100, 200, 50, 60]], ['3:1:2', [300, 400, 50, 60]]]) as Map<string, number[]>,
        pages: new Map([[3, { seq: '0003', width: 1000, height: 1500 }]]),
        iiifVol: null,
        ...(sha ? { pageSha: new Map([[3, sha]]) } : {}),
    });
    const load = (cells: unknown[], sha?: string) => loadProofing.mockResolvedValue({ status: 'ok', pending: { cells: withItems(cells) }, cord: cordOf(sha), versionKey: 'default', pendingFile: '001.pending.json' });
    beforeEach(() => { loadFacsimile.mockResolvedValue([{ seq: '0003', url: 'https://x/0003/1200.webp', hiresUrl: 'https://x/0003/1000.webp', width: 1000, height: 1500 }]); });
    const cb = (sha: string) => ({ space: 'raw_page_px@top-right', bbox: [700, 200, 750, 260], wh: [1000, 1500], cells_sha: sha });

    it('条目带框、切分指纹与 cord 页现行的不等：卡上提示；相等或 cord 不知道：不提示', async () => {
        load([{ a: '3:1:1', c: '己', cutbox: cb('OLD') }], 'NEW');
        const { unmount } = render(<ProofingClient book="b1" vol="vol01" />);
        expect((await screen.findByTestId('crop-stale')).textContent).toContain('框可能已过期');
        unmount();
        load([{ a: '3:1:1', c: '己', cutbox: cb('NEW') }], 'NEW');
        const r2 = render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByTestId('cell-card');
        expect(screen.queryByTestId('crop-stale')).toBeNull();
        r2.unmount();
        load([{ a: '3:1:1', c: '己', cutbox: cb('OLD') }]);                      // 旧 cord 没有 cells_sha：不知道，不提示
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findByTestId('cell-card');
        expect(screen.queryByTestId('crop-stale')).toBeNull();
    });

    it('条目没带框、该页有两套切分（cells_sha 带 @alt）：按格号取的框也提示', async () => {
        load([{ a: '3:1:2', c: '己' }], 'abc@alt6,12+def');
        render(<ProofingClient book="b1" vol="vol01" />);
        expect((await screen.findByTestId('crop-stale'))).toBeTruthy();
    });
});

describe('书影请求被取消后重取（12-23，带 ?u= 深链整页卡「没有页图」）', () => {
    afterEach(() => window.history.replaceState(null, '', '/'));
    it('?u= 深链跳到后面一页：第一个书影请求被取消后要重取，不能整页卡都没有图', async () => {
        const as = Array.from({ length: 60 }, (_, i) => `3:${Math.floor(i / 20) + 1}:${(i % 20) + 1}`);
        const cord = { boxes: new Map(as.map((a, i) => [a, [100, 100 + i * 10, 50, 60]])) as Map<string, number[]>, pages: new Map([[3, { seq: '0003', width: 1000, height: 1500 }]]), iiifVol: null };
        loadProofing.mockResolvedValue({ status: 'ok', pending: { cells: withItems(as.map((a, i) => ({ a, c: '己', u: i + 1 }))) }, cord, versionKey: 'default', pendingFile: '001.pending.json' });
        const facs = [{ seq: '0003', url: 'https://x/0003/1200.webp', hiresUrl: 'https://x/0003/1000.webp', width: 1000, height: 1500 }];
        let release: (v: unknown) => void = () => {};
        loadFacsimile.mockReset().mockReturnValueOnce(new Promise(r => { release = r; })).mockResolvedValue(facs);
        window.history.replaceState(null, '', '/?u=55');
        render(<ProofingClient book="b1" vol="vol01" />);
        await screen.findAllByTestId('cell-card');
        await waitFor(() => expect(document.getElementById('cell-3:3:15')).not.toBeNull());
        release(facs);
        await new Promise(r => setTimeout(r, 300));
        expect(screen.queryAllByText('这格没有页图')).toHaveLength(0);
    });
});

describe('简体界面下待审卡上的数据原样显示（12-24，蘇／蘓、從／从 被全页繁简转换并成一个字）', () => {
    beforeEach(() => { loadProofing.mockResolvedValue(ok([{ a: '3:1:1', c: '蘇', note: '刻「蘇」，书文现「蘓」；异体字刻什么录什么', ref: { c: '蘓' }, cands: { list: [{ c: '蘇' }, { c: '蘓' }] }, ai: { c: '從', s: '图上刻「从」不是「從」', st: 'pending' } }])); });
    it('备注、参校本字、AI 摘要里的字不被 applyUiLocale 转简；卡外的繁体固定文本照转', async () => {
        const { container } = render(<main id="m"><p data-testid="fixed">這個選擇請確認</p><ProofingClient book="b1" vol="vol01" /></main>);
        const note = await screen.findByTestId('recheck-note');
        const stop = applyUiLocale(container.querySelector('#m')!, 'zh-Hans');
        await waitFor(() => expect(screen.getByTestId('fixed').textContent).toBe('这个选择请确认'));
        expect(note.textContent).toContain('刻「蘇」，书文现「蘓」');
        const card = screen.getByTestId('cell-card');
        expect(card.textContent).toContain('参校本作「蘓」');
        expect(card.textContent).toContain('图上刻「从」不是「從」');
        expect(card.textContent).not.toContain('苏');
        stop();
    });
});
