#!/usr/bin/env python3
"""EdgeOne 近 24 小时流量前几名（只读诊断）：按 URL 的出口流量、未命中缓存（回源）的 URL 请求与流量。不打印密钥。"""
import json, os, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
fmt = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:200]}


def top(zid, metric, title, hours, filters=None, limit=20):
    params = dict(StartTime=fmt(end - datetime.timedelta(hours=hours)), EndTime=fmt(end), MetricName=metric, Limit=limit, ZoneIds=[zid])
    if filters:
        params['Filters'] = filters
    r = call('DescribeTopL7AnalysisData', **params)
    print(f'\n-- {title}（{metric} {hours}h{" 过滤=" + json.dumps(filters) if filters else ""}）')
    if 'error' in r:
        print('  取不到：', r['error']); return
    for d in (r.get('Data') or [{}]):
        for it in (d.get('DetailData') or [])[:limit]:
            print(f"  {it.get('Key')!s:90.90}  {it.get('Value')}")


zid = os.environ.get('EDGEONE_DATA_ZONE_ID')
print('===== 数据区 =====')
for h in (24, 8):
    for m in ('l7Flow_outFlux_url', 'l7Flow_flux_url', 'l7Flow_outFlux_cacheStatus', 'l7Flow_request_cacheStatus'):
        top(zid, m, '出口流量/缓存状态', h)
    for f in ('miss', 'MISS'):
        top(zid, 'l7Flow_request_url', '未命中缓存的 URL 请求数', h, [{'Key': 'cacheType', 'Operator': 'equals', 'Value': [f]}])
        top(zid, 'l7Flow_outFlux_url', '未命中缓存的 URL 流量', h, [{'Key': 'cacheType', 'Operator': 'equals', 'Value': [f]}])
