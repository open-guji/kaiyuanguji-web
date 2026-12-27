/**
 * 云函数渲染的页面自己压缩后再发（2026-12-27）。
 *
 * EdgeOne 的智能压缩要有 Content-Length，而 Next 在云函数里渲染出来的页面是分块传输的，
 * 缓存未命中时原样发出：/catalog 123KB、/read 160KB，压缩后只要四分之一。付费站流量的大头就是这些。
 * ops/edgeone-fullstack-build.py 在构建后把本文件复制进 cloud-functions/ssr-node/，并包在 handler.js 外面。
 */
import zlib from 'node:zlib';
import { Readable, pipeline } from 'node:stream';

const TYPES = /^(text\/html|text\/x-component|text\/plain|text\/xml|application\/json|application\/xml)\b/i;

export function pickEncoding(header) {
    const q = {};
    for (const part of String(header || '').toLowerCase().split(',')) {
        const [name, ...params] = part.split(';').map(s => s.trim());
        if (!name) continue;
        const m = params.join(';').match(/q=([0-9.]+)/);
        q[name] = m ? Number(m[1]) : 1;
    }
    if (q.br > 0) return 'br';
    if (q.gzip > 0) return 'gzip';
    return null;
}

function compressor(encoding) {
    const { constants } = zlib;
    // 每块都冲出去：保住流式渲染（先到的外壳先显示）
    return encoding === 'br'
        ? zlib.createBrotliCompress({ flush: constants.BROTLI_OPERATION_FLUSH, params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
        : zlib.createGzip({ flush: constants.Z_SYNC_FLUSH, level: 6 });
}

/** req 是 Node 的 IncomingMessage 或 Fetch Request；不该压的原样返回。 */
export function compressResponse(req, res) {
    const out0 = compress0(req, res);
    const seen = typeof req?.headers?.get === 'function' ? req.headers.get('accept-encoding') : req?.headers?.['accept-encoding'];
    try { out0.headers.set('x-kyg-diag', `ae=${seen ?? '-'}; enc=${out0.headers.get('content-encoding') ?? '-'}; keys=${Object.keys(req?.headers || {}).filter(k => /enc|accept|eo-|x-/.test(k)).join(',')}`); } catch { /* 只读头 */ }
    return out0;
}
function compress0(req, res) {
    if (/[?&]kygz=1/.test(req?.url || '')) req = { method: req.method, headers: { 'accept-encoding': 'gzip' } };
    if (!res || !res.body || !res.headers || req?.method === 'HEAD') return res;
    if (res.status !== 200 && res.status !== 404) return res;
    if (res.headers.has('content-encoding')) return res;
    if (!TYPES.test(res.headers.get('content-type') || '')) return res;
    if (/no-transform/i.test(res.headers.get('cache-control') || '')) return res;
    const accept = typeof req?.headers?.get === 'function' ? req.headers.get('accept-encoding') : req?.headers?.['accept-encoding'];
    const encoding = pickEncoding(accept);
    if (!encoding) return res;

    const headers = new Headers(res.headers);
    headers.set('content-encoding', encoding);
    headers.delete('content-length');
    const vary = headers.get('vary');
    if (!/accept-encoding/i.test(vary || '')) headers.set('vary', vary ? `${vary}, accept-encoding` : 'accept-encoding');
    const etag = headers.get('etag');
    if (etag && !etag.startsWith('W/')) headers.set('etag', `W/${etag}`);

    const out = compressor(encoding);
    pipeline(Readable.fromWeb(res.body), out, () => { /* 出错时 out 随之销毁，读它的一方会收到错误 */ });
    return new Response(Readable.toWeb(out), { status: res.status, statusText: res.statusText, headers });
}
