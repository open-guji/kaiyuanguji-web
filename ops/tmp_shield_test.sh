#!/usr/bin/env bash
H=shield-test.kaiyuanguji.com
IP=$(dig +short $H.eo.dnse5.com | head -1)
sleep 60
R="--resolve $H:80:$IP"
CH=$(curl -s -m 20 https://staging.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
for path in /about "$CH" /item/d59f2ew0ctmo /read/d59f2ew0ctmo; do
  echo "== $path"; curl -sS -m 30 $R -D - -o /dev/null "http://$H$path" | tr -d '\r' | grep -i "^HTTP\|^cache-control\|^eo-cache-status\|^age"
done
echo "== TLS"; echo | timeout 15 openssl s_client -connect $IP:443 -servername $H 2>&1 | grep -i "subject=\|alert" | head -3
echo "== dns: $(dig +short $H @8.8.8.8 | tr '\n' ' ')"
# 1797891815
