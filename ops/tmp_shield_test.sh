#!/usr/bin/env bash
H=shield-test.kaiyuanguji.com
IP=$(dig +short $H.eo.dnse5.com | head -1)
echo "ip=$IP  dns=$(dig +short $H | tr '\n' ' ')"
R="--resolve $H:443:$IP"
for path in /about /read/d59f2ew0ctmo /item/d59f2ew0ctmo; do
  for proto in --http1.1 --http2; do
    echo "== $path $proto x15"
    for i in $(seq 1 15); do
      curl -sSk -m 30 $proto $R -o /dev/null -w '%{http_code} %{size_download} ' -D /tmp/h "https://$H$path" 2>&1 | tr '\n' ' '
      grep -i '^eo-cache-status' /tmp/h | tr -d '\r\n' | sed 's/eo-cache-status: //I'; echo
    done | awk '{b=($2>0)?"body":"EMPTY"; print $1, b, $3}' | sort | uniq -c
  done
done
echo "== 响应头全文 /about"
curl -sSk -m 30 $R -D - -o /dev/null https://$H/about | tr -d '\r'
echo "== 原站 /about 响应头"
curl -sS -m 30 -D - -o /dev/null https://kyg-staging.edgeone.dev/about | tr -d '\r'
# 1797891335
# 1797891523
