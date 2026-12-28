# book-index 条目聚类打包

> 2026-12-28 起。状态：**打包脚本、读取分支、流水线步骤都已写好，默认关闭**（密钥和构建变量没设就不跑、不读）；正式开启见〈流水线〉。
> 全量模拟、费用对比、试部署数据见 Claude 文档「book-index 聚类打包放 Cloudflare 方案」和 ai-team／项目文件 `reports/book-index-pack-1228/`。

## 为什么

约 154.5 万个条目文件（Work 91.7 万、Book 42.9 万、Entity 19.2 万、Collection 0.7 万），平均 1.4KB。按「个」存、传、缓存都贵：
EdgeOne 按请求次数计，COS 按对象数计写请求，R2 每个对象一次 Class A。相关条目放进同一个包，整包压缩，文件数降到千级。

## 算法（`nextjs/scripts/lib/entry-packs.mjs`）

1. **不可拆单元**：Work 加它的全部 Book；Entity、Collection、找不到 Work 的 Book 各自一个单元。
2. **关系感知排序**：锚点（第一作者 → 丛编 → 总集 → 自己）→ 分组（所属总集或自己）→ 总集在前单篇在后 → Book 紧跟 Work。
3. **内容定义分块**：每个单元之后，`hash(单元 id) % T == 0` 且包已有 ≥ min 条就切；满 max 条或 maxBytes 强制切。切点只由单元自己决定，增删一条只改它所在的包。
4. 包是 `{ id: 条目 }`，键排序的稳定 JSON，文件名 `<首条 id>.<内容哈希 8 位>.json`（不含序号：别处增删条目时没动过的包文件名不变）。

模拟数字（book-index 6eb2c563，全量真实数据）：

| T | 包数 | 每包中位条目 | 每包中位原始 |
|---|---|---|---|
| 72 | 13,591 | 85 | 104KB |
| 150（默认） | 约 6,700 | 175 | 219KB |

压缩（brotli q11，抽 150 包）：逐条 1.8 倍，随机凑包 4.8 倍，聚类 11.1 倍。边缘现压（Cloudflare）实测约 6.8 倍。
增删 200 条只变约 228 个包；固定每 100 条一包会变 85%。

## 用法

```bash
node scripts/bundle-data.mjs          # 先有 public/data/entry/
node scripts/bundle-entry-packs.mjs   # 输出 public/data-packs/（PACKS_OUT_DIR 可改）
node --test scripts/lib/entry-packs.test.mjs
```

产出：`pk/<包>.json`（一年不可变缓存）、`m/<末2位>.json`（id → 包名，60 秒）、`packs-root.json`（指针，30 秒）、`_headers`。

## 读取（`src/lib/server/item-data.ts`）

设环境变量 `KYG_ENTRY_PACKS_BASE=https://<静态资源域名>` 后，条目页服务端取数先走 `packs-root.json → m/ → pk/`，
**任何一步失败（404、网络错、超时、包里没有）都回到原来的 h1／current/ 路径**；不设就和以前完全一样。
版本字符串为 `packs:<root>`，**不是 `h1:<root>`**——`item-cache-verify` 按 `data-ssr-version=h1:<新 root>` 判断缓存换新，正式开启前要先让它也认 `packs:`。
浏览器端（`cos-storage.ts`）还没接。

## 部署

试验过 Cloudflare Workers 静态资源（`wrangler deploy`，`assets.directory`，不写脚本）：7,954 个文件 1.83GB 首次 88 秒、改 500 个文件增量 17 秒；
静态请求免费不限量；`_headers` 生效。每站免费 2 万个文件。线程令牌无 Pages 权限，真用 Pages 需要加权限。

## 旧包保留

静态资源每次部署替换整站，旧哈希包会 404（读到旧指针的读者）。读取分支会回退 h1，不致命，但部署时应带上最近 N 次发布引用过的包。
包名是 `<首条 id>.<内容哈希>`，不含序号，别处增删条目时没动过的包文件名不变，所以每次发布实际变的包只有几百个。

做法（`planRetention`，已实现并有单测）：输出目录带 `packs-history.json`（最近若干次发布各自引用的包名）。
下一次出包设 `PACKS_PREV_DIR=<上一次部署的目录>`，会把最近 `PACKS_KEEP_GENERATIONS`（默认 20）次发布引用过而本次不再用的包复制过来；
文件总数超过 1.8 万（留 2 千余量）就从最老的一代开始丢。流水线上要保证「上一次部署的目录」可得（例如上一次的产物，或从静态资源再拉一份）。

## 读取

- 服务端：`item-data.ts`，环境变量 `KYG_ENTRY_PACKS_BASE`，版本字符串 `packs:<h1 root 文件名>`，`item-cache-verify.mjs` 认 `h1:` 与 `packs:` 两种。
- 浏览器：`src/lib/entry-packs-client.ts` 接在 `cos-storage.ts` 的 `fetchRawDetail` 前面；构建变量 `NEXT_PUBLIC_ENTRY_PACKS_BASE` 没设就恒不用；
  设了则按浏览器探测（同 data-mirror：往返 ≤1.5 秒算能连上，结果存 localStorage `kyg_entry_packs_state`，并上报 /_p/m-*.json 信标），
  读者可用 localStorage `kyg_entry_packs=on|off` 强制。取包失败记不可用、回到原路径。

## 线路探测库（route-channel）

`nextjs/src/lib/route-channel.ts`：前端统一的线路选择。一个「通道」（条目数据、数据镜像、以后的图片、各 API）有若干候选线路（主源、Cloudflare 等），各通道、各线路各自独立记忆（localStorage `kyg_route_<通道>`），互为备用：
- `order()` 给尝试顺序：探测可用的在前（往返短优先）→ 没结论的按时区等猜测 → 已判不可用的排最后仍当备用；
- 判不可用后一直记着，下次打开页面默认按这个结论走，同时后台重新探测，探通了才改回；无探测的基线线路（主源）失败只记 10 分钟；
- 每个通道每个页面加载探测一次，不阻塞请求；强制：localStorage `kyg_route_<通道>_force=<线路 id>`。
已接入：条目包（通道 `entry`，线路 packs／origin）、数据镜像（通道 `mirror`，线路 mirror／origin，旧的 `kyg_data_mirror_state` 不再用）。新增通道照这两处写。

## 流水线

出包是流式的：第一遍只在内存里留「瘦条目」（排序分包要的几个字段，150 万条约 1GB），第二遍按包再读文件、写完即丢。12-28 第一次 CI 试跑一次读进全部 2GB+ 条目，Node 堆 4GB 爆了，所以改成这样。

`data.yml` 的 `Entry packs — bundle and deploy to Cloudflare Pages` 一步：正式前缀、COS 两路成功后，出包并 `wrangler pages deploy` 到项目 `guji-packs-pages`（旧包从线上站取，`PACKS_PREV_URL`）。仓库密钥 `CLOUDFLARE_PACKS_TOKEN`（只给 Pages 编辑权限）和 `CLOUDFLARE_ACCOUNT_ID` 没设就整步跳过；失败只警告。读取端开关另算：构建变量 `NEXT_PUBLIC_ENTRY_PACKS_BASE`、`KYG_ENTRY_PACKS_BASE`。

## 待做

- 海外和大陆：两个方向都开、互为备用，由线路探测库按探测结果与时区选线路；大陆连 Cloudflare 的比例靠信标（/_p/m-*.json）看，不行的读者自动回原路径。
- book-text 同样可用，另测。
