/**
 * 來源字形：IRG 各地源編號（G0-4737、T1-7125…）對應的 SVG 輪廓，26.9 萬個，朋友的 hanzi2 字形庫。
 * 存法見 open-guji/hanzi `guji_hanzi/glyphs.py`：每 64 個字（cp >> 6）一片，片內坐標改成相對差值、
 * 命令與 x、y 分開成流，再整片 deflate-raw；約 0.38 KB 一個，一個字頁只取一片（約 50 KB）。
 * 文件名的指紋是解壓後內容的 sha256 前 12 位；字形包與庫版本分開發佈（索引的 `glyph` 記清單文件名）。
 *
 * 解碼對應 Python 的 `decode_shard`，改格式兩邊一起改，tests/glyph.test.ts 用 Python 編的樣本核對。
 */
import { ZI_BASE, type ZiIndex } from './data';

/** 一個字形：變換參數＋路徑，或不合模板的原樣 SVG 文本 */
export type Glyph =
    | { kind: 'path'; tx: number; ty: number; s: number; ux: number; uy: number; d: string }
    | { kind: 'raw'; svg: string };

export const GLYPH_FORMAT = 1;

function varint(buf: Uint8Array, pos: { i: number }): number {
    let n = 0;
    let shift = 0;
    for (;;) {
        const b = buf[pos.i++];
        if (b === undefined) throw new Error('字形片數據不完整');
        n += (b & 127) * 2 ** shift; // 用乘法避免 32 位溢出；實際值遠小於 2^53
        if (b < 128) break;
        shift += 7;
    }
    // zigzag
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
}

const td = new TextDecoder('utf-8');

/** 解一片（已解壓的內容）→ {源編號: 字形}，保持片內順序 */
export function decodeShard(raw: Uint8Array): Map<string, Glyph> {
    const pos = { i: 0 };
    const parts: Uint8Array[] = [];
    for (let k = 0; k < 4; k++) {
        const n = varint(raw, pos);
        parts.push(raw.subarray(pos.i, pos.i + n));
        pos.i += n;
    }
    const [meta, ops, xs, ys] = parts;
    const m = { i: 0 };
    const xi = { i: 0 };
    const yi = { i: 0 };
    let oi = 0;
    const count = varint(meta, m);
    const out = new Map<string, Glyph>();
    for (let g = 0; g < count; g++) {
        const ln = varint(meta, m);
        const code = td.decode(meta.subarray(m.i, m.i + ln));
        m.i += ln;
        const kind = varint(meta, m);
        if (kind === 1) {
            const n = varint(meta, m);
            out.set(code, { kind: 'raw', svg: td.decode(meta.subarray(m.i, m.i + n)) });
            m.i += n;
            continue;
        }
        const tx = varint(meta, m);
        const ty = varint(meta, m);
        const s = varint(meta, m);
        const ux = varint(meta, m);
        const uy = varint(meta, m);
        const nops = varint(meta, m);
        let d = '';
        let cx = 0;
        let cy = 0;
        for (let k = 0; k < nops; k++) {
            const c = String.fromCharCode(ops[oi++]);
            if (c === 'Z') {
                d += k ? ' Z' : 'Z';
            } else if (c === 'Q') {
                const a = cx + varint(xs, xi);
                const b = cy + varint(ys, yi);
                cx = a + varint(xs, xi);
                cy = b + varint(ys, yi);
                d += `${k ? ' ' : ''}Q${a},${b} ${cx},${cy}`;
            } else {
                cx += varint(xs, xi);
                cy += varint(ys, yi);
                d += `${k ? ' ' : ''}${c}${cx},${cy}`;
            }
        }
        out.set(code, { kind: 'path', tx, ty, s, ux, uy, d });
    }
    return out;
}

/** 字形的 SVG 屬性：g 的 transform（與原文件一致：translate(tx,ty) scale(s,-s) translate(ux,uy)） */
export function glyphTransform(g: Extract<Glyph, { kind: 'path' }>): string {
    const s = (g.s / 100000).toFixed(5);
    return `translate(${(g.tx / 100).toFixed(2)},${(g.ty / 100).toFixed(2)}) scale(${s},-${s}) translate(${g.ux},${g.uy})`;
}

/** deflate-raw 解壓（瀏覽器自帶；Safari 16.4 前沒有，返回 null 讓調用方退回字體顯示） */
export async function inflateRaw(data: ArrayBuffer): Promise<Uint8Array | null> {
    if (typeof DecompressionStream === 'undefined') return null;
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface GlyphIndex {
    format: number;
    bits: number;
    /** 片鍵（cp >> bits 的十六進制）→ g/<鍵>.<sha12>.bin */
    files: Record<string, string>;
    glyphs: number;
    bytes: number;
}

const cache = new Map<string, Promise<unknown>>();

function once<T>(key: string, make: () => Promise<T>): Promise<T> {
    let p = cache.get(key) as Promise<T> | undefined;
    if (!p) {
        p = make();
        p.catch(() => cache.delete(key));
        cache.set(key, p);
    }
    return p;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export function getGlyphIndex(index: ZiIndex, base = ZI_BASE, fetcher: Fetcher = fetch): Promise<GlyphIndex | null> {
    if (!index.glyph) return Promise.resolve(null);
    const url = `${base}/${index.glyph}`;
    return once(url, async () => {
        const r = await fetcher(url);
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        const g = (await r.json()) as GlyphIndex;
        if (g.format !== GLYPH_FORMAT) throw new Error(`字形包格式 ${g.format}，網站認 ${GLYPH_FORMAT}`);
        return g;
    });
}

/** 取某個字（碼位 cp）名下的全部來源字形 {源編號: 字形}；沒有字形包、瀏覽器不能解壓或這片沒有時返回空 Map */
export async function getGlyphs(
    index: ZiIndex, cp: number, base = ZI_BASE, fetcher: Fetcher = fetch,
    inflate: (d: ArrayBuffer) => Promise<Uint8Array | null> = inflateRaw,
): Promise<Map<string, Glyph>> {
    const gi = await getGlyphIndex(index, base, fetcher);
    if (!gi) return new Map();
    const file = gi.files[(cp >> gi.bits).toString(16)];
    if (!file) return new Map();
    const url = `${base}/${file}`;
    return once(url, async () => {
        const r = await fetcher(url);
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        const raw = await inflate(await r.arrayBuffer());
        return raw ? decodeShard(raw) : new Map<string, Glyph>();
    });
}

/** 測試用 */
export function resetGlyphCache(): void {
    cache.clear();
}

/** 字形的完整 SVG 文本（與 hanzi2 原文件逐字節相同；單獨下載、當圖片用） */
export function glyphSvg(g: Glyph): string {
    if (g.kind === 'raw') return g.svg;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000"><g transform="${glyphTransform(g)}"><path fill="#000" d="${g.d}"/></g></svg>`;
}
