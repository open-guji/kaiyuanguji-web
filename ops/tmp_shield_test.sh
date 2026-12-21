#!/usr/bin/env bash
H=shield-test.openguji.com
for i in $(seq 1 30); do [ -n "$(dig +short $H @8.8.8.8)" ] && break; sleep 10; done
for i in $(seq 1 20); do echo | timeout 10 openssl s_client -connect $H:443 -servername $H 2>&1 | grep -q 'Verification: OK\|Verify return code: 0' && break; sleep 15; done
echo "权威: $(dig +short $H @slope.dnspod.net | tr '\n' ' ')"
echo "公共DNS: $(dig +short $H @8.8.8.8 | tr '\n' ' ') / 114: $(dig +short $H @114.114.114.114 | tr '\n' ' ')"
echo "== TLS"; echo | timeout 15 openssl s_client -connect $H:443 -servername $H 2>&1 | grep -i "subject=\|issuer=\|Verif\|alert" | head -4
CH=$(curl -s -m 20 https://www.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
for path in /api/version /about "$CH" /item/d59f2ew0ctmo /read/d59f2ew0ctmo "/about?q=$RANDOM$RANDOM"; do
  for i in 1 2; do
    printf "%s #%s " "$path" "$i"
    curl -sS -m 30 -D /tmp/h -o /tmp/b -w 'ttfb=%{time_starttransfer} ' "https://$H$path" 2>&1 | head -2
    head -1 /tmp/h | tr -d '\r\n'; printf ' body=%s ' "$(wc -c </tmp/b)"
    grep -i "^cache-control\|^eo-cache-status\|^age" /tmp/h | tr -d '\r' | tr '\n' ' '; echo
  done
done
echo "对照 www JS 头:"; curl -sS -m 20 -D - -o /dev/null "https://www.openguji.com$CH" | tr -d '\r' | grep -i "^cache-control"
# 1797897066
# 1797897452
