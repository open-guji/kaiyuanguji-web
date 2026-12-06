/**
 * @jest-environment jsdom
 *
 * 工具条「文本 ▾ ｜ 對校 ▾」：本条目各版本＋同作品别的文本合成一个选单；对校选单开关对照本。
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { fakeApi } from '@/test-utils/reader-fake-api';

jest.mock('book-index-ui', () => ({ useConvert: () => ({ convert: (s: string) => s }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { createSourceStore, sourcePlugin, type SourceState } from '../source-plugin';

const ROWS = [
    { id: 'own1', label: '開源古籍自校本', own: true as const },
    { id: 'wiki1', label: '維基文庫' },
];
const base = (o: Partial<SourceState> = {}): SourceState => ({
    currentId: 'own1', rows: ROWS, compareId: null, compareKey: null, siblings: [], onCompare: () => {}, ...o,
});

describe('文本／對校选单插件', () => {
    it('文本：本条目的版本在前（点了换版本），同作品别的条目在后（链接）', () => {
        const setVersion = jest.fn();
        const { api } = fakeApi({
            ctx: { versionKey: 'v1' },
            versions: [{ key: 'v1', label: '開源古籍自校本', primary: true }, { key: 'gp', label: '文淵閣光盤本', primary: false }],
            setVersion,
        });
        const store = createSourceStore(base());
        render(<>{sourcePlugin(store).toolbar!.render(api)}</>);
        const btn = screen.getByTestId('text-source');
        expect(btn.textContent).toContain('開源古籍自校本');
        fireEvent.click(btn);
        const menu = screen.getByTestId('text-source-menu');
        const items = within(menu).getAllByRole('menuitemradio');
        expect(items.map((i) => i.textContent?.replace(/✓/, ''))).toEqual(['開源古籍自校本', '文淵閣光盤本', '維基文庫']);
        expect(items[0].getAttribute('aria-checked')).toBe('true');
        expect(items[2].getAttribute('href')).toBe('/read/wiki1');
        fireEvent.click(items[1]);
        expect(setVersion).toHaveBeenCalledWith('gp');
    });

    it('對校：选对照本、再选「關」结束；开着时按钮上显示对照本名', () => {
        const onCompare = jest.fn();
        const { api } = fakeApi({});
        const store = createSourceStore(base({ onCompare, siblings: [{ key: 'gp', label: '光盤本' }] }));
        render(<>{sourcePlugin(store).toolbar!.render(api)}</>);
        fireEvent.click(screen.getByTestId('compare-menu'));
        fireEvent.click(screen.getByTestId('compare-button'));
        expect(onCompare).toHaveBeenLastCalledWith({ id: 'wiki1' });
        act(() => { store.set(base({ onCompare, siblings: [{ key: 'gp', label: '光盤本' }], compareId: 'own1', compareKey: 'gp' })); });
        expect(screen.getByTestId('compare-menu').textContent).toContain('光盤本');
        fireEvent.click(screen.getByTestId('compare-menu'));
        fireEvent.click(screen.getByTestId('compare-off'));
        expect(onCompare).toHaveBeenLastCalledWith(null);
    });

    it('读的是别家来源：對校选单只给一项，跳回自校本', () => {
        const { api } = fakeApi({});
        const store = createSourceStore(base({ currentId: 'wiki1' }));
        render(<>{sourcePlugin(store).toolbar!.render(api)}</>);
        fireEvent.click(screen.getByTestId('compare-menu'));
        const items = within(screen.getByTestId('compare-menu-menu')).getAllByRole('menuitemradio');
        expect(items).toHaveLength(1);
        expect(items[0].getAttribute('href')).toBe('/read/own1');
    });

    it('只有一份文本、没有可对校的：什么都不出', () => {
        const { api } = fakeApi({});
        const store = createSourceStore(base({ rows: [ROWS[0]] }));
        const { container } = render(<>{sourcePlugin(store).toolbar!.render(api)}</>);
        expect(container.textContent).toBe('');
    });
});
