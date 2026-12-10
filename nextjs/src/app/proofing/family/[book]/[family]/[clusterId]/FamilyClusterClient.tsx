'use client';
// 形近字簇批量判：一票定一簇（页上展示的格，≤48）。点图把「这一格不是这个字」剔出去（excluded，不写事件、留待审），
// 选一个 options，提交 → kind=cluster_vote，payload {choice, excluded:["册#u"…]}，cluster_id 原样带回。
// 单字图（用户 12-08 定）：一律取整页书影（Commons 或 COS 整页），按 cord 坐标截取；不读簇页旁预切的小图（img 字段不再用）。
import { classifyFail, logSubmitFailure, newReqId, withCode } from '@/lib/submit-log';
import { useEffect, useMemo, useState } from 'react';
import { createTextApi } from 'book-index-ui/core';
import { PROOF_BASE, getAid, CELLREVIEW_API, alignFacsToCord, loadCord, resolveCrop, type CordIndex, type PendingCell } from '@/lib/proofing';
import { loadFacsimile } from '@/lib/facsimile';
import { getTransport } from '@/lib/transport';
import { getJson } from '@/lib/text-file';
import { useSource } from '@/components/common/SourceContext';
import CellCrop from '@/features/proofing/components/proof/CellCrop';

export interface ClusterCell { book: string; key: string; u: number | string; img?: string }

/** 一册的 cord 与整页书影（cord 页序 → 原宽档／摆正地址） */
export interface VolPages { cord: CordIndex | null; hires: Map<string, string> }

/** 格 key「册:页:列:槽」→ 册与格号（页:列:槽） */
export function splitKey(key: string): { vol: string; a: string } {
    const [vol, ...rest] = String(key).split(':');
    return { vol, a: rest.join(':') };
}

/** 一格的截图来源：整页地址＋框；没坐标或没书影返回 null */
export function cellCropOf(c: ClusterCell, vols: Map<string, VolPages>) {
    const { vol, a } = splitKey(c.key);
    const vp = vols.get(vol);
    const crop = vp ? resolveCrop({ a } as PendingCell, vp.cord) : null;
    const src = crop ? vp!.hires.get(crop.seq) : undefined;
    return crop && src ? { src, crop } : null;
}
export interface ClusterRow { key: string; label?: string; options: string[]; n?: number; cells: ClusterCell[] }
export interface ClustersDoc { cluster_id: string; book: string; family: string; clusters: ClusterRow[] }

/** 「册#u」：key 是「册:页:列:槽」，册取第一段 */
export function cellRef(c: ClusterCell): string { return `${String(c.key).split(':')[0]}#${c.u}`; }

export function parseClusters(raw: unknown): ClustersDoc | null {
    const o = raw as ClustersDoc | null;
    if (!o || typeof o !== 'object' || typeof o.cluster_id !== 'string' || !Array.isArray(o.clusters)) return null;
    const clusters = o.clusters.filter((c) => c && typeof c.key === 'string' && Array.isArray(c.options) && Array.isArray(c.cells) && c.cells.length <= 48);
    return { ...o, clusters };
}

function Cluster({ doc, row, vols }: { doc: ClustersDoc; row: ClusterRow; vols: Map<string, VolPages> | null }) {
    const [choice, setChoice] = useState('');
    const [excl, setExcl] = useState<Set<string>>(new Set());
    const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
    const toggle = (r: string) => setExcl((s) => { const n = new Set(s); if (n.has(r)) n.delete(r); else n.add(r); return n; });
    const submit = async () => {
        if (!choice) return;
        setState('busy');
        const req = newReqId();
        const t0 = Date.now();
        try {
            const res = await fetch(CELLREVIEW_API, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Req-Id': req },
                body: JSON.stringify({ kind: 'cluster_vote', book: doc.book, family: doc.family, cluster_id: doc.cluster_id, cluster: row.key, choice, excluded: [...excl], aid: getAid() }),
            });
            const b = await res.json().catch(() => null) as { success?: boolean; error?: string } | null;
            if (res.ok && b?.success !== false) { setState('done'); return; }
            const code = logSubmitFailure({ action: 'cluster_vote', type: classifyFail({ status: res.status, badJson: res.ok && !b }), status: res.status, ms: Date.now() - t0, req });
            setState(withCode(b?.error || `提交失败（${res.status}）`, code));
        } catch {
            setState(withCode('网络出错，请稍后再试', logSubmitFailure({ action: 'cluster_vote', type: 'network', ms: Date.now() - t0, req })));
        }
    };
    const err = state !== 'idle' && state !== 'busy' && state !== 'done' ? state : '';
    const kept = row.cells.length - excl.size;
    return (
        <section data-testid="cluster" style={{ border: '1px solid #e7e5e4', borderRadius: 6, padding: 12, margin: '14px 0', opacity: state === 'done' ? 0.6 : 1 }}>
            <h2 style={{ fontSize: 16, fontWeight: 600 }}>{row.key}{row.label ? ` · ${row.label}` : ''}
                <span style={{ fontSize: 13, color: '#78716c', fontWeight: 400 }}>　共 {row.n ?? row.cells.length} 格，下面展示 {row.cells.length} 格</span></h2>
            <p style={{ fontSize: 13, color: '#57534e' }}>点图可把「不属于这一簇」的格剔出（变灰，不写入，留待审）。已选 {kept} 格归入所选字。</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {row.cells.map((c) => {
                    const r = cellRef(c);
                    const off = excl.has(r);
                    const cc = vols ? cellCropOf(c, vols) : null;
                    return (
                        <button key={r} type="button" data-testid="tile" aria-pressed={off} title={r} onClick={() => state !== 'done' && toggle(r)}
                            style={{ width: 72, height: 72, padding: 0, border: off ? '2px solid #dc2626' : '1px solid #d6d3d1', borderRadius: 4, background: '#fff', opacity: off ? 0.3 : 1, overflow: 'hidden' }}>
                            {cc ? <CellCrop src={cc.src} crop={cc.crop} estimated={cc.crop.estimated} size={70} />
                                : <span style={{ fontSize: 11, color: '#a8a29e' }}>{vols ? '无坐标' : '读取中'}</span>}
                        </button>
                    );
                })}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 10 }}>
                {row.options.map((o) => (
                    <label key={o} style={{ fontSize: 15 }}>
                        <input type="radio" name={`o-${row.key}`} checked={choice === o} disabled={state === 'done'} onChange={() => setChoice(o)} /> {o}
                    </label>
                ))}
            </div>
            <div style={{ marginTop: 10 }}>
                <button type="button" disabled={!choice || state === 'busy' || state === 'done'} onClick={submit}
                    style={{ padding: '6px 16px', borderRadius: 4, background: choice ? '#b45309' : '#d6d3d1', color: '#fff' }}>
                    {state === 'done' ? '已提交' : state === 'busy' ? '提交中…' : '提交这一簇'}
                </button>
                {err && <span role="alert" style={{ marginLeft: 10, color: '#b91c1c', fontSize: 13 }}>{err}</span>}
            </div>
        </section>
    );
}

export default function FamilyClusterClient({ book, family, clusterId }: { book: string; family: string; clusterId: string }) {
    const imgBase = `${PROOF_BASE}/${encodeURIComponent(book)}/family/${encodeURIComponent(family)}/${encodeURIComponent(clusterId)}`;
    const [doc, setDoc] = useState<ClustersDoc | null | 'loading'>('loading');
    const { source } = useSource();
    const transport = useMemo(() => getTransport(source), [source]);
    const [vols, setVols] = useState<Map<string, VolPages> | null>(null);
    // 各册 cord＋整页书影：簇里出现的册各取一次
    useEffect(() => {
        if (!doc || doc === 'loading') return;
        let dead = false;
        const api = createTextApi(transport);
        const deps = { getManifest: (id: string) => api.getManifest(id), getIndex: (id: string, key: string) => api.getIndex(id, key), getFile: (id: string, key: string, file: string) => getJson(transport, id, key, file) };
        const need = [...new Set(doc.clusters.flatMap(r => r.cells.map(c => splitKey(c.key).vol)))];
        Promise.all(need.map(async (v): Promise<[string, VolPages]> => {
            const cord = await loadCord(deps, book, v);
            const facs = await loadFacsimile(book, cord?.iiifVol ?? v).catch(() => null);
            const hires = new Map([...alignFacsToCord(facs ?? [], cord)].map(([seq, f]) => [seq, f.hiresUrl ?? f.url] as [string, string]));
            return [v, { cord, hires }];
        })).then(list => { if (!dead) setVols(new Map(list)); }).catch(() => { if (!dead) setVols(new Map()); });
        return () => { dead = true; };
    }, [doc, book, transport]);
    useEffect(() => {
        let dead = false;
        (async () => {
            try {
                const res = await fetch(`${imgBase}/clusters.json`);
                const d = res.ok ? parseClusters(await res.json()) : null;
                if (!dead) setDoc(d && d.cluster_id === clusterId ? d : null);
            } catch { if (!dead) setDoc(null); }
        })();
        return () => { dead = true; };
    }, [imgBase, clusterId]);
    return (
        <main style={{ maxWidth: 820, margin: '0 auto', padding: '16px 12px' }}>
            <h1 style={{ fontSize: 20, fontWeight: 600 }}>形近字批量判 · {family}</h1>
            {doc === 'loading' ? <p>读取中…</p> : doc === null ? <p role="alert">这一批簇页读不到，或已被新一轮取代，请向整理方要最新链接。</p> : (
                <>
                    <p style={{ fontSize: 14, color: '#57534e' }}>每簇一票：先点掉不属于这一簇的格，再选这一簇是哪个字。拿不准选「看不清」或跳过。</p>
                    {doc.clusters.map((r) => <Cluster key={r.key} doc={doc} row={r} vols={vols} />)}
                </>
            )}
        </main>
    );
}
