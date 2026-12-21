#!/usr/bin/env python3
"""Pages 站点（default-pages-zone）用量基线（只读）：按天请求／流量／缓存、基线日前几名。临时探针。"""
import json, os, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

ZONE = os.environ.get('PAGES_ZONE', 'zone-3l07bqnx3ems')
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


def series_of(r):
    out = {}
    for d in r.get('Data', []):
        for t in d.get('TypeValue', []):
            for p in t.get('Detail', []):
                out.setdefault(t.get('MetricName') or t.get('Key') or '?', {})[p['Timestamp']] = p['Value']
    return out

def by_day(metrics_fn, name, metric_names, extra=None):
    print(f'== {name}（UTC 按天，hour 粒度汇总）==')
    tot = {}
    for a in range(30, 0, -3):
        st = now - datetime.timedelta(days=a); en = min(now, now - datetime.timedelta(days=a - 3))
        r = call(metrics_fn, StartTime=fmt(st), EndTime=fmt(en), MetricNames=metric_names, ZoneIds=[ZONE], Interval='hour', **(extra or {}))
        if 'error' in r:
            print('取不到', r['error']); continue
        if not r.get('Data'):
            print('空', fmt(st), fmt(en)); continue
        if a == 3: print('结构样例', json.dumps(r)[:400])
        for k, v in series_of(r).items():
            for ts, val in v.items():
                dk = datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime('%m-%d')
                tot.setdefault(dk, {}).setdefault(k, 0)
                tot[dk][k] += val
    for dk in sorted(tot):
        print(dk, '  '.join(f"{k}={v/1e9:.2f}G" if 'lux' in k.lower() else f"{k}={v:.0f}" for k, v in tot[dk].items()))

by_day('DescribeTimingL7AnalysisData', '请求与流量', ['l7Flow_request', 'l7Flow_outFlux'])
by_day('DescribeTimingL7CacheData', '缓存请求', ['l7Cache_request'])

# 基线日：12-15 / 12-16（爬虫前），及 12-21 对照
for day in ('2026-12-10', '2026-12-13'):
    st = datetime.datetime.fromisoformat(day + 'T00:00:00+00:00')
    en = st + datetime.timedelta(days=1)
    print(f'\n===== {day} UTC 前几名 =====')
    for metric in ('l7Flow_request_url', 'l7Flow_request_country', 'l7Flow_request_ua_browser', 'l7Flow_request_sip'):
        r = call('DescribeTopL7AnalysisData', StartTime=fmt(st), EndTime=fmt(en), MetricName=metric, Limit=20, ZoneIds=[ZONE])
        print(f'\n-- {metric}')
        if 'error' in r:
            print('  取不到：', r['error']); continue
        for d in r.get('Data', []):
            for it in (d.get('DetailData') or [])[:20]:
                print(f"  {str(it.get('Key')):90.90}  {it.get('Value')}")
