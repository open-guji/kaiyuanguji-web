#!/usr/bin/env bash
sleep 100
IP=43.174.246.36; H=shield-test.openguji.com
CH=$(curl -s -m 20 https://www.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
for path in /about "$CH" /item/d59f2ew0ctmo /read/d59f2ew0ctmo "/about?q=$RANDOM$RANDOM"; do
  for i in 1 2; do
    printf "%s #%s " "$path" "$i"
    curl -sS -m 30 --resolve $H:80:$IP -D /tmp/h -o /tmp/b "http://$H$path" 2>&1 | head -2
    head -1 /tmp/h | tr -d '\r\n'; printf ' body=%s ' "$(wc -c </tmp/b)"
    grep -i "^cache-control\|^eo-cache-status\|^age" /tmp/h | tr -d '\r' | tr '\n' ' '; echo
  done
done
echo "对照 www 的头:"; curl -sS -m 20 -D - -o /dev/null "https://www.openguji.com$CH" | tr -d '\r' | grep -i "^cache-control"
# 1797893151
# 1797893232
# 1797893436
