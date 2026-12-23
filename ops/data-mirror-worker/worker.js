/**
 * 数据镜像（海外读取用）：Cloudflare Worker + R2 的「读穿」缓存。
 *
 * 读者/服务端请求 https://bookdata.open-guji.com/<路径>，路径与数据站（data.openguji.com）、COS 桶完全一致。
 *   - 不可变对象（h1/entry、h1/manifest、h1/roots、h1/promotions）：先查 R2，没有就去 COS 取一次、存进 R2、再返回。永不过期、永不陈旧。
 *   - 带 ?v=<版本键> 的 current/ 文件：R2 里的键是「路径@v=<版本键>」，同样不可变（新版本＝新键，旧键不会被新内容覆盖）。
 *   - 指针（latest.json、h1/manifest-root.json 等）与其他路径：不缓存，直接转到 COS（30 秒浏览器缓存）。
 *   - COS 404/403 → 404（不缓存）；取 COS 失败 → 502，客户端会改问主源（数据站），见 nextjs/src/lib/fetch-retry.ts、server/item-data.ts。
 * 不需要任何同步流程：发布只写 COS，镜像在第一次被读到时自己补上。
 *
 * 为什么不是 EdgeOne：数据站海外节点回源 COS 上海三到五成连不上（522），且每次请求都占套餐请求配额；R2 出口免费、读 10M 次/月免费。
 */
const COS = 'https://book-index-data-1394555822.cos.ap-shanghai.myqcloud.com';
const IMMUTABLE = /^\/h1\/(entry|manifest|roots|promotions)\/[^/]+$/;
const CURRENT = /^\/current\//;
// 按条目分的文件（h1/entry、current/{entry,items,vers,mentions}）数量上百万、绝大多数只被读一两次，而 R2 每次写（Class A）
// $4.5/百万，比它省下的那次 COS 回源贵 30 倍以上。这些不写 R2，只放节点边缘缓存（Cache API，免费）。
// 仍写 R2 的只有数量小、读得多的：h1/{manifest,roots,promotions}、current/promotions 与 current/ 根下的汇总文件。
const EDGE_ONLY = /^\/(h1\/entry|current\/(entry|items|vers|mentions))\//;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;   // 更大的文件不进 R2，直接转发
const COS_TIMEOUT_MS = 8000;

const CORS = {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'etag, content-length, content-range',
    'timing-allow-origin': '*',
};

function headers(extra) {
    return { ...CORS, 'content-type': 'application/json; charset=utf-8', ...extra };
}

async function fromCos(path, search, request) {
    const init = { headers: { 'user-agent': 'openguji-mirror/1' }, signal: AbortSignal.timeout(COS_TIMEOUT_MS) };
    const range = request.headers.get('range');
    if (range) init.headers.range = range;
    return fetch(COS + path + (search || ''), init);
}

export default {
    async fetch(request, env, ctx) {
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: { ...CORS, 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': '*', 'access-control-max-age': '86400' } });
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405, headers: CORS });
        const url = new URL(request.url);
        const path = url.pathname;
        // 连通性探测：前端每次打开页面探测一次，能连上就先用镜像（nextjs/src/lib/data-mirror.ts）；不碰 COS、不碰 R2
        if (path === '/__ping') return new Response(null, { status: 204, headers: { ...CORS, 'cache-control': 'no-store' } });
        if (path.includes('..') || path.includes('//')) return new Response('bad path', { status: 400, headers: CORS });

        const v = url.searchParams.get('v');
        let key = null;
        let cacheControl = 'public, max-age=30';
        if (IMMUTABLE.test(path)) { key = path.slice(1); cacheControl = 'public, max-age=31536000, immutable'; }
        else if (CURRENT.test(path) && v && /^[A-Za-z0-9._-]{1,64}$/.test(v)) { key = `${path.slice(1)}@v=${v}`; cacheControl = 'public, max-age=31536000, immutable'; }

        // 按条目分的文件：先看本节点边缘缓存（命中就不碰 R2，也省一次 Class B）
        const longEdge = key && EDGE_ONLY.test(path) && request.method === 'GET' && !request.headers.get('range') ? caches.default : null;
        if (longEdge) {
            const c = await longEdge.match(request.url);
            if (c) return new Response(c.body, { status: 200, headers: headers({ 'cache-control': cacheControl, 'x-mirror': 'edge', 'content-type': c.headers.get('content-type') || 'application/json; charset=utf-8' }) });
        }

        // Range 请求不走 R2 缓存（读者很少用；服务端 Range 读头部是对 COS 的小请求）
        if (key && !request.headers.get('range')) {
            const hit = await env.BOOKDATA.get(key);
            if (hit) {
                return new Response(request.method === 'HEAD' ? null : hit.body, {
                    status: 200,
                    headers: headers({ 'cache-control': cacheControl, etag: hit.httpEtag, 'x-mirror': 'hit', 'content-type': hit.httpMetadata?.contentType || 'application/json; charset=utf-8' }),
                });
            }
        }

        // 指针等不进 R2 的路径：在本节点的边缘缓存（Cache API）里放 30 秒，免得每次读者打开页面都跨境回 COS
        const edge = !key && request.method === 'GET' && !request.headers.get('range') ? caches.default : null;
        if (edge) {
            const cached = await edge.match(request.url);
            if (cached) return new Response(cached.body, { status: 200, headers: headers({ 'cache-control': 'public, max-age=30', 'x-mirror': 'edge', 'content-type': cached.headers.get('content-type') || 'application/json; charset=utf-8' }) });
        }

        let res;
        try {
            res = await fromCos(path, url.search, request);
        } catch (err) {
            return new Response(`origin unreachable: ${err?.name || 'error'}`, { status: 502, headers: { ...CORS, 'cache-control': 'no-store' } });
        }
        if (res.status === 404 || res.status === 403) return new Response('not found', { status: 404, headers: { ...CORS, 'cache-control': 'no-store' } });
        if (!res.ok && res.status !== 206) return new Response(`origin ${res.status}`, { status: 502, headers: { ...CORS, 'cache-control': 'no-store' } });

        const type = res.headers.get('content-type') || 'application/json; charset=utf-8';
        const len = Number(res.headers.get('content-length') || '0');
        const out = { 'cache-control': key ? cacheControl : 'public, max-age=30', 'content-type': type, 'x-mirror': 'miss' };
        if (res.status === 206) { out['content-range'] = res.headers.get('content-range') || ''; return new Response(res.body, { status: 206, headers: headers(out) }); }
        if (longEdge && len > 0 && len <= MAX_CACHE_BYTES) {
            const body = await res.arrayBuffer();
            ctx.waitUntil(longEdge.put(request.url, new Response(body.slice(0), { status: 200, headers: { 'content-type': type, 'cache-control': cacheControl } })).catch(() => {}));
            return new Response(body, { status: 200, headers: headers(out) });
        }
        if (key && !EDGE_ONLY.test(path) && len > 0 && len <= MAX_CACHE_BYTES && request.method === 'GET') {
            const body = await res.arrayBuffer();
            ctx.waitUntil(env.BOOKDATA.put(key, body, { httpMetadata: { contentType: type } }).catch(() => {}));
            return new Response(body, { status: 200, headers: headers(out) });
        }
        if (edge) {
            const body = await res.arrayBuffer();
            ctx.waitUntil(edge.put(request.url, new Response(body.slice(0), { status: 200, headers: { 'content-type': type, 'cache-control': 'public, max-age=30' } })).catch(() => {}));
            return new Response(body, { status: 200, headers: headers(out) });
        }
        return new Response(request.method === 'HEAD' ? null : res.body, { status: 200, headers: headers(out) });
    },
};
