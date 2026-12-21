#!/usr/bin/env bash
# 临时实验：经 shield-test 的缓存命中情况（只发 GET，打测试站）。DNS 未生效时用 --resolve 直连边缘 IP。
H=shield-test.kaiyuanguji.com
IP=$(dig +short $H.eo.dnse5.com | head -1)
echo "ip=$IP  dns=$(dig +short $H | tr '\n' ' ')"
R="--resolve $H:443:$IP"
CH=$(curl -s -m 20 https://staging.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
echo "chunk=$CH"
echo "== TLS"; curl -sS -m 20 $R -o /dev/null -w 'verify=%{ssl_verify_result} code=%{http_code}\n' https://$H/about 2>&1 | tail -2
for p in /about /about /about "$CH" "$CH" /item/d59f2ew0ctmo /item/d59f2ew0ctmo /read/d59f2ew0ctmo /read/d59f2ew0ctmo /api/version /api/version /robots.txt; do
  echo "== $p"
  curl -sSk -m 30 $R -o /dev/null -w 'code=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s size=%{size_download}\n' -D /tmp/h "https://$H$p" 2>&1
  grep -i "^eo-cache-status\|^cache-control\|^age:\|^server:" /tmp/h | tr -d '\r'
done
echo "== 直连测试站对照"
curl -sS -m 30 -o /dev/null -w 'about code=%{http_code} ttfb=%{time_starttransfer}s\n' https://kyg-staging.edgeone.dev/about
echo "== 20 次 /about 命中率"
for i in $(seq 1 20); do curl -sk -m 20 $R -o /dev/null -D - https://$H/about | tr -d '\r' | grep -i '^eo-cache-status'; done | sort | uniq -c
