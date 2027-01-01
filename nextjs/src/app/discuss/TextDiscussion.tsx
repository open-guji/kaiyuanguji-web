'use client';

// 文本討論：讀者在閱讀頁提出的意見。頁面骨架與判字（ProofingPanel）一樣——目錄｜整頁圖｜卡片列表，
// 只是卡片內容不同：判字卡是候選字，這裏的卡是一處意見加一塊自由討論的區域。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createTextApi } from 'book-index-ui';
import { PagePanel } from '@/components/proof/PagePanel';
import ProofToc from '@/components/proof/ProofToc';
import { ProofFrame, ProofSplit, usePagePanelOpen } from '@/components/proof/ProofLayout';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { loadBookFixes, parsePublicThreads, type FixGroup, type FixKind } from '@/lib/fixes';
import { ALL_VOL, chapterTitles, isAllVol, rawA, versionKeys, volTitle, type TocEntry } from '@/lib/proofing';
import { volKey } from '@/lib/discuss';
import { KindTabs, ReaderOpinions, StatusTabs, type StatusFilter } from './ReaderOpinions';
import { loadVolImages, type VolImages } from './ReaderCellImage';
import { opinionCrop } from './readerCrop';
import { splitByVol, type VolOpinions } from './volOpinions';

interface Sel { vol: string; key: string }
const muted = { color: 'var(--color-ink-3)' };

/** 左邊的整頁圖：選中那處意見所在的整頁書影，紅框框出它；同頁其他意見虛線框，點一下切過去 */
function OpinionPage({ book, vol, groups, sel, onSelect }: { book: string; vol: string; groups: FixGroup[]; sel: FixGroup | undefined; onSelect: (g: FixGroup) => void }) {
    const { source } = useSource();
    const [imgs, setImgs] = useState<VolImages | null | undefined>(undefined);
    useEffect(() => {
        let live = true;
        setImgs(undefined);
        loadVolImages(source, book, vol).then((v) => { if (live) setImgs(v); });
        return () => { live = false; };
    }, [source, book, vol]);
    const crop = useMemo(() => (imgs && sel ? opinionCrop(imgs.cord, sel.at, sel.end) : null), [imgs, sel]);
    const boxes = useMemo(() => {
        if (!imgs || !crop) return [];
        const seen = new Set<string>();
        return groups.flatMap((g) => {
            if (seen.has(g.at)) return [];
            const c = opinionCrop(imgs.cord, g.at, g.end);
            if (!c || c.seq !== crop.seq) return [];
            seen.add(g.at);
            return [{ a: g.at, box: c.box }];
        });
    }, [imgs, crop, groups]);
    if (!sel) return null;
    const pageNo = Number(rawA(sel.at).split(':')[0]);
    const page = crop && imgs ? imgs.pages.get(crop.seq) ?? null : null;
    return (
        <PagePanel page={page} pageNo={imgs === undefined || crop ? (Number.isFinite(pageNo) ? pageNo : null) : null} canvasW={crop?.canvasWidth ?? page?.width ?? 0} canvasH={crop?.canvasHeight ?? page?.height ?? 0}
            estimatedSel={!!crop?.estimated} boxes={boxes} selected={sel.at}
            onSelect={(at) => { const g = groups.find((x) => x.at === at); if (g) onSelect(g); }} fitHeight="var(--proof-page-h)" />
    );
}

export function TextDiscussion({ book, vol, hrefOf }: { book: string; vol: string; hrefOf: (vol: string) => string }) {
    const { source } = useSource();
    const [raw, setRaw] = useState<unknown | null | undefined>(undefined);
    const [titles, setTitles] = useState<Map<string, string> | undefined>(undefined);
    const [sel, setSel] = useState<Sel | null>(null);
    const [kind, setKind] = useState<FixKind | ''>('');
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
    const [panelOpen, setPanelOpen] = usePagePanelOpen();
    useEffect(() => {
        let live = true;
        setRaw(undefined); setSel(null);
        loadBookFixes(book).then((r) => { if (live) setRaw(r); });
        return () => { live = false; };
    }, [book]);
    // 目錄裏的冊名（章目錄）；讀不到就退回冊號
    useEffect(() => {
        let live = true;
        const api = createTextApi(getTransport(source));
        (async () => {
            const key = versionKeys(await api.getManifest(book))[0];
            if (key) { const t = chapterTitles(await api.getIndex(book, key)); if (live) setTitles(t); }
        })().catch(() => { /* 目錄退回冊號 */ });
        return () => { live = false; };
    }, [book, source]);
    const { vols, merged } = useMemo(() => (raw ? splitByVol(raw) : { vols: [] as VolOpinions[], merged: null }), [raw]);
    const all = isAllVol(vol) || !vol;
    const shown = useMemo(() => (all ? vols : vols.filter((x) => volKey(x.vol) === volKey(vol))), [all, vols, vol]);
    const isDone = useCallback((v: string, g: FixGroup) => {
        if (!merged) return false;
        const st = parsePublicThreads(merged, v).get(g.target)?.status?.state;
        return st === 'confirmed' || st === 'rejected';
    }, [merged]);
    const byKind = useMemo(() => shown.map((x) => ({ ...x, groups: kind ? x.groups.filter((g) => g.kind === kind) : x.groups })), [shown, kind]);
    const statusCounts = useMemo(() => {
        let pending = 0, done = 0;
        for (const x of byKind) {
            for (const g of x.groups) {
                if (isDone(x.vol, g)) done++; else pending++;
            }
        }
        return { pending, done, total: pending + done };
    }, [byKind, isDone]);
    // 按类别和状态筛过之后还有意见的册
    const visible = useMemo(() => byKind.map((x) => ({
        ...x,
        groups: statusFilter === 'all' ? x.groups : x.groups.filter((g) => (statusFilter === 'done' ? isDone(x.vol, g) : !isDone(x.vol, g))),
    })).filter((x) => x.groups.length > 0), [byKind, statusFilter, isDone]);
    const tocVols = useMemo(() => vols.map((x) => ({
        ...x,
        n: (statusFilter === 'all' ? x.groups : x.groups.filter((g) => (statusFilter === 'done' ? isDone(x.vol, g) : !isDone(x.vol, g)))).length,
    })).filter((x) => x.n > 0), [vols, statusFilter, isDone]);
    const toc: TocEntry[] = useMemo(() => tocVols.map((x) => ({ vol: x.vol, title: volTitle(x.vol, titles?.get(x.vol) ?? titles?.get(x.vol.padStart(3, '0'))), n: x.n })), [tocVols, titles]);
    const live = useMemo(() => Object.fromEntries(tocVols.map((x) => [x.vol, x.n])), [tocVols]);
    const tocVol = all ? ALL_VOL : shown[0]?.vol ?? vol;
    // 當前選中的意見：沒點過就是第一處
    const cur = useMemo(() => {
        const v = visible.find((x) => x.vol === sel?.vol) ?? visible[0];
        if (!v) return null;
        return { vol: v.vol, groups: v.groups, g: v.groups.find((g) => g.key === sel?.key) ?? v.groups[0] };
    }, [visible, sel]);
    const select = useCallback((v: string, g: FixGroup, scroll = false) => {
        setSel({ vol: v, key: g.key });
        if (scroll) requestAnimationFrame(() => document.getElementById(`op-${v}-${g.key}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }, []);

    if (raw === undefined) return <div className="mx-auto max-w-[1400px] px-4 py-8" style={muted}>讀取中…</div>;
    if (raw === null) return <div className="mx-auto max-w-[1400px] px-4 py-8" role="alert" style={muted}>暫時讀不到。</div>;
    if (vols.length === 0) return <div className="mx-auto max-w-[1400px] px-4 py-8" data-testid="discuss-spans-all" style={muted}>這部書還沒有讀者在閱讀頁提出的意見。</div>;
    return (
        <ProofFrame toc={<ProofToc book={book} vol={tocVol} toc={toc} live={live} hrefOf={hrefOf} variant="opinions" />}>
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                <KindTabs kind={kind} onChange={setKind} />
                <StatusTabs value={statusFilter} onChange={setStatusFilter} pending={statusCounts.pending} done={statusCounts.done} total={statusCounts.total} />
            </div>
            {shown.length > 0 && !cur && <p className="text-[14px]" style={muted}>{statusFilter === 'pending' ? '沒有待處理的意見。' : statusFilter === 'done' ? '沒有已處理的意見。' : '沒有這一類的意見。'}</p>}
            {shown.length === 0 && <p className="text-[14px]" style={muted}>這一冊還沒有讀者在閱讀頁提出的意見。</p>}
            {cur && (
                <ProofSplit open={panelOpen} setOpen={setPanelOpen} page={<OpinionPage book={book} vol={cur.vol} groups={cur.groups} sel={cur.g} onSelect={(g) => select(cur.vol, g, true)} />}>
                    <div data-testid="discuss-spans-all">
                        {visible.map(({ vol: v, groups }) => (
                            <div key={v} data-testid="discuss-spans-vol">
                                {all && (
                                    <div data-testid="vol-head" className="sticky top-[var(--nav-h)] z-10 -mx-1 mb-2 mt-3 flex items-baseline justify-between border-b px-1 py-1.5 text-[15px]"
                                        style={{ backgroundColor: 'var(--color-paper)', borderColor: 'var(--color-tint-2)', color: 'var(--color-ink)' }}>
                                        <b>{toc.find((e) => e.vol === v)?.title ?? volTitle(v)}</b>
                                        <span className="text-[13px]" style={muted}>{groups.length} 處</span>
                                    </div>
                                )}
                                <ReaderOpinions book={book} vol={v} preloaded={merged} bare kindFilter={kind} statusFilter={statusFilter} selected={cur?.vol === v ? cur.g?.key : undefined} onSelect={(g) => select(v, g)} />
                            </div>
                        ))}
                    </div>
                </ProofSplit>
            )}
        </ProofFrame>
    );
}
