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


print('== 按天（UTC）请求与流量，近 31 天 ==')
r = call('DescribeTimingL7AnalysisData', StartTime=fmt(now - datetime.timedelta(days=31)), EndTime=fmt(now),
         MetricNames=['l7Flow_request', 'l7Flow_outFlux'], ZoneIds=[ZONE], Interval='day')
if 'error' in r:
    print('取不到', r['error'])
else:
    series = {}
    for d in r.get('Data', []):
        for t in d.get('TypeValue', []):
            for p in t.get('Detail', []):
                series.setdefault(p['Timestamp'], {})[t['Key']] = p['Value']
    for ts in sorted(series):
        s = series[ts]
        print(datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime('%m-%d'),
              f"请求 {s.get('l7Flow_request',0):>10}  流量GB {s.get('l7Flow_outFlux',0)/1e9:8.2f}")

print('\n== 缓存状态（按天） ==')
r = call('DescribeTimingL7CacheData', StartTime=fmt(now - datetime.timedelta(days=31)), EndTime=fmt(now),
         MetricNames=['l7Cache_request'], ZoneIds=[ZONE], Interval='day')
if 'error' in r:
    print('取不到', r['error'])
else:
    for d in r.get('Data', []):
        for t in d.get('TypeValue', []):
            print(t.get('Key'), [(datetime.datetime.fromtimestamp(p['Timestamp'], datetime.timezone.utc).strftime('%m-%d'), p['Value']) for p in t.get('Detail', [])])

# 基线日：12-15 / 12-16（爬虫前），及 12-21 对照
for day in ('2026-12-15', '2026-12-16'):
    st = datetime.datetime.fromisoformat(day + 'T00:00:00+00:00')
    en = st + datetime.timedelta(days=1)
    print(f'\n===== {day} UTC 前几名 =====')
    for metric in ('l7Flow_request_url', 'l7Flow_request_host', 'l7Flow_request_ua_browser', 'l7Flow_request_country', 'l7Flow_request_statusCode', 'l7Flow_request_ua', 'l7Flow_request_sip', 'l7Flow_request_cacheStatus'):
        r = call('DescribeTopL7AnalysisData', StartTime=fmt(st), EndTime=fmt(en), MetricName=metric, Limit=20, ZoneIds=[ZONE])
        print(f'\n-- {metric}')
        if 'error' in r:
            print('  取不到：', r['error']); continue
        for d in r.get('Data', []):
            for it in (d.get('DetailData') or [])[:20]:
                print(f"  {str(it.get('Key')):90.90}  {it.get('Value')}")
