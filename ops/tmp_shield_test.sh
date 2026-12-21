#!/usr/bin/env bash
for d in openguji.com kaiyuanguji.com; do echo "NS $d: $(dig +short NS $d | tr '\n' ' ')"; done
for h in data.openguji.com www.openguji.com staging.openguji.com api.openguji.com shield-test.kaiyuanguji.com staging.kaiyuanguji.com www.kaiyuanguji.com kaiyuanguji.com; do echo "$h -> $(dig +short $h | tr '\n' ' ')"; done
echo "CNAME target: $(dig +short shield-test.kaiyuanguji.com.eo.dnse5.com | tr '\n' ' ')"
echo "data target: $(dig +short data.openguji.com.eo.dnse5.com | tr '\n' ' ')"
