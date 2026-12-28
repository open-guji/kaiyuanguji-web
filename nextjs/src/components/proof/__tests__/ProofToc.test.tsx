/** @jest-environment jsdom */
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import ProofToc, { tocRows, tocTotals } from '../ProofToc';

jest.mock('@/components/common/SiteLink', () => ({ __esModule: true, default: (p: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a {...p} /> }));

const toc = [
    { vol: '01', title: '01 甲', n: 3 },
    { vol: '02', title: '02 乙', n: 2, released: false },
    { vol: '03', title: '03 丙', n: 4, released: false },
    { vol: '04', title: '04 丁', n: 5 },
];

describe('ProofToc 未上站册', () => {
    it('tocTotals：主数只算已上站，未上站另计', () => {
        expect(tocTotals(tocRows(toc, () => 0))).toEqual({ total: 8, vols: 2, unTotal: 6, unVols: 2 });
    });
    it('目录给未上站册标「未上站」、合审数不含它们，另一行写明未上站格数', () => {
        render(<ProofToc book="b" vol="01" toc={toc} hrefOf={v => `/p/${v}`} />);
        const nav = screen.getByTestId('proof-toc');
        expect(nav.textContent).toContain('待审约 8 格 / 2 册');
        expect(screen.getByTestId('toc-unreleased-total').textContent).toContain('未上站 6 格 / 2 册');
        const items = within(nav).getAllByTestId('toc-item');
        expect(items[0].textContent).toContain('全部（合审）');
        expect(items[0].textContent).toContain('8');
        expect(within(nav).getAllByTestId('toc-unreleased')).toHaveLength(2);
        const two = items.find(i => (i.textContent ?? '').includes('02 乙'))!;
        expect(two.textContent).toContain('未上站');
        expect(two).toHaveAttribute('href', '/p/02');   // 单册照常能点
    });
    it('标记不放在会被省略号截掉的标题里（长标题的册也看得到标记）', () => {
        render(<ProofToc book="b" vol="01" toc={[{ vol: '13', title: '13 礼类七至九（卷二十五至二十九）很长很长的册名', n: 1, released: false }]} hrefOf={v => `/p/${v}`} />);
        const tag = screen.getByTestId('toc-unreleased');
        expect(tag.closest('.truncate')).toBeNull();
    });
    it('没有未上站册时不出现标记和第二行', () => {
        render(<ProofToc book="b" vol="01" toc={toc.filter(e => e.released !== false)} hrefOf={v => `/p/${v}`} />);
        expect(screen.queryByTestId('toc-unreleased')).toBeNull();
        expect(screen.queryByTestId('toc-unreleased-total')).toBeNull();
    });
});
