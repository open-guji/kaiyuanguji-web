#!/usr/bin/env python3
"""EdgeOne 近 24 小时请求前几名（只读）：按 URL、域名、状态码、浏览器／设备、国家。用来定位云函数用量大头。
需要 TENCENT_SECRET_ID／KEY、EDGEONE_ZONE_ID、EDGEONE_DATA_ZONE_ID。不打印任何密钥。"""
import json, os, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
start = end - datetime.timedelta(hours=24)
fmt = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:200]}


for label, zid in (('openguji.com 区（www／data／api）', os.environ.get('EDGEONE_DATA_ZONE_ID')), ('kaiyuanguji.com 区', os.environ.get('EDGEONE_ZONE_ID'))):
    if not zid:
        continue
    print(f'\n===== {label} 近 24h =====')
    for metric, title in (('l7Flow_request_url', 'URL 请求数'), ('l7Flow_request_host', '域名请求数'), ('l7Flow_request_statusCode', '状态码'),
                          ('l7Flow_request_ua_browser', '浏览器'), ('l7Flow_request_ua_device', '设备'), ('l7Flow_request_country', '国家')):
        r = call('DescribeTopL7AnalysisData', StartTime=fmt(start), EndTime=fmt(end), MetricName=metric, Limit=15, ZoneIds=[zid])
        print(f'\n-- {title}（{metric}）')
        if 'error' in r:
            print('  取不到：', r['error']); continue
        data = (r.get('Data') or [{}])
        for d in data:
            for it in (d.get('DetailData') or [])[:15]:
                print(f"  {it.get('Key')!s:70.70}  {it.get('Value')}")
