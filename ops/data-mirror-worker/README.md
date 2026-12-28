# bookdata.open-guji.com（原数据海外镜像，已删）

2026-12-17 到 12-22 这里是数据的海外镜像：Cloudflare Worker＋R2 桶 `guji-bookdata` 读穿缓存（设计见 `docs/元数据分发架构-1217.md`，代码在 git 历史里）。
12-22 停用对比（`deploy.yml` 三处构建 `NEXT_PUBLIC_DATA_MIRROR: '0'`），12-28 Sheldon 定删除：R2 桶清空删掉，Worker 只回 `/__ping`。

- 保留域名的原因：前端抽样探测 `/__ping`，统计各地区读者连不连得上 Cloudflare（`nextjs/src/lib/data-mirror.ts` 的 `surveyReach`）。
- **不要只删掉 `NEXT_PUBLIC_DATA_MIRROR: '0'` 就当恢复了镜像**：现在镜像对所有数据路径回 404（客户端会改问数据站，不会出错，但白多一次请求）。要恢复先从 git 历史取回旧 `worker.js`、建桶、绑定。

## 部署

```
cd ops/data-mirror-worker
npx wrangler deploy
```
