#!/usr/bin/env bash
H=shield-test.kaiyuanguji.com
IP=$(dig +short $H.eo.dnse5.com | head -1)
R="--resolve $H:80:$IP"
CH=$(curl -s -m 20 https://staging.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
for path in /about "$CH" /item/d59f2ew0ctmo "/about?y=$RANDOM$RANDOM" "$CH?y=$RANDOM$RANDOM"; do
  echo "== $path"; for i in 1 2; do curl -sS -m 30 $R -D - -o /dev/null "http://$H$path" | tr -d '\r' | grep -i "^cache-control\|^eo-cache-status\|^age" | tr '\n' ' '; echo; done
done
echo "== 源站头对照"; curl -sS -m 30 -D - -o /dev/null "https://kyg-staging.edgeone.dev$CH" | tr -d '\r' | grep -i "^cache-control"
echo "== TLS"; echo | timeout 15 openssl s_client -connect $IP:443 -servername $H 2>&1 | grep -i "subject=\|alert" | head -3
# 1797891944
