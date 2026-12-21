# perf-data

性能数据的长期留存，由 kaiyuanguji-web 的工作流写入，勿手改。

- `history/<日期>.json`：夜间基准一晚一行（test.yml 的 perf-prod，字段见 perf/history.ts）
- `probes/<日期>.jsonl`：多地探针，一次一行（probe-regions.yml，字段见 perf/probe-regions.mjs）
