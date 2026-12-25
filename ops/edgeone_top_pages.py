#!/usr/bin/env python3
"""Pages 站点（default-pages-zone）近 24 小时请求排行（只读）：URL、缓存状态、状态码、UA、国家、客户端 IP。
用来查边缘函数（/api/*）被谁、被哪些路径调用。需要 TENCENT_SECRET_ID／KEY。"""
import json, os, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

ZONE = os.environ.get('EDGEONE_PAGES_ZONE_ID', 'zone-3l07bqnx3ems')
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
start = end - datetime.timedelta(hours=int(os.environ.get('HOURS', '24')))
fmt = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')


def top(metric, limit=40, filters=None):
    p = dict(StartTime=fmt(start), EndTime=fmt(end), MetricName=metric, Limit=limit, ZoneIds=[ZONE])
    if filters:
        p['Filters'] = filters
    req = models.DescribeTopL7AnalysisDataRequest()
    req.from_json_string(json.dumps(p))
    print(f'\n-- {metric} {filters or ""}')
    try:
        r = json.loads(client.DescribeTopL7AnalysisData(req).to_json_string())
    except Exception as e:
        print('  取不到：', str(e)[:200]); return
    for d in r.get('Data') or []:
        for it in (d.get('DetailData') or [])[:limit]:
            print(f"  {it.get('Key')!s:100.100}  {it.get('Value')}")


for f in (None, [{'Key': 'cacheType', 'Operator': 'equals', 'Value': ['miss', 'dynamic']}]):
    top('l7Flow_request_url', 300, f)
for u in ('/api/search', '/api/fulltext', '/api/cellreview', '/api/pending'):
    top('l7Flow_request_ua_browser', 6, [{'Key': 'url', 'Operator': 'equals', 'Value': [u]}])
    top('l7Flow_request_country', 6, [{'Key': 'url', 'Operator': 'equals', 'Value': [u]}])
    top('l7Flow_request_statusCode', 6, [{'Key': 'url', 'Operator': 'equals', 'Value': [u]}])
