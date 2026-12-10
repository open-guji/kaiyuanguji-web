'use client';
// 讨论区卡片上的原图与机器读字：按册懒取（待审单现拼＋cord＋书影），和精校页同一条路，取不到就只看字。
import { useCallback, useEffect, useRef, useState } from 'react';
import { createTextApi } from 'book-index-ui';
import { getTransport } from '@/lib/transport';
import { getJson } from '@/lib/text-file';
import { loadFacsimile } from '@/lib/facsimile';
import { alignFacsToCord, loadPendingDoc, loadProofing, resolveCrop, type PendingCell } from '@/lib/proofing';
import type { CordIndex } from '@/lib/proofing';

export interface CellView { c?: string; src?: string; crop?: { box: [number, number, number, number]; canvasWidth: number; estimated?: boolean } }
interface VolData { cells: Map<string, PendingCell>; cord: CordIndex | null; hires: Map<string, string> }

export function useDiscussImages(book: string, vols: string[], source: Parameters<typeof getTransport>[0]) {
    const [data, setData] = useState<Record<string, VolData>>({});
    const asked = useRef<Set<string>>(new Set());
    useEffect(() => { asked.current = new Set(); setData({}); }, [book]);
    const key = [...new Set(vols)].sort().join(',');
    useEffect(() => {
        const transport = getTransport(source);
        const api = createTextApi(transport);
        const deps = { getManifest: (id: string) => api.getManifest(id), getIndex: (id: string, k: string) => api.getIndex(id, k), getFile: (id: string, k: string, file: string) => getJson(transport, id, k, file), getCosPending: (b: string, v: string) => loadPendingDoc(b, v) };
        for (const v of key ? key.split(',') : []) {
            if (asked.current.has(v)) continue;
            asked.current.add(v);
            (async () => {
                const res = await loadProofing(deps, book, v);
                if (res.status !== 'ok') return;
                const cells = new Map(res.pending.cells.map((c) => [c.a, c] as [string, PendingCell]));
                setData((p) => ({ ...p, [v]: { cells, cord: res.cord, hires: new Map() } }));
                const facs = await loadFacsimile(book, res.cord?.iiifVol ?? v).catch(() => null);
                if (!facs) return;
                const hires = new Map([...alignFacsToCord(facs, res.cord)].map(([seq, f]) => [seq, (f as { hiresUrl?: string; url: string }).hiresUrl ?? f.url] as [string, string]));
                setData((p) => (p[v] ? { ...p, [v]: { ...p[v], hires } } : p));
            })().catch(() => { asked.current.delete(v); });
        }
    }, [book, key, source]);
    return useCallback((vol: string, cell: string): CellView | null => {
        const d = data[vol];
        const pc = d?.cells.get(cell);
        if (!d || !pc) return null;
        const crop = resolveCrop(pc, d.cord);
        const src = crop ? d.hires.get(crop.seq) : undefined;
        return { ...(pc.c ? { c: pc.c } : {}), ...(crop && src ? { src, crop: { box: crop.box, canvasWidth: crop.canvasWidth, ...(crop.estimated ? { estimated: true } : {}) } } : {}) };
    }, [data]);
}
