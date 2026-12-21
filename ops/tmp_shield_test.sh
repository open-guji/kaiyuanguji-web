#!/usr/bin/env bash
# 经 80 端口测（TLS 证书还在部署）：缓存命中、/read 行为、缓存头
H=shield-test.kaiyuanguji.com
IP=$(dig +short $H.eo.dnse5.com | head -1)
R="--resolve $H:80:$IP"
CH=$(curl -s -m 20 https://staging.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
for path in /about "$CH" /item/d59f2ew0ctmo /read/d59f2ew0ctmo /api/version /robots.txt "/about?x=$RANDOM$RANDOM"; do
  echo "== $path"
  for i in 1 2 3 4 5 6; do
    curl -sS -m 30 $R -o /tmp/b -w '%{http_code} body=%{size_download} ttfb=%{time_starttransfer} ' -D /tmp/h "http://$H$path" 2>&1 | tr '\n' ' '
    grep -i '^eo-cache-status\|^age:\|^cache-control' /tmp/h | tr -d '\r' | tr '\n' ' '; echo
  done
done
echo "== 直连测试站 /read 对照"
for i in 1 2 3; do curl -sS -m 30 -o /tmp/b -w '%{http_code} body=%{size_download} ttfb=%{time_starttransfer}\n' https://kyg-staging.edgeone.dev/read/d59f2ew0ctmo 2>&1; done
echo "== /read 响应头（经 shield）"
curl -sS -m 30 $R -D - -o /dev/null http://$H/read/d59f2ew0ctmo | tr -d '\r'
echo "== /read 响应头（直连）"
curl -sS -m 30 -D - -o /dev/null https://kyg-staging.edgeone.dev/read/d59f2ew0ctmo | tr -d '\r'
# 1797891724
