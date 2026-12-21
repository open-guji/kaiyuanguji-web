#!/usr/bin/env bash
sleep 75
test_host() {
  H=$1
  IP=$(dig +short $H.eo.dnse5.com | head -1)
  echo "######## $H ip=$IP 公共DNS=$(dig +short $H @8.8.8.8 | tr '\n' ' ')"
  echo "-- TLS(443)"; echo | timeout 15 openssl s_client -connect $IP:443 -servername $H 2>&1 | grep -i "subject=\|issuer=\|alert\|Verif" | head -3
  CH=$(curl -s -m 20 https://www.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
  for path in /api/version /about "$CH" /item/d59f2ew0ctmo /read/d59f2ew0ctmo; do
    for i in 1 2; do
      printf "%s #%s " "$path" "$i"
      curl -sS -m 30 --resolve $H:80:$IP -D /tmp/h -o /tmp/b "http://$H$path" 2>&1 | head -2
      head -1 /tmp/h | tr -d '\r\n'; printf ' body=%s ' "$(wc -c </tmp/b)"
      grep -i "^cache-control\|^eo-cache-status\|^age" /tmp/h | tr -d '\r' | tr '\n' ' '; echo
    done
  done
  echo "-- /api/version 内容(经缓存层)"; curl -sS -m 30 --resolve $H:80:$IP "http://$H/api/version" | head -c 300; echo
  echo "-- 对照 www"; curl -sS -m 30 https://www.openguji.com/api/version | head -c 300; echo
}
test_host shield-test.kaiyuanguji.com
test_host shield-test.openguji.com
