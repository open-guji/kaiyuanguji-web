# search-pg：元数据搜索的 Postgres 后端（替换 Meilisearch）

上海搜索机自建 Postgres，`search-api`（Node，:7710）提供与 Meili `multi-search` 同形的接口，边缘函数 `edge-functions/api/search.js` 按开关选后端。
评估与方案：ai-team 仓 `team/网站/全文搜索/pg替换meili评估-20261119/README.md`；迁移计划（S1–S6）：Claude Doc「Postgres 迁移方案」。

## 目录
- `sql/schema.sql`：建 schema（psql 变量 `schema`，默认 `search_new`）、分区表 `search_doc`、`search_meta`
- `sql/indexes.sql`：GIN／btree 索引（灌完数据后再建）
- `sql/functions.sql`：`q2tsq`、`hit_json`、`search_one`（三段排序：书名 → 其他名称 → 简介；段内 title_chars↑ completeness↓；总数封顶 1000；热门词按书名字数桶取）
- `sql/roles.sql`：`search_ingest`／`search_ro`
- `api/`：`server.mjs`（POST `/multi-search`，Bearer；GET `/healthz`）、`lib/query.mjs`（请求校验、简介高亮片段）、`tests/`
- `ingest/`：`ingest-pg.mjs`（搜索机入库：同一套 render-docs／diff-docs 产物，全量＝建 search_new、灌、建索引、自检、整库换名；增量＝先删后 upsert、核对条数）、`pg-rows.mjs`（文档→行与词元）、`tests/make-fixture.mjs`（迷你产物，冒烟用）
- `deploy/`：`search-api.service`、`search-api.env.example`

## 上海机建库（Deploy）
```bash
createdb guji && psql -d guji -v ing_pw="'…'" -v ro_pw="'…'" -f sql/roles.sql
psql -d guji -v schema=search_new -f sql/schema.sql     # 灌数据（search-ingest，S3）后：
psql -d guji -v schema=search_new -f sql/indexes.sql && psql -d guji -v schema=search_new -f sql/functions.sql
# 整库换名：ALTER SCHEMA search RENAME TO search_old; ALTER SCHEMA search_new RENAME TO search; DROP SCHEMA search_old CASCADE;
cd api && npm ci --omit=dev && node --test tests/*.test.mjs
```
**站内可阅读／站外文本标志（12-23）**：`has_site_text`、`has_ext_text` 只放在 `payload` 里（不是独立列），随 hit 一起返回，前端靠它们显示「可閱讀」「站外文本」标签；筛选走 `search_one`／`search_fuzzy`／`catalog_extras` 的 `p_flags jsonb`（`payload @> p_flags`，只支持「要求为 true」）。加了参数，`functions.sql` 开头会先 `DROP` 旧签名。**上线顺序：先跑 `functions.sql`，再重启 search-api**（新 api 带 13 个参数，库里没有新函数会报错）；老 api 配新函数不受影响（新参数有默认值）。字段要靠全量重灌才会出现在 payload 里。

`functions.sql` 里的 `search_one` 设了 `plan_cache_mode = force_custom_plan`（泛型计划对热门词会选错）。

## 模糊补充（11-23，sheldon 定）
精确命中不足 5 条时（第一页、无排序、查询 2–12 个汉字），search-api 再调一次 `search_fuzzy`，补出「差一两个字」的相近名字（错别字、漏字也能搜到，如「論吾」→「論語」）；相似度＝共有字数／max(查询字数, 书名字数) ≥ 0.5，不含精确命中，不超 limit。单独事务、600ms 超时（`FUZZY_TIMEOUT_MS`），失败或函数没建都只当没有；`SEARCH_FUZZY=0` 可关。
上线：`psql -d guji -v schema=search -f sql/functions.sql`（只有 CREATE OR REPLACE，不动数据；重建时自然带上），再重启 search-api。

## 书目按作品折叠版本（2026-12，sheldon 定）
结果页「书目」页签以作品为单位，每部作品下带它的前 3 个版本（其余点开）；「全部」页签同样分组。
- 版本靠 `payload->>'work_id'` 归到作品（`indexer` 的 book 文档写 `work_id`，没有作品页的版本＝自己的 id，作为独立版本单列）；`indexes.sql` 加表达式索引 `sd_book_work`。**上线要重建索引**（全量，`--docs`），否则版本没有 work_id，各作品下都是 0 个版本。
- 函数：`catalog_versions(ids, q, n)`（一批作品→各自版本总数与前 n 个，自己命中查询的在前，其次可阅读／有影印，最后刊刻年代早→晚）、`catalog_extras(q, limit, offset, …筛选)`（版本命中而作品自己没命中的作品，接在作品结果后面）。
- search-api：`indexUid: "catalog"` 返回 `groups: [{ work, versions: { total, hits } }]`（`work` 为 null＝独立版本）、`estimatedTotalHits`＝作品数＋补进来的作品数；`indexUid: "versions"`＋`filter work_id` 取某部作品的全部版本（展开用）。作品页仍由 `search_one('work')` 出，排序、筛选、模糊补充沿用；补作品失败（超时 `CATALOG_EXTRAS_TIMEOUT_MS`，默认 800ms）只当没有。
- 版本不随筛选变化：作品过了筛选，它的版本都列出来，标签（影印／文本）各自显示。
- 本地验证：装 Postgres 16，`ingest/tests/make-fixture.mjs` 造数据后 `ingest-pg.mjs --docs` 灌入，再起 search-api 查 `catalog`。

## 已知
- 单字热门词（如「書」）叠加 `sort=era/title` 约 0.7 秒（要对全部命中排序），在 2 秒超时内；常见组合（词＋筛选、无排序）p95 < 60ms。
- 简介高亮由 search-api 在 JS 里生成（80 字窗口，`\u0001…\u0002` 标记），与 Meili 的 crop 行为近似、不逐字相同。
- `juans` 索引不迁（前端无调用）。

## 开关（边缘函数）
COS `search/switch.json`：`{"backend":"meili|pg|shadow"}`，30 秒内生效；`SEARCH_BACKEND` 环境变量可强制覆盖。
`pg` 失败当场回落 Meili；`shadow` 返回 Meili 结果，5% 抽样后台打 PG，日志一行 JSON（top1／前 5 重合度／耗时）。

## 入库（search-ingest）
```bash
cd ingest && npm ci --omit=dev
PGHOST=… PGDATABASE=guji PGUSER=search_ingest PGPASSWORD=… node ingest-pg.mjs --docs <render-docs 输出>          # 全量
PGHOST=… PGDATABASE=guji PGUSER=search_ingest PGPASSWORD=… node ingest-pg.mjs --incremental <diff-docs 输出>    # 增量
```
产物与校验和 `indexer/ingest.mjs` 完全一样（搜索机现在拉的 search-xfer 包直接复用，state 单独记在 `/opt/search-pg/state.json`）。
目录库（A11 stable/latest）上线后，只要 render-docs 的数据源换成 `read_records(resolve stable)`，这一端不用改。
