# 书文按册暂缓表（publish-hold）

起因（GUJI-856）：book-text 里某几册内容还在等人读回，不想为此停整个 book-text 的合并。表里列出的册**这次不发**：线上保持原样，其余照发。

## 表在哪、什么格式

book-text 根目录 `publish-hold.json`，JSON 数组，每行一册：

```json
[{ "book": "988g89tszv", "vol": "09", "reason": "等 GM2 读回", "since": "2026-12-23", "until": "2026-12-30" }]
```

- `book`：书 id；`vol`：册号（文件名里 `<vol>.char.json` 的 `<vol>`）；`reason` 必填；`since` 必填（YYYY-MM-DD）；`until` 可省（预计解除日）。
- 不许有别的字段、不许重复行。**写坏了＝整趟发布停下**（不当成空表），日志里写明哪一行。表是空数组或文件不存在＝照常全发。
- 谁能改：**加行**：GM2、GM4、WYG；**删行（解除）**：只有 GM2。与合并内容放在同一个提交里改。格式校验在 book-text `scripts/local_check.py`（GM4 加）。

## 发布时怎么处理

1. 表里每行的「钉住版本」：第一次见到该行时线上 `latest.json.textCommitId`，之后沿用线上 `latest.json.heldVolumes` 记的，直到该行被删。
2. 打包前，把该册的文件（`<版本>/<册>.{char,cord,entity,norm,punct}.json`、`lineage/revisions/<册>-<hex>.tsv`）整册换回钉住提交的样子；该册在钉住提交里没有（新册）＝整册不发、目录里也不出现。同时把 `<版本>/index.json` 的章节项与 `total_chapters`、`manifest.json` 的 `chapters_total` 按旧版改写，整书目录与统计自然一致。
3. 按册整进整出：同一册要么全是旧版，要么全是新版。
4. 线上 `latest.json` 新增 `heldVolumes`（本趟实际暂缓的行与钉住提交）；`textCommitId` 照常推进，所以每小时 :07 的比对不会反复派发。
5. **解除**：行从表里删掉后，下一趟发现线上 `heldVolumes` 里有、表里没有，把这本书强制并进变动集合，整书按新内容重做（data-fast 与 data.yml 全量都一样）。
6. 超过 7 天还没解除：发布日志（Step Summary）写警告，并在本仓开一个 issue「书文暂缓超期：<书>/<册>」（已有同名未关 issue 不重复开）。
7. 入口：`ops/apply-hold.mjs`（data-fast、data.yml 与搜索渲染共用）；data-fast 的 repair_since 补发、data.yml 全量都先过它。

## 搜索索引

`indexer/render-docs.mjs` 在读 book-text 前先调 `holdView`：表非空时造一个视图目录（暂缓的书是改成旧版的真拷贝，其余全是符号链接，原目录不动），所以暂缓册读的是和线上一致的旧文本，新册不索引，旧册也不会被当成删除；解除后内容哈希变化，增量比对自动补发。表写坏了或取不到线上 latest.json＝退出码 6 整趟停下。线上 latest.json 的地址取环境变量 `HOLD_LATEST_URL`，其次 `DATA_ORIGIN`／`HOST_DATA` 加 `/latest.json`（域名不写死在脚本里）；**搜索机（Deploy）运行 render-docs 时要设其中之一**，否则表非空时会停下。

## 注意

- 暂缓的册线上仍是旧版，**字节对账**（repair_since 之后的核对）要跳过 `heldVolumes` 里的册。
- 表本身的改动算「有活」：即使别的书都没变，表与线上 `heldVolumes` 不一致也会触发一趟。
