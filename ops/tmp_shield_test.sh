#!/usr/bin/env bash
H=shield-test.openguji.com
for ns in slope.dnspod.net eucalytus.dnspod.net; do
  echo "[$ns] A/CNAME: $(dig +short $H @$ns | tr '\n' ' ') | ANY: $(dig +noall +answer $H ANY @$ns | tr '\n' ';')"
done
echo "SOA/权威状态:"; dig +noall +comments +answer $H @slope.dnspod.net | head -8
echo "对照 data: $(dig +short CNAME data.openguji.com @slope.dnspod.net)"
echo "常见写法探测:"
for n in shield-test.openguji.com.openguji.com shield-test.openguji.com.eo.dnse5.com; do echo " $n -> $(dig +short $n @slope.dnspod.net | tr '\n' ' ')"; done
# 1797896781
