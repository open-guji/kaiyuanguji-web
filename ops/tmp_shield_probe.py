#!/usr/bin/env python3
"""临时只读探针：DNSPod 权限；Pages 自定义域名相关接口名。"""
import json, os, urllib.request
from tencentcloud.common import credential

cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
try:
    from tencentcloud.dnspod.v20210323 import dnspod_client, models
    c = dnspod_client.DnspodClient(cred, '')
    r = models.DescribeDomainListRequest(); r.Limit = 50
    out = json.loads(c.DescribeDomainList(r).to_json_string())
    print('DNSPod 域名:', [(d['Name'], d.get('Status')) for d in out.get('DomainList', [])])
    for d in out.get('DomainList', []):
        if d['Name'] == 'openguji.com':
            rr = models.DescribeRecordListRequest(); rr.Domain = 'openguji.com'; rr.Limit = 300
            recs = json.loads(c.DescribeRecordList(rr).to_json_string()).get('RecordList', [])
            print('openguji.com 记录:', [(x['Name'], x['Type'], x['Value']) for x in recs])
except Exception as e:
    print('DNSPod 取不到:', str(e)[:300])

tok = os.environ['EDGEONE_API_TOKEN']
def pages(action, **p):
    req = urllib.request.Request('https://pages-api.edgeone.ai/v1', data=json.dumps({'Action': action, **p}).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {tok}'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            d = json.load(r)
    except Exception as e:
        return {'http_error': str(e)[:200]}
    return (d.get('Data') or {}).get('Response') or d

PID = 'makers-2i89rkxrpprd'
for a in ('DescribePagesProjectCustomDomains', 'DescribePagesCustomDomains', 'DescribePagesDomains', 'DescribePagesProjectDomains', 'DescribePagesProject'):
    r = pages(a, ProjectId=PID)
    s = json.dumps(r, ensure_ascii=False)
    print(a, '->', s[:600] if 'env' not in a.lower() else s[:100])
