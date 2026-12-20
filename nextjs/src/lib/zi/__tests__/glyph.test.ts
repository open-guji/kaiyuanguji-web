/**
 * @jest-environment node
 */
import { describe, it, expect, beforeEach } from '@jest/globals';
import { inflateRawSync } from 'node:zlib';
import fixture from './fixtures/glyph-shard.json';
import { decodeShard, getGlyphs, glyphSvg, resetGlyphCache } from '../glyph';
import type { ZiIndex } from '../data';

// 樣本由 Python（hanzi guji_hanzi/glyphs.encode_shard）從真實字形包編出：4 個「歷」的來源字形＋1 個不合模板的原樣文件
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const svgs = fixture.svgs as Record<string, string>;

describe('字形片解碼', () => {
    it('解回去與原文件逐字節相同', () => {
        const got = decodeShard(bytes(fixture.raw_b64));
        expect([...got.keys()]).toEqual(Object.keys(svgs));
        for (const [code, text] of Object.entries(svgs)) expect(glyphSvg(got.get(code)!)).toBe(text);
    });
    it('不合模板的存成 raw', () => {
        expect(decodeShard(bytes(fixture.raw_b64)).get('X-RAW')).toEqual({ kind: 'raw', svg: '<svg>raw</svg>' });
    });
    it('Python 的 deflate-raw 輸出解開後就是原片（瀏覽器的 DecompressionStream 同一格式）', () => {
        expect(Buffer.from(inflateRawSync(bytes(fixture.deflated_b64))).toString('base64')).toBe(fixture.raw_b64);
    });
});

describe('取字形', () => {
    beforeEach(resetGlyphCache);
    const index = { glyph: 'g/index.aaaaaaaaaaaa.json' } as ZiIndex;
    const files: Record<string, () => Response> = {
        'http://t/g/index.aaaaaaaaaaaa.json': () => new Response(JSON.stringify({ format: 1, bits: 6, files: { '1ad': 'g/1ad.bbbbbbbbbbbb.bin' }, glyphs: 5, bytes: 1 })),
        'http://t/g/1ad.bbbbbbbbbbbb.bin': () => new Response(bytes(fixture.deflated_b64)),
    };
    let calls = 0;
    const fetcher = async (u: string) => { calls++; const f = files[u]; return f ? f() : new Response('', { status: 404 }); };
    const inflate = async (d: ArrayBuffer) => new Uint8Array(inflateRawSync(Buffer.from(d)));

    it('按 cp>>6 找片，同片只取一次', async () => {
        calls = 0;
        const a = await getGlyphs(index, 0x6b77, 'http://t', fetcher, inflate);
        expect(glyphSvg(a.get('T1-7125')!)).toBe(svgs['T1-7125']);
        await getGlyphs(index, 0x6b78, 'http://t', fetcher, inflate);
        expect(calls).toBe(2); // 清單一次、片一次
    });
    it('這片沒有、索引沒有字形包、不能解壓：都給空', async () => {
        expect((await getGlyphs(index, 0x4e00, 'http://t', fetcher, inflate)).size).toBe(0);
        expect((await getGlyphs({} as ZiIndex, 0x6b77, 'http://t', fetcher, inflate)).size).toBe(0);
        resetGlyphCache();
        expect((await getGlyphs(index, 0x6b77, 'http://t', fetcher, async () => null)).size).toBe(0);
    });
});
