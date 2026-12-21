#!/usr/bin/env bash
# 把一个文件放进孤儿分支 perf-data（性能监控方案 层 2 的长期留存），并推送。
#   用法：perf/push-data.sh <源文件> <分支内路径> [append]
#   不带 append：同路径覆盖（夜间历史，一天一个文件）；带 append：把源文件内容追加到该路径末尾（探针，一天一个 .jsonl）。
# 需要环境变量 GH_TOKEN（contents: write）与 GITHUB_REPOSITORY。推送冲突时 rebase 重试 3 次；失败返回非 0，由调用方决定是否忽略。
set -euo pipefail
src="$1"; dest="$2"; mode="${3:-replace}"
[ -f "$src" ] || { echo "没有 $src，跳过"; exit 0; }
src="$(realpath "$src")"
d="$(mktemp -d)"
remote="${PERF_DATA_REMOTE:-https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git}"   # PERF_DATA_REMOTE 只给本地测试用
if git ls-remote --exit-code --heads "$remote" perf-data >/dev/null 2>&1; then
  git clone --quiet --depth 1 --branch perf-data "$remote" "$d"
else
  git init --quiet "$d"; git -C "$d" checkout --quiet -b perf-data; git -C "$d" remote add origin "$remote"
  printf '# perf-data\n\n性能数据的长期留存，由 kaiyuanguji-web 的工作流写入，勿手改。\n\n- `history/<日期>.json`：夜间基准一晚一行（test.yml 的 perf-prod，字段见 perf/history.ts）\n- `probes/<日期>.jsonl`：多地探针，一次一行（probe-regions.yml，字段见 perf/probe-regions.mjs）\n' > "$d/README.md"
fi
cd "$d"
git config user.name "github-actions[bot]"; git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
for i in 1 2 3; do
  mkdir -p "$(dirname "$dest")"
  if [ "$mode" = append ]; then cat "$src" >> "$dest"; else cp "$src" "$dest"; fi
  git add -A
  git commit --quiet -m "perf data $dest" || { echo "没有变化"; exit 0; }
  if git push --quiet origin perf-data; then exit 0; fi
  # 别人先推了：丢掉本次提交、拉最新，再来一遍（append 不会重复写）
  git reset --quiet --hard HEAD~1 2>/dev/null || true
  git pull --quiet --rebase origin perf-data || true
  sleep 3
done
echo "推送 perf-data 失败" >&2; exit 1
