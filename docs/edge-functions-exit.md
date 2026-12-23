# 边缘函数退出清单（12-23 起，目标：大批量浏览一律不经过边缘函数）

背景：Makers 套餐 01-14 到期、不续，退回免费套餐（边缘函数 CPU 额度每天约 10 万毫秒）。实测稀疏到达的边缘函数调用每次约 96 毫秒（多为冷启动），
所以 CPU≈调用次数×96ms，只能减次数。设计与数据见 web 项目文档《免费套餐架构方案》§16、《边缘函数最小化分析》。

## Next 中间件：已整个删除
原来只剩 `/book-index`、`/index`、sitemap 三类路径进中间件（matcher 字面量），现在各换了地方：

| 原来 | 现在 |
|---|---|
| `/index` 改写到 `/index-home` | 免费站点缓存层规则「退函数: … index」：回源路径换成 `/index-home`，地址栏不变 |
| `/sitemap-index.xml`、`/sitemaps/<名>.xml` 改写到路由代理 | 缓存层规则「退函数: … sitemap」：回源改到数据站（HTTPS 443、Host 同数据站），索引路径换成 `/sitemaps/sitemap-index.xml`，缓存 6 小时 |
| `/book-index` 308（无 id→`/index`；站外来的 `?id=` 正式 id→`/item/<id>`） | 页面里自己跳：`app/book-index/BookIndexEntry.tsx` ＋ `lib/book-index-redirect.ts`（浏览器里读 location.search，整页 replace；站内客户端导航不跳，规则同原中间件） |
| 旧域名页面 301 到 www.openguji.com | 不再跳（页面 canonical 已指向 www.openguji.com）；旧域名要并进免费 zone 用重定向规则 |

代价：搜索引擎抓 `/book-index?id=` 旧链接拿到 200 页面而不是 308（页面里 JS 跳转）；这类请求每小时几十次。

## 缓存层规则（ops/edgeone-rules/apply.py）
- 免费 zone 规则总数上限 **20 条**，每条规则只能 1 个分支，条件里 IF 最多 3 个；所以两个域名（staging、www）共用同一条规则，一共只占 2 条。
- 条件语法：host／path 用 `in [...]`、`matches '<正则>'`；**没有 `like`，没有 query 条件**（实测），正则里别用 `\.`（用 `[.]`）。
- 用法：`MODE=show|apply|delete HOSTS=staging.openguji.com,www.openguji.com python3 ops/edgeone-rules/apply.py`（需要 TENCENT_SECRET_ID／KEY）；
  CI 里用 `edgeone-rules.yml`（workflow_dispatch，参数 mode、hosts）。规则名一律以「退函数: 」开头，delete 只删这一类。
- **上线顺序**：先在对应域名上 apply 规则，再部署去掉中间件的代码（否则 /index、sitemap 会 404）；回滚代码时规则可以留着（中间件在时，规则先改写，中间件看到的已是 /index-home，照常出页）。

## 还在边缘函数里的（待继续搬）
见《边缘函数最小化分析》：/api/search、/api/fulltext 计划由缓存层规则直接回源上海搜索机；写操作（待审提交、点票、反馈等）留在边缘函数；pending 等读接口待评估。
