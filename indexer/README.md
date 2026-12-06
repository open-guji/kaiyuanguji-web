# kyg-indexer — 搜索文档渲染（给 Postgres 搜索机）

把 book-index（正式库）与 book-text（整理本正文）渲染成搜索文档，交给上海搜索机的 Postgres 入库程序（`search-pg/ingest/`）。
**网站部署不会更新搜索索引**，它是独立的一条链路。

> Meilisearch 2026-11-30 下线；Meili 专用的全量重建与入库脚本（`full-reindex.mjs`、`ingest.mjs`、`reindex-*.sh`）2026-12-06 删除。
> 旧说明（Meili 服务、swap 重建、settings 契约、522 排查）见本文件的历史版本 `git show e343f85:indexer/README.md`。

## 文件

| 文件 | 作用 |
|---|---|
| `render-docs.mjs` | runner 上把数据仓渲染成文档（`docs/*.jsonl.gz`）、每个索引的 `{id → 文档哈希}`（`hashes/*.json.gz`）和 `manifest.json`（overview#561） |
| `diff-docs.mjs` | 拿这一代和线上那一代的哈希比出差量（只含新增／改动的文档和要删的 id） |
| `purge-edgeone.mjs` | `purge_host api.openguji.com`（EdgeOne 国际版凭证，读 `/opt/indexer/.env`） |
| `lib/doc-builders.mjs` 等 | 文档字段的取值逻辑（部类、存佚、排序字段、繁简、墓碑、分片遍历），有单测 |
| `lib/ingest-support.mjs`、`lib/doc-diff.mjs` | 产物校验、锁、state、差量校验；`search-pg/ingest/ingest-pg.mjs` 直接 import |
| `lib/meili-ops.mjs` | Meili 时代的 `SETTINGS`（各索引可筛／可搜字段的清单，单测还用）与已无人调用的 `createMeiliOps`。**先别删**：它在 `render-docs.mjs` 的 `VERSION_FILES` 里，改它会让 `indexerVersion` 变、下一次入库被迫走全量；等下次本来就要全量时一起清 |

单测：`node --test indexer/lib/*.test.mjs`（CI 的 test.yml 里跑）。

## 草稿不入搜索（2026-10-19 用户定）

`render-docs.mjs` 只遍历正式库 `PRODUCTION_DIR`；`DRAFT_DIR` 仍可传（只记它的 commit），但不进任何索引。

## 增量更新（overview#561 二期）

1. **runner** 每次全量渲染（`render-docs.mjs`，不占搜索机），产物里带每条文档的哈希；
2. **runner** 拿搜索机 `state.json` 里记的 `renderRunId`，下载那一代的哈希，`diff-docs.mjs` 比出差量；
   不按 git diff 推算受影响的条目，直接比渲染结果，变了的一条不漏；
3. **搜索机** 入库程序（`search-pg/ingest/ingest-pg.mjs`）按差量先删后 upsert，自检全过才推进 `state.json`。

要全量的情况（`diff-docs.mjs` 退出码 7，原因码写进 `GITHUB_OUTPUT fallback=`）：没有基线（`BASE_HASHES_MISSING`）、
文档口径变了（`INDEXER_VERSION_CHANGED`，`indexerVersion` 是 `VERSION_FILES` 的哈希）、某个索引一次要变超过 30%（`CHANGE_RATIO_HIGH`）。

## 搜索页 v4 的筛选字段（overview#291 P1a）

`/api/search` 的 `filter` 参数据此放行（语法与限额见 `edge-functions/api/search.js` 文件头）：

| 字段 | 取值 | 来源 |
|---|---|---|
| `classification` | 部（一级分类）原文，如 `經部`／`史部`／`子部`／`集部`；没有的**空串**（前端当「未分類」） | Work 详情的 `classification.l1` |
| `loss_status` | `extant`／`partially_extant`／`lost`；别的或缺失为空串 | Work 的 `loss_status` |

## derive 产物（部类、版本数的来源；overview#345）

原始仓里没有 `classification`／`_edition_count`，它们只在 `book-index/build/build_derived.py` 的产物里。
渲染时要设 `BOOK_INDEX_DERIVED_DIR` 指向产物目录，且产物目录里的 `SOURCE_COMMIT` 与源仓 HEAD 一致，否则不出文档。
