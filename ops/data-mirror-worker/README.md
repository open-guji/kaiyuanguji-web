# 数据镜像 Worker（bookdata.open-guji.com）

海外读数据用的 Cloudflare Worker + R2 读穿缓存。设计与取舍见 `docs/元数据分发架构-1217.md`，代码说明见 `worker.js` 顶部。

- 路径与数据站、COS 桶一致；不可变对象（`h1/entry|manifest|roots|promotions`、带 `?v=` 的 `current/`）第一次被读到时从 COS 取一份存进 R2，之后永远命中；指针与其他路径直通 COS，只在本节点缓存 30 秒。
- **没有同步流程**：发布只写 COS。镜像永远不会比主源「陈旧」（版本键不同＝R2 键不同）。
- 客户端：浏览器（每次打开页面探测 /__ping，能连上就用镜像，结论存 localStorage，失败再切回；首次访问按时区猜）与海外服务端渲染先问镜像，404／5xx／超时改问数据站（`nextjs/src/lib/fetch-retry.ts`、`nextjs/src/lib/server/item-data.ts`）。大陆读者连得上 Cloudflare 也会用镜像。
- 关掉：构建变量 `NEXT_PUBLIC_DATA_MIRROR=0`（前端），`KYG_DATA_MIRROR=0`（服务端），或直接删 Worker 路由——客户端会自动回主源。

> **2026-12-22 起停用一周做对比**（Sheldon 定）：`.github/workflows/deploy.yml` 三处构建都加了 `NEXT_PUBLIC_DATA_MIRROR: '0'`，浏览器和服务端渲染都改读数据站（服务端失败再直连 COS 桶）。Worker 和 R2 桶原样保留，没有流量就不产生请求费。恢复：删掉这三行，重新发布。对比看三项：海外页面首字节、数据站 522、COS 回源流量（全球加速按 GB 收费）。

## 部署（Cloudflare 账号，open-guji.com 区域）

```
cd ops/data-mirror-worker
npx wrangler deploy        # 绑定 R2 桶 guji-bookdata、自定义域 bookdata.open-guji.com（见 wrangler.toml）
```

2026-12-17 首次是用 Cloudflare API 直接传的脚本，等价于上面的命令。

## 成本

R2 存储 $0.0185/GB·月、出口免费；Worker 请求 10M 次/月已含在付费套餐里。12-22 起按条目分的文件（h1/entry、current/{entry,items,vers,mentions}）不再写 R2（写一次 Class A $4.5/百万，对读一两次的长尾条目不划算；12-18~22 已因此多花约 $13），只放节点边缘缓存；h1/{manifest,roots,promotions}、current/promotions 与 current/ 根下汇总文件仍写 R2。已存进去的对象继续命中。
