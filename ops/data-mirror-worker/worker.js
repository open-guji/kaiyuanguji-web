/**
 * bookdata.open-guji.com：只回连通性探测。
 *
 * 这里原来是数据的海外镜像（Worker＋R2 桶 guji-bookdata 读穿缓存），2026-12-22 停用对比，12-28 Sheldon 定删除。
 * 前端仍会抽样请求 /__ping 统计各地区能不能连上 Cloudflare（nextjs/src/lib/data-mirror.ts 的 surveyReach），所以保留这一个路径；
 * 其余一律 404，调用方（fetch-retry.ts、server/item-data.ts）遇 404 会改问数据站。
 */
const CORS = { 'access-control-allow-origin': '*', 'timing-allow-origin': '*', 'cache-control': 'no-store' };

export default {
    async fetch(request) {
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: { ...CORS, 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': '*', 'access-control-max-age': '86400' } });
        }
        if (new URL(request.url).pathname === '/__ping') return new Response(null, { status: 204, headers: CORS });
        return new Response('not found', { status: 404, headers: CORS });
    },
};
