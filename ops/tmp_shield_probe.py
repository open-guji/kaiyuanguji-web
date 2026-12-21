#!/usr/bin/env python3
"""临时只读探针：各 zone 的规则引擎与 DNS 记录。"""
import json, os
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')

def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:300]}

def strip(o):
    if isinstance(o, dict):
        d = {k: strip(v) for k, v in o.items()}
        return {k: v for k, v in d.items() if v not in (None, '', {}, [])}
    if isinstance(o, list):
        return [strip(v) for v in o]
    return o

for zid in ('zone-3l3xv2holoor', 'zone-3wfs8gj6odh7'):
    print('=== zone', zid)
    r = call('DescribeL7AccRules', ZoneId=zid, Limit=100, Offset=0)
    print('rules error:', r.get('error'))
    for x in r.get('Rules', []):
        print('--', x.get('RuleName'), x.get('Status'), x.get('RulePriority'))
        print(json.dumps(strip(x.get('Branches')), ensure_ascii=False)[:1500])
    r = call('DescribeDnsRecords', ZoneId=zid, Limit=100, Offset=0)
    print('dns:', r.get('error') or [(d.get('Name'), d.get('Type'), d.get('Content')) for d in r.get('DnsRecords', [])])
    s = call('DescribeZoneSetting', ZoneId=zid)
    print('setting Cache/MaxAge:', json.dumps(strip({k: s.get(k) for k in ('Cache', 'MaxAge', 'CacheKey', 'Https')}), ensure_ascii=False)[:600])
