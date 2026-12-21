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
for pl in r.get('Plans', []):
    print({k: pl.get(k) for k in ('PlanType','PlanId','Area','AutoRenewal','Status','PayMode','EnabledTime','ExpiredTime')}, [(z['ZoneName'], z.get('Paused')) for z in pl.get('ZonesInfo', [])])


def day_sums(metric, fn='DescribeBillingData'):
    out = {}
    st = now - datetime.timedelta(days=10)
    for i in range(0, 10, 3):
        a_ = st + datetime.timedelta(days=i); b_ = min(now, st + datetime.timedelta(days=i + 3))
        if fn == 'DescribeBillingData':
            r = call(fn, StartTime=fmt(a_), EndTime=fmt(b_), ZoneIds=[ZONE], MetricName=metric, Interval='hour')
            for d in r.get('Data', []):
                k = d['Time'][:10]; out[k] = out.get(k, 0) + d['Value']
        else:
            r = call(fn, StartTime=fmt(a_), EndTime=fmt(b_), MetricNames=[metric], ZoneIds=[ZONE], Interval='hour')
            for d in r.get('Data', []):
                for t in d.get('TypeValue', []):
                    for p in t.get('Detail', []):
                        k = datetime.datetime.fromtimestamp(p['Timestamp'], datetime.timezone.utc).strftime('%Y-%m-%d'); out[k] = out.get(k, 0) + p['Value']
    return out

ef = day_sums('edgefunction_request'); cpu = day_sums('edgefunction_cpu_time'); fl = day_sums('acc_flux')
rq = day_sums('l7Flow_request', 'DescribeTimingL7AnalysisData')
print('\n日(UTC)  L7请求   边缘函数次数  比值   CPU_ms   平均CPUms  计费流量GB')
for k in sorted(set(ef) | set(rq)):
    e = ef.get(k, 0); q = rq.get(k, 0); c = cpu.get(k, 0)
    print(k, f"{q:>9.0f} {e:>10.0f} {e/q if q else 0:6.2f} {c:>12.0f} {c/e if e else 0:6.1f} {fl.get(k,0)/1e9:8.1f}")
