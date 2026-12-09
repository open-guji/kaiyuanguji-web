import { useSyncExternalStore } from 'react';
import { useConvert } from 'book-index-ui/common';
import { type ReaderApi, type ReaderPlugin } from 'book-index-ui/reader';
import ToolMenu, { type ToolMenuItem } from '../ToolMenu';
import { readerPath } from '@/lib/reader-route';
import { readTextLabel, readTextTitle, type ReadTextRow } from '@/lib/read-texts';

/**
 * 工具条中段「文本 ▾ ｜ 對校 ▾」（2026-12 阅读页改版，取代书名栏上方单独一行的 TextSourceMenu 与阅读器自带的「來源」下拉）。
 * - 文本：本条目的各版本（换版本留在对应章）＋同一部作品下别的条目的文本（链接，换到那一份的阅读页）。
 * - 對校：以正在读的这一份为底本，选一个对照本逐字比对；选「關」结束。只在本站自己整理的那份上能开，
 *   读别家来源时给一项跳回自校本。
 * 外层（ReaderClient）每次渲染把最新的来源与对校状态写进 store，插件对象本身保持不变。
 */
export interface SourceState {
    currentId: string;
    /** 作品下各条目的文本（entry.read_texts，自建本在前） */
    rows: ReadTextRow[];
    /** 正在对校的对照本条目 id（对照本是本书另一版本时＝本条目 id）；没开为 null */
    compareId: string | null;
    compareKey: string | null;
    /** 本书其他可对校的版本（如光盘本） */
    siblings: { key: string; label: string }[];
    onCompare: (t: { id: string; key?: string } | null) => void;
}

export function createSourceStore(init: SourceState) {
    let snap = init;
    const subs = new Set<() => void>();
    return {
        get: () => snap,
        subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
        set(next: SourceState) {
            if (next.currentId === snap.currentId && next.rows === snap.rows && next.compareId === snap.compareId
                && next.compareKey === snap.compareKey && next.siblings === snap.siblings && next.onCompare === snap.onCompare) return;
            snap = next;
            subs.forEach((f) => f());
        },
    };
}
export type SourceStore = ReturnType<typeof createSourceStore>;

export function sourcePlugin(store: SourceStore): ReaderPlugin {
    return {
        id: 'kyg:source',
        toolbar: { slot: 'source', order: 10, render: (api) => <SourcePicker api={api} store={store} /> },
    };
}

function SourcePicker({ api, store }: { api: ReaderApi; store: SourceStore }) {
    const s = useSyncExternalStore(store.subscribe, store.get, store.get);
    const { convert } = useConvert();
    const { currentId, rows, compareId, compareKey, siblings, onCompare } = s;

    // ── 文本 ──
    const versions = api.versions;
    const textItems: ToolMenuItem[] = [];
    const curVersionLabel = versions.find((v) => v.key === api.ctx.versionKey)?.label;
    const curRow = rows.find((r) => r.id === currentId);
    for (const r of rows.length ? rows : [{ id: currentId } as ReadTextRow]) {
        if (r.id === currentId && versions.length > 1) {
            for (const v of versions) {
                textItems.push({
                    key: `v:${v.key}`, label: v.label, on: v.key === api.ctx.versionKey,
                    section: convert('本書'), testid: 'source-version', value: v.key, onSelect: () => api.setVersion(v.key),
                });
            }
            continue;
        }
        if (!rows.length) continue;
        const title = readTextTitle(r);
        textItems.push({
            key: `r:${r.id}`, label: convert(readTextLabel(r)), on: r.id === currentId, href: readerPath(r.id),
            title: title ? convert(title) : undefined,
            section: versions.length > 1 ? convert('同一作品的其他文本') : undefined, testid: 'source-row', value: r.id,
        });
    }
    // 本条目的版本排在前面，别的条目在后
    textItems.sort((a, b) => Number(b.key.startsWith('v:')) - Number(a.key.startsWith('v:')));
    const textValue = (versions.length > 1 ? curVersionLabel : undefined) ?? (curRow ? convert(readTextLabel(curRow)) : curVersionLabel) ?? '';

    // ── 對校 ──
    const own = curRow?.own === true || (rows.length === 0 && siblings.length > 0);
    const options = [
        ...rows.filter((r) => r.id !== currentId).map((r) => ({ key: r.id, label: readTextLabel(r), t: { id: r.id }, on: compareId === r.id, sibling: false })),
        ...siblings.map((v) => ({ key: `${currentId}-${v.key}`, label: v.label, t: { id: currentId, key: v.key }, on: compareId === currentId && compareKey === v.key, sibling: true })),
    ];
    const on = options.find((o) => o.on);
    const ownRow = rows.find((x) => x.own);
    let cmpItems: ToolMenuItem[] = [];
    if (options.length > 0 && own) {
        cmpItems = [
            { key: 'off', label: convert('關'), on: !on, testid: 'compare-off', onSelect: () => onCompare(null) },
            ...options.map((o) => ({
                key: o.key, label: convert(o.label), on: o.on, testid: o.sibling ? 'compare-sibling-button' : 'compare-button',
                note: convert(`以本頁為底本逐字對校`), onSelect: () => onCompare(o.on ? null : o.t),
            })),
        ];
    } else if (options.length > 0 && ownRow) {
        cmpItems = [{ key: 'go', label: convert(`到「${readTextLabel(ownRow)}」上對校`), note: convert('對校以本站自校本為底本'), href: readerPath(ownRow.id) }];
    }

    if (textItems.length < 2 && cmpItems.length === 0) return null;
    return (
        <>
            {textItems.length > 1 && (
                <ToolMenu caption={convert('文本')} value={textValue} items={textItems} testid="text-source" ariaLabel={convert('閱讀哪一份文本')} width={280} />
            )}
            {cmpItems.length > 0 && (
                <ToolMenu caption={convert('對校')} value={on ? convert(on.label) : convert('關')} active={!!on} items={cmpItems} testid="compare-menu" ariaLabel={convert('與哪一份對校')} />
            )}
        </>
    );
}
