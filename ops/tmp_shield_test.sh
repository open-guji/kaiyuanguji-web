#!/usr/bin/env bash
sleep 150
IP=43.174.246.36
for H in data.openguji.com shield-test.openguji.com; do
  echo "######## $H"
  curl -sS -m 20 --resolve $H:80:$IP -D - -o /dev/null "http://$H/latest.json?cb=$RANDOM" | tr -d '\r' | head -5
  curl -sS -m 20 --resolve $H:443:$IP -k -D - -o /dev/null "https://$H/about" 2>&1 | tr -d '\r' | head -6
done
H=shield-test.openguji.com
echo "######## 缓存测试 $H"
CH=$(curl -s -m 20 https://www.openguji.com/about | grep -o '/_next/static/chunks/main-app-[a-z0-9]*\.js' | head -1)
for path in /api/version /about "$CH" /item/d59f2ew0ctmo /read/d59f2ew0ctmo; do
  for i in 1 2; do
    printf "%s #%s " "$path" "$i"
    curl -sSk -m 30 --resolve $H:443:$IP -D /tmp/h -o /tmp/b "https://$H$path" 2>&1 | head -2
    head -1 /tmp/h | tr -d '\r\n'; printf ' body=%s ' "$(wc -c </tmp/b)"
    grep -i "^cache-control\|^eo-cache-status\|^age" /tmp/h | tr -d '\r' | tr '\n' ' '; echo
  done
done
# 1797892942
