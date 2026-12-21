#!/usr/bin/env python3
"""临时只读探针：Pages 项目域名与各 zone 加速域名。"""
import json, os, urllib.request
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

for zid in ('zone-3l3xv2holoor', 'zone-3wfs8gj6odh7'):
    r = call('DescribeAccelerationDomains', ZoneId=zid, Limit=100, Offset=0)
    print('== zone', zid, r.get('error', ''))
    for d in r.get('AccelerationDomains', []):
        od = d.get('OriginDetail') or {}
        print(' ', d['DomainName'], d.get('DomainStatus'), d.get('OriginProtocol'), od.get('OriginType'), od.get('Origin'), 'host=', od.get('HostHeader'), 'cname=', d.get('Cname'))

tok = os.environ['EDGEONE_API_TOKEN']
def pages(action, **p):
    req = urllib.request.Request('https://pages-api.edgeone.ai/v1', data=json.dumps({'Action': action, **p}).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {tok}'})
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.load(r)
    return (d.get('Data') or {}).get('Response') or d

projs = pages('DescribePagesProjects', PageNumber=1, PageSize=50).get('Projects') or []
for pr in projs:
    print('== project', pr.get('Name'))
    for k, v in pr.items():
        if any(s in k.lower() for s in ('env', 'token', 'secret', 'key')):
            continue
        print('   ', k, '=', str(v)[:200])
