// 备用路径：/api/search-fb 与 /api/search 完全同一套逻辑。
// 免费 zone 的规则把大陆访客的 /api/search 直接回源上海（不经本函数）；前端在那条路 3 秒没回或回源失败（522 等）时
// 改请求本路径，规则不匹配它，于是走边缘函数。说明见 nextjs/src/lib/edge-fallback.ts。
export { onRequestGet, onRequestPost } from './search.js';
