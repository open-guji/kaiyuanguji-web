import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { compressResponse, pickEncoding } from '../edgeone-ssr-compress.mjs';

const BODY = '<html>' + '古籍目录'.repeat(5000) + '</html>';
const req = (ae, method = 'GET') => ({ method, headers: { 'accept-encoding': ae } });
const stream = () => new ReadableStream({
    start(c) {
        const b = new TextEncoder().encode(BODY);
        c.enqueue(b.slice(0, 100));
        c.enqueue(b.slice(100));
        c.close();
    },
});
const html = (extra = {}, status = 200) => new Response(stream(), { status, headers: { 'content-type': 'text/html; charset=utf-8', ...extra } });
const bytes = async r => Buffer.from(await r.arrayBuffer());

test('pickEncoding：优先 br，q=0 不算', () => {
    assert.equal(pickEncoding('gzip, deflate, br, zstd'), 'br');
    assert.equal(pickEncoding('br;q=0, gzip'), 'gzip');
    assert.equal(pickEncoding('identity'), null);
    assert.equal(pickEncoding(undefined), null);
});

test('br 与 gzip 解开都等于原文，且小得多', async () => {
    for (const [ae, dec] of [['br', brotliDecompressSync], ['gzip', gunzipSync]]) {
        const r = compressResponse(req(ae), html({ 'content-length': '1', etag: '"abc"', vary: 'rsc' }));
        assert.equal(r.headers.get('content-encoding'), ae);
        assert.equal(r.headers.get('content-length'), null);
        assert.equal(r.headers.get('etag'), 'W/"abc"');
        assert.equal(r.headers.get('vary'), 'rsc, accept-encoding');
        const b = await bytes(r);
        assert.ok(b.length < BODY.length / 3);
        assert.equal(dec(b).toString(), BODY);
    }
});

test('多个 set-cookie 保留', () => {
    const src = html();
    src.headers.append('set-cookie', 'a=1');
    src.headers.append('set-cookie', 'b=2');
    assert.deepEqual(compressResponse(req('br'), src).headers.getSetCookie(), ['a=1', 'b=2']);
});

test('不该压的原样返回', () => {
    const cases = [
        [req('identity'), html()],
        [req('br', 'HEAD'), html()],
        [req('br'), html({ 'content-encoding': 'gzip' })],
        [req('br'), html({ 'content-type': 'image/png' })],
        [req('br'), html({ 'content-type': 'text/event-stream' })],
        [req('br'), html({ 'cache-control': 'no-transform' })],
        [req('br'), html({}, 206)],
        [req('br'), new Response(null, { status: 304 })],
    ];
    for (const [q, r] of cases) assert.equal(compressResponse(q, r), r);
});

test('上游中途出错，读的一方收到错误而不是假装完整', async () => {
    const bad = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('<html>')); c.error(new Error('boom')); } });
    const r = compressResponse(req('br'), new Response(bad, { headers: { 'content-type': 'text/html' } }));
    await assert.rejects(r.arrayBuffer());
});
