#!/usr/bin/env bash
# 正式站全栈产物（nextjs/.edgeone）的上线前检查（overview#341 从 deploy.yml 的三步里抽出来）。
# 现在有三处要查同一份东西：build 的正式站构建、prod-artifact 任务构建的正式站产物、promote 时解包出来的产物，
# 判据放一处，免得三份漂移。判据本身与原来 deploy.yml 里的一样：
#   ① 构建模式：客户端 chunk 里带着数据源模式（cos／bundle）
#   ② 正式站口径：无 noindex、无角标、robots 允许收录、不读测试站数据、条目页与失效接口在云函数、带 edge-functions 与 sitemap
#   ③ 文件数闸：≤ 5000（2026-09-27 h1 数据混进产物、Pages 静默不发布的教训）
#
# 用法：ops/check-edgeone-artifact.sh <nextjs 目录> <cos|bundle> [static|proxy]
#   第三个参数（默认 static）：条目 sitemap 的方式。static＝产物里带 sitemap-index.xml（现行）；
#   proxy＝数据流程已拆出（overview#470 P1），sitemap 走路由代理，产物里不该有静态文件、云函数路由里要有 /sitemap-proxy
set -euo pipefail

N_DIR="${1:?用法：check-edgeone-artifact.sh <nextjs 目录> <cos|bundle>}"
MODE="${2:?用法：check-edgeone-artifact.sh <nextjs 目录> <cos|bundle> [static|proxy]}"
SITEMAP="${3:-static}"
case "$SITEMAP" in static|proxy) ;; *) echo "❌ 第三个参数只能是 static 或 proxy：$SITEMAP"; exit 1 ;; esac
E="$N_DIR/.edgeone"
A="$E/assets"
CF="$E/cloud-functions/ssr-node/config.json"
# 域名取自 config/hosts.json（唯一来源）
HOSTS_JSON="$(dirname "$0")/../config/hosts.json"
DATA_ORIGIN=$(node -p "require(process.argv[1]).data" "$(realpath "$HOSTS_JSON")")
SITE_ORIGIN=$(node -p "require(process.argv[1]).site" "$(realpath "$HOSTS_JSON")")

if grep -r "\"$MODE\"" "$A/_next/static/chunks/" > /dev/null 2>&1; then
  echo "✓ EdgeOne build confirmed using $MODE mode"
else
  echo "❌ EdgeOne build not using $MODE mode!"; exit 1
fi

! grep -q 'noindex' "$A/index.html" || { echo "❌ 正式站产物含 noindex meta，混入了测试站构建"; exit 1; }
! grep -q 'staging-badge' "$A/index.html" || { echo "❌ 正式站产物含测试站角标"; exit 1; }
grep -qx 'Allow: /' "$A/robots.txt" || { echo "❌ robots.txt 不是正式站口径："; cat "$A/robots.txt"; exit 1; }
! grep -rqF "${DATA_ORIGIN#https://}/staging" "$A/_next/static/chunks/" || { echo "❌ 正式站产物读的是测试站数据"; exit 1; }
grep -q '"\^/item/' "$CF" || { echo "❌ 云函数路由里没有 /item/[id]"; exit 1; }
grep -q '"\^/internal/revalidate' "$CF" || { echo "❌ 云函数路由里没有 /internal/revalidate"; exit 1; }
test -f "$E/edge-functions/config.json" || { echo "❌ 全栈产物里没有 edge-functions"; exit 1; }
# 平台层中间件触发规则不得是「全部路径」：matcher 里混进正则或 has／missing，适配器会整条退成 /:path*，
# 静态文件也进边缘函数（12-22 查明：函数次数因此≈请求数，每次约 9ms CPU）。12-23 起网站已没有 Next 中间件（nextjs/src/middleware.ssr.ts 已删，改写与跳转挪到缓存层规则与页面里，见 docs/edge-functions-exit.md）；
# 这条守卫防有人再加回中间件时 matcher 写坏
! grep -Eq '"source"[[:space:]]*:[[:space:]]*"/:path\*"' "$E/edge-functions/config.json" || { echo "❌ 边缘函数平台层有 /:path* 触发（全部路径）：网站不该有中间件；确要加，matcher 只许写字面量路径与 :param／:path*（不含正则、has、missing）"; exit 1; }
if [ "$SITEMAP" = proxy ]; then
  test ! -e "$A/sitemap-index.xml" || { echo "❌ sitemap 走路由代理，产物里不该有静态 sitemap-index.xml"; exit 1; }
  grep -Eq '"\^/sitemap(\\\\)?-proxy/' "$CF" || { echo "❌ 云函数路由里没有 /sitemap-proxy"; exit 1; }
else
  test -f "$A/sitemap-index.xml" || { echo "❌ 产物里没有 sitemap-index.xml"; exit 1; }
  grep -qF "<loc>$SITE_ORIGIN/" "$A/sitemap-index.xml" || { echo "❌ sitemap 索引里的地址不是 www"; exit 1; }
fi
echo "✓ 正式站产物：无 noindex、无角标、robots 允许收录、读正式数据、条目页与失效接口在云函数、带 edge-functions 与 sitemap"

N=$(find "$E" -type f | wc -l)
echo "EdgeOne (fullstack) bundle file count: $N"
if [ "$N" -gt 5000 ]; then
  echo "❌ 产物 $N 个文件（上限 5000）——数据目录混进来了？按目录统计："
  find "$E" -type f | awk -F/ '{print $(NF-2)"/"$(NF-1)}' | sort | uniq -c | sort -rn | head -10
  exit 1
fi
