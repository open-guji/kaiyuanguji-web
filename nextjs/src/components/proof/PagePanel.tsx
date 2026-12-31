'use client';

import React, { useEffect, useRef, useState } from 'react';
import { displayImageUrl } from '@/lib/commons-warp';
import { readingTierOf } from '@/components/proof/CellCrop';
import { rawA, type Box } from '@/lib/proofing';
import { BTN_CLASS, btnStyle } from '@/components/proof/proofStyle';

/** 书影一页：阅读档、原图档地址与像素宽高 */
export interface FacsPage { url: string; hires: string; width: number; height: number }

/** 「第 9 页 第 7 列第 17 字」；夹注半格带「（夹注右/左）」 */
export function cellPlace(key: string): string {
    const a = rawA(key);
    const m = /^(\d+):(\d+):(-?\d+)([a-z]?)(?:\.([1-9]))?$/.exec(a);
    if (!m) return `格 ${a}`;
    const half = (m[4] === 'a' ? '（夹注右行）' : m[4] === 'b' ? '（夹注左行）' : '') + (m[5] ? `（叠格第 ${m[5]} 字，自上而下）` : '');
    if (Number(m[3]) < 0) return `第 ${Number(m[1])} 页 第 ${Number(m[2])} 列抬头${half}`;
    return `第 ${Number(m[1])} 页 第 ${Number(m[2])} 列第 ${Number(m[3])} 字${half}`;
}

const ZOOMS = [1, 2, 4] as const;

/** 左栏：选中格所在的整页影印，红框框出正在审的字；同页其他待审格虚线框，点一下切过去 */
export function PagePanel({ page, pageNo, canvasW, canvasH, boxes, selected, onSelect, fitHeight, estimatedSel, selPlace }: {
    page: FacsPage | null;
    pageNo: number | null;
    canvasW: number;
    canvasH: number;
    boxes: { a: string; box: Box }[];
    selected: string | null;
    onSelect: (a: string) => void;
    fitHeight: string;
    /** 选中格的框是推算的，画虚线并注明 */
    estimatedSel?: boolean;
    /** 选中格没有框时，提示它在第几列 */
    selPlace?: string;
}) {
    const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1);
    const [loaded, setLoaded] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const W = canvasW || page?.width || 0;
    const H = canvasH || page?.height || 0;
    const rawSrc = page ? (zoom === 1 ? page.url : page.hires) : null;
    // Commons 书影要先摆正（displayImageUrl）；本站图原样。摆正完成前显示「书影加载中」，不画未摆正的大页
    const [resolved, setResolved] = useState<{ raw: string; url: string } | null>(null);
    useEffect(() => {
        if (!rawSrc) return;
        let cancelled = false;
        displayImageUrl(rawSrc).then(url => { if (!cancelled) setResolved({ raw: rawSrc, url }); });
        return () => { cancelled = true; };
    }, [rawSrc]);
    const src = rawSrc && resolved?.raw === rawSrc ? resolved.url : null;
    const sel = boxes.find(b => b.a === selected) ?? null;
    // 放大时把选中的字滚到视口中间
    useEffect(() => {
        const el = scroller.current;
        if (!el || !sel || !W || !H) return;
        const [x, y, w, h] = sel.box;
        const cw = el.scrollWidth;
        const ch = el.scrollHeight;
        el.scrollLeft = Math.max(0, ((x + w / 2) / W) * cw - el.clientWidth / 2);
        el.scrollTop = Math.max(0, ((y + h / 2) / H) * ch - el.clientHeight / 2);
    }, [sel, zoom, W, H, loaded]);
    if (pageNo === null) return <div style={{ color: '#999', fontSize: 13, padding: 12 }}>这一格没有整页坐标，只能看卡片上的裁图。</div>;
    const pad = 0.12;
    const pct = (b: Box) => {
        const [x, y, w, h] = b;
        return { left: `${((x - w * pad) / W) * 100}%`, top: `${((y - h * pad) / H) * 100}%`, width: `${((w * (1 + 2 * pad)) / W) * 100}%`, height: `${((h * (1 + 2 * pad)) / H) * 100}%` };
    };
    return (
        <div data-testid="page-panel">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#555', marginBottom: 6, flexWrap: 'wrap' }}>
                <b>第 {pageNo} 页</b>
                {sel && <span>{estimatedSel ? '橙色虚线（推算位置）：' : '红框：'}{cellPlace(sel.a)}</span>}
                {!sel && selPlace && <span data-testid="page-no-box" style={{ color: '#a60' }}>这一格没有坐标：{selPlace}</span>}
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                    {ZOOMS.map(z => (
                        <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)} className={BTN_CLASS} style={btnStyle('small', zoom === z)}>
                            {z === 1 ? '整页' : `放大 ${z} 倍`}
                        </button>
                    ))}
                </span>
            </div>
            <div ref={scroller} style={{ overflow: 'auto', height: fitHeight, background: '#f4f1ea', border: '1px solid #ddd', borderRadius: 4 }}>
                {!page || !W || !H || (rawSrc && !src) ? (
                    <div style={{ color: '#999', fontSize: 13, padding: 12 }}>{page && (!W || !H) ? '这一页缺尺寸，画不了框。' : '书影加载中…'}</div>
                ) : (
                    <div style={{ position: 'relative', margin: '0 auto', width: zoom === 1 ? `min(100%, calc(${fitHeight} * ${W / H}))` : `${zoom * 100}%` }}>
                        {src && failed !== src
                            ? <img src={src} alt={`第 ${pageNo} 页书影`} onLoad={() => setLoaded(src)} onError={() => { const r = readingTierOf(src); if (r && rawSrc) setResolved({ raw: rawSrc, url: r }); else setFailed(src); }} style={{ display: 'block', width: '100%', height: 'auto' }} />
                            : <div style={{ paddingTop: `${(H / W) * 100}%`, color: '#999', fontSize: 13 }}>书影加载失败</div>}
                        {boxes.map(b => {
                            const on = b.a === selected;
                            return (
                                <button key={b.a} type="button" data-testid="page-box" data-selected={on ? '1' : undefined}
                                    aria-label={`${cellPlace(b.a)}${on ? '（正在审）' : ''}`} title={cellPlace(b.a)} onClick={() => onSelect(b.a)}
                                    style={{ position: 'absolute', ...pct(b.box), padding: 0, background: 'transparent', cursor: 'pointer',
                                        border: on ? (estimatedSel ? '3px dashed #e80' : '3px solid #e00') : '2px dashed rgba(230,140,0,0.8)', boxShadow: on ? '0 0 0 2px rgba(255,255,255,0.8)' : undefined, zIndex: on ? 2 : 1 }} />
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
