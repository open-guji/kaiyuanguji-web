#!/usr/bin/env python3
"""Pages 站点计费用量（只读，临时探针）：边缘函数次数／CPU 按天对照请求数；各套餐类型。"""
import json, os, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

ZONE = 'zone-3l07bqnx3ems'
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
fmt = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, minute=0, second=0)


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:300]}

print('== DescribePlans ==')
r = call('DescribePlans', Limit=20, Offset=0)
print(json.dumps(r, ensure_ascii=False)[:3000])

print('\n== DescribeZones ==')
r = call('DescribeZones', Limit=50, Offset=0)
for z in r.get('Zones', []):
    print({k: z.get(k) for k in ('ZoneId', 'ZoneName', 'Type', 'Area', 'Status', 'PlanType') if k in z})

for metric in ('edgefunction_request', 'edgefunction_cpu_time', 'acc_flux', 'acc_request', 'l7_flux', 'l7_request', 'function_request'):
    print(f'\n== BillingData {metric} (hour→按天汇总) ==')
    tot = {}
    for a in (7, 4, 1):
        st = now - datetime.timedelta(days=a)
        en = now - datetime.timedelta(days=a - 3) if a > 1 else now
        r = call('DescribeBillingData', StartTime=fmt(st), EndTime=fmt(en), ZoneIds=[ZONE], MetricName=metric, Interval='hour')
        if 'error' in r:
            print('取不到', r['error']); break
        for d in r.get('Data', []):
            for p in d.get('Detail', []) or d.get('Value', []) or []:
                ts = p.get('Timestamp'); v = p.get('Value', 0)
                if ts is None: continue
                dk = datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime('%m-%d')
                tot[dk] = tot.get(dk, 0) + v
        if a == 7: print('样例', json.dumps(r)[:300])
    for dk in sorted(tot): print(dk, tot[dk])
