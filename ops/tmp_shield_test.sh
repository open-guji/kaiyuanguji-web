#!/usr/bin/env bash
H=shield-test.kaiyuanguji.com
echo "权威 NS 解析: $(dig +short $H @ns1.teodns.com | tr '\n' ' ')"
echo "公共解析: $(dig +short $H @8.8.8.8 | tr '\n' ' ')"
IP=$(dig +short $H.eo.dnse5.com | head -1)
R="--resolve $H:443:$IP"
echo "== openssl s_client"; echo | timeout 15 openssl s_client -connect $IP:443 -servername $H 2>&1 | grep -i "subject=\|issuer=\|Verification\|alert\|error" | head -5
echo "== 对照：已知域名 data.openguji.com 同 IP"; echo | timeout 15 openssl s_client -connect $IP:443 -servername data.openguji.com 2>&1 | grep -i "subject=\|alert\|error" | head -3
echo "== curl"; curl -sSk -m 20 $R -o /dev/null -w 'code=%{http_code}\n' https://$H/about 2>&1
echo "== http (80)"; curl -sS -m 20 --resolve $H:80:$IP -D - -o /dev/null http://$H/about 2>&1 | tr -d '\r' | head -12
