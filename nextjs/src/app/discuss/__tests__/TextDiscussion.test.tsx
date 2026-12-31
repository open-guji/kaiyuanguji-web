/**
 * 文本討論（讀者意見）：骨架與判字一樣——目錄｜整頁圖｜卡片。
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { TextDiscussion } from '../TextDiscussion';

jest.mock('@/components/common/SourceContext', () => ({ useSource: () => ({ source: 'cos' }) }));
jest.mock('@/lib/transport', () => ({
    getTransport: () => ({
        getTextManifest: async () => ({ versions: [{ key: 'original' }] }),
        getTextIndex: async () => ({ chapters: [{ file: '002.json', title: '易類' }] }),
    }),
}));
jest.mock('@/lib/use-member', () => ({ useMember: () => ({ state: { status: 'anon' } }) }));
jest.mock('@/lib/discussReply', () => ({ ...jest.requireActual('@/lib/discussReply'), listReplies: jest.fn().mockResolvedValue([]) }));
jest.mock('../ReaderCellImage', () => ({
    ReaderCellImage: ({ at }: { at: string }) => <i data-testid="cell-img" data-at={at} />,
    loadVolImages: jest.fn(async () => null),
}));
// 整頁圖本身有自己的測試；這裏只看選中哪一處
jest.mock('@/components/proof/PagePanel', () => ({
    PagePanel: (p: { pageNo: number | null; selected: string | null }) => <div data-testid="page-panel" data-page={p.pageNo ?? ''} data-selected={p.selected ?? ''} />,
}));

const many = Array.from({ length: 3 }, (_, i) => ({ kind: 'char', at: `1:1:${i + 1}`, old: '日', new: '曰', who: `w${i}aaaa` }));
const LIST = {
    success: true, book: '96mid1ogzk',
    volumes: {
        '002': [{ kind: 'char', at: '3:1:9', old: '卷', new: '卷一', who: 'aaaaaa', by: 'KPMPK8HK', ts: 1 }, { kind: 'char', at: '22:3:21', old: '刺', new: '刺', who: 'bbbbbb' }],
        '010': many, '011': [],
        '2': [{ kind: 'char', at: '5:1:1', old: '甲', new: '乙', who: 'zzzzzz' }],
    },
    threads: {},
};
const realFetch = global.fetch;
beforeEach(() => {
    global.fetch = jest.fn(async (url: string) => {
        if (String(url).startsWith('/api/span-vote')) return { ok: true, status: 200, json: async () => ({ success: true, spans: {} }) };
        if (String(url).startsWith('/api/fixes')) return { ok: true, status: 200, json: async () => LIST };
        return { ok: false, status: 404, json: async () => null };
    }) as unknown as typeof fetch;
});
afterEach(() => { global.fetch = realFetch; localStorage.clear(); });

const hrefOf = (v: string) => `/discuss?book=96mid1ogzk&vol=${v}&tab=text`;
const mount = async (vol: string) => { await act(async () => { render(<TextDiscussion book="96mid1ogzk" vol={vol} hrefOf={hrefOf} />); }); };

describe('TextDiscussion', () => {
    it('骨架同判字：目錄（只列有意見的冊，'+'002 與 2 並成一冊）＋整頁圖＋卡片', async () => {
        await mount('_all');
        const toc = screen.getByTestId('proof-toc');
        const items = within(toc).getAllByTestId('toc-item').map((a) => a.textContent);
        expect(items.join('|')).toContain('全部');
        expect(items.join('|')).toContain('易類');
        expect(items.join('|')).not.toContain('011');
        expect(within(toc).getAllByTestId('toc-item')).toHaveLength(3);   // 全部＋002（與 2 並成一冊）＋010；011 沒有意見不列
        expect(screen.getByTestId('page-panel')).toBeInTheDocument();
        expect(screen.getAllByTestId('discuss-span-card')).toHaveLength(3 + 3);   // 002：3:1:9、5:1:1、22:3:21；010：3 處
    });
    it('點卡片，左邊整頁圖換到那一處所在的頁', async () => {
        await mount('_all');
        expect(screen.getByTestId('page-panel')).toHaveAttribute('data-selected', '3:1:9');
        const cards = screen.getAllByTestId('discuss-span-card');
        await act(async () => { fireEvent.click(cards[2]); });
        expect(screen.getByTestId('page-panel')).toHaveAttribute('data-selected', '22:3:21');
        expect(cards[2]).toHaveAttribute('data-selected', '1');
    });
    it('選了冊只列那一冊的卡片，各冊標題只在合審式整書頁出現', async () => {
        await mount('010');
        expect(screen.getAllByTestId('discuss-span-card')).toHaveLength(3);
        expect(screen.queryByTestId('vol-head')).toBeNull();
    });
    it('沒有意見：顯示空狀態', async () => {
        (global.fetch as jest.Mock).mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ success: true, volumes: {} }) }));
        await mount('_all');
        expect(screen.getByText('這部書還沒有讀者在閱讀頁提出的意見。')).toBeInTheDocument();
    });
});
