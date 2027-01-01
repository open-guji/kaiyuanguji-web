# fulltext：全文搜索的网站侧遗留件

2027-01-01 清理：线上全文检索早已是 **guji-text-search（Manticore）**，本目录里旧的 Tantivy 自建线（建包、检索服务、搜索机部署脚本、评测）已删，
需要看历史用 `git log -- fulltext/` 找 2027-01-01 之前的提交（原设计稿在 `fulltext/docs/design.md`）。

现在还留着、还在用的：

| 文件 | 用途 |
|---|---|
| `build/switch_cos.mjs`（借用 `build/upload_cos.mjs` 的 COS 客户端封装）＋两者的单测 | 全局开关：`.github/workflows/fulltext-switch.yml` 写 COS 上的公开开关文件 `fulltext/switch.json`（前端、边缘函数 `edge-functions/api/fulltext.js` 读它） |
| `charmap.json`、`variants-extra.json`、`build/gen_charmap.py` | 繁简异体归一表的源头。线上用的是 guji-text-search 里自己的一份（12-06 复制，两边已分叉），唯一源头归属待定；`fulltext-python.yml` 只做「归一表是最新」检查 |

前端代码在 `nextjs/src/**/fulltext*`，网关在 `edge-functions/api/fulltext.js`，接口样例在 `nextjs/src/lib/fulltext/__fixtures__/`。
