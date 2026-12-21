#!/usr/bin/env bash
# 临时实验：经 shield-test 的缓存命中情况（只发 GET，打测试站）
H=shield-test.kaiyuanguji.com
CH=$(curl -s -m 20 https://staging.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
echo "chunk=$CH"
for p in /about /about /about "$CH" "$CH" /item/d59f2ew0ctmo /item/d59f2ew0ctmo /read/d59f2ew0ctmo /read/d59f2ew0ctmo /api/version /api/version /robots.txt; do
  echo "== $p"
  curl -sS -m 30 -o /dev/null -w 'code=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s size=%{size_download}\n' -D /tmp/h "https://$H$p" 2>&1
  grep -i "^eo-cache-status\|^cache-control\|^age:\|^server:\|^x-nws" /tmp/h | tr -d '\r'
done
echo "== 直连测试站对照"
curl -sS -m 30 -o /dev/null -w 'about code=%{http_code} ttfb=%{time_starttransfer}s\n' https://kyg-staging.edgeone.dev/about
echo "== 20 次 /about 命中率"
for i in $(seq 1 20); do curl -s -m 20 -o /dev/null -D - https://$H/about | tr -d '\r' | grep -i '^eo-cache-status'; done | sort | uniq -c
