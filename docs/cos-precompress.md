# 数据桶 JSON 压缩回源（2026-12-25 起）

## 问题
EdgeOne 缓存层回源 COS 走全球加速域名，按字节收钱。COS 里的 JSON 原样存，COS 也不按 `Accept-Encoding` 现场压缩，
所以每次回源拉的是原始大小（`core-work-0.json` 21.6MB，br 后 6.7MB）。data 域名一天回源约 2.5GB。

直接把原对象换成压缩版不行：12-25 实测，EdgeOne 对不带 `Accept-Encoding` 的客户端也原样返回压缩字节，Python `urllib` 脚本会读坏。

## 做法：只改写入口和一条规则，读取方不改
1. **写**：所有往数据桶写的脚本都经 `nextjs/scripts/lib/cos-client.mjs`。开关打开后，`current/items/`、`v/` 下的 `.json`
   先写 `_br/<原 key>`（`Content-Encoding: br`），再写原文；删、复制同样带上压缩版。
2. **缓存层**：data 域名上，路径匹配 `^/(current/items|v)/.+\.json$` 且 `Accept-Encoding` 含 `br` 的请求，回源路径改到 `/_br/…`。

## 上线顺序（每步可撤）
| 步 | 做什么 | 验收 | 撤回 |
|---|---|---|---|
| 1 | 脚本改用 `cos-client.mjs`，开关 `PRECOMPRESS = false` | 单测通过；行为与改前相同 | 还原提交 |
| 2 | 在 `/tmp/br-test/` 上建临时规则实测 | 带 br 拿压缩版、不带拿原文，先后顺序换着试都对 | 删规则和测试文件 |
| 3 | `PRECOMPRESS = true`，发版 | 新发布的文件在 `_br/` 下有对应版本 | 改回 false（此时规则还没开） |
| 4 | 补存量：workflow `COS br backfill`（`mode=run`，可重复跑） | `mode=check` 缺 0 个 | 删 `_br/` |
| 5 | 建正式规则：workflow `EdgeOne rule - data br origin`（`mode=apply`） | 抽查浏览器与 urllib 两种请求；几天后看加速下行 | 停用规则即回到原状 |

规则开着时开关不能关，也不能绕过 `cos-client.mjs` 写 `current/items/`、`v/`，否则支持 br 的客户端读到旧内容。
范围只收大文件多的两处（12-25 时 `current/items/` 约 5.3 万个 json、3.2GB，`v/` 96 个、1.4GB）；`current/entry` 等小文件多、省得少，不收。
步骤 2 已于 12-25 通过：先缓存哪一版都对；原文先进缓存时，支持 br 的客户端拿到缓存层自己压的同一内容。

规则占用免费站点的规则名额（上限 20），建之前看现有条数。

**读取端**：浏览器自带 br。服务端渲染用 Node 的 fetch，缺省只发 `gzip, deflate`，所以 `item-data.ts` 显式带 `Accept-Encoding: br, gzip`。新的服务端或脚本读 `current/items/`、`v/` 时也要带，否则回源仍拉原文。
