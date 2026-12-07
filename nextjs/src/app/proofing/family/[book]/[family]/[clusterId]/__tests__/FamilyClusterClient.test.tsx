/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import FamilyClusterClient, { parseClusters, cellRef } from '../FamilyClusterClient';

// 测试数据（非真实簇页）
const DOC = { cluster_id: 'a1b2c3d4e5f6', book: '995ejelvk0', family: 'kou', clusters: [
    { key: '类01', label: '寇', options: ['寇', '𡨥', '看不清'], n: 131, cells: [
        { book: '995ejelvk0', key: '3:1:2:5', u: 11, img: 'a.png' }, { book: '995ejelvk0', key: '3:1:2:6', u: 12, img: 'b.png' }] },
] };

describe('形近字簇批量判', () => {
    beforeEach(() => {
        global.fetch = jest.fn(async (url: string, init?: { method?: string }) => init?.method === 'POST'
            ? ({ ok: true, status: 200, json: async () => ({ success: true }) })
            : ({ ok: true, status: 200, json: async () => DOC })) as unknown as typeof fetch;
    });
    it('册#u 取 key 第一段', () => { expect(cellRef({ book: 'b', key: '3:1:2:5', u: 11, img: '' })).toBe('3#11'); });
    it('展示格超过 48 的簇丢弃', () => { expect(parseClusters({ cluster_id: 'x', clusters: [{ key: 'k', options: [], cells: new Array(49).fill({}) }] })?.clusters).toHaveLength(0); });
    it('剔除一格、选字、提交：kind=cluster_vote，带 cluster_id、excluded 册#u', async () => {
        render(<FamilyClusterClient book="995ejelvk0" family="kou" clusterId="a1b2c3d4e5f6" />);
        const tiles = await screen.findAllByTestId('tile');
        fireEvent.click(tiles[1]);
        fireEvent.click(screen.getByLabelText('𡨥'));
        fireEvent.click(screen.getByRole('button', { name: '提交这一簇' }));
        await waitFor(() => expect(screen.getByRole('button', { name: '已提交' })).toBeTruthy());
        const post = (global.fetch as jest.Mock).mock.calls.find((c) => c[1]?.method === 'POST')!;
        expect(JSON.parse(post[1].body)).toMatchObject({ kind: 'cluster_vote', book: '995ejelvk0', family: 'kou', cluster_id: 'a1b2c3d4e5f6', cluster: '类01', choice: '𡨥', excluded: ['3#12'] });
    });
    it('cluster_id 对不上（旧链接）显示读不到', async () => {
        render(<FamilyClusterClient book="995ejelvk0" family="kou" clusterId="ffffffffffff" />);
        expect((await screen.findByRole('alert')).textContent).toContain('读不到');
    });
});
