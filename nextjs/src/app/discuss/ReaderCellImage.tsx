'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createTextApi } from 'book-index-ui';
import CellCrop from '@/components/proof/CellCrop';
import type { FacsPage } from '@/components/proof/PagePanel';
import { useSource } from '@/components/common/SourceContext';
import { getTransport } from '@/lib/transport';
import { getJson } from '@/lib/text-file';
import { loadFacsimile } from '@/lib/facsimile';
import { alignFacsToCord, loadCord, type CordIndex } from '@/lib/proofing';
import { opinionCrop } from './readerCrop';

/** 一册的 cord 与书影页（seq → 图地址）：同一册的几十张卡共用一份，失败不缓存 */
export interface VolImages { cord: CordIndex; hires: Map<string, string>; /** 整页书影（seq → 阅读档／原图档地址与宽高），左边整页图用 */ pages: Map<string, FacsPage> }
const cache = new Map<string, Promise<VolImages | null>>();

export function loadVolImages(source: Parameters<typeof getTransport>[0], book: string, vol: string): Promise<VolImages | null> {
    const key = `${String(source)}|${book}|${vol}`;
    let p = cache.get(key);
    if (!p) {
        const transport = getTransport(source);
        const api = createTextApi(transport);
        const deps = { getManifest: (id: string) => api.getManifest(id), getIndex: (id: string, k: string) => api.getIndex(id, k), getFile: (id: string, k: string, file: string) => getJson(transport, id, k, file) };
        p = (async () => {
            const cord = await loadCord(deps, book, vol);
            if (!cord) return null;
            const facs = await loadFacsimile(book, cord.iiifVol ?? vol);
            if (!facs) return null;
            const hires = new Map<string, string>();
            const pages = new Map<string, FacsPage>();
            for (const [seq, f] of alignFacsToCord(facs, cord)) {
                hires.set(seq, f.hiresUrl ?? f.url);
                pages.set(seq, { url: f.url, hires: f.hiresUrl ?? f.url, width: f.width ?? 0, height: f.height ?? 0 });
            }
            return { cord, hires, pages };
        })().catch(() => null);
        cache.set(key, p);
        p.then((v) => { if (!v) cache.delete(key); });
    }
    return p;
}

/**
 * 读者意见卡左边的原页图：按意见的起止格位，在整页书影上裁出那一处，红框标出；
 * 进入视口才去取（一册意见多时不一下子拉几十张图）。取不到就不占位，卡片照常显示文字。
 */
export function ReaderCellImage({ book, vol, at, end }: { book: string; vol: string; at: string; end?: string }) {
    const { source } = useSource();
    const box = useRef<HTMLDivElement>(null);
    const [seen, setSeen] = useState(false);
    const [data, setData] = useState<VolImages | null>(null);
    useEffect(() => {
        const el = box.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: '300px' });
        io.observe(el);
        return () => io.disconnect();
    }, []);
    useEffect(() => {
        if (!seen) return;
        let live = true;
        loadVolImages(source, book, vol).then((v) => { if (live) setData(v); });
        return () => { live = false; };
    }, [seen, source, book, vol]);
    const crop = useMemo(() => (data ? opinionCrop(data.cord, at, end) : null), [data, at, end]);
    const src = crop && data ? data.hires.get(crop.seq) ?? null : null;
    return (
        <div ref={box} className="shrink-0" data-testid="reader-cell-image" style={{ width: src && crop ? 160 : 0, minHeight: 1, display: 'flex', justifyContent: 'center', marginRight: src && crop ? 12 : 0 }}>
            {src && crop && <CellCrop src={src} crop={crop} estimated={crop.estimated} size={160} />}
        </div>
    );
}
