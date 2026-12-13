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


for label, zid in (('数据区（www／data／api）', os.environ.get('EDGEONE_DATA_ZONE_ID')), ('旧站区', os.environ.get('EDGEONE_ZONE_ID'))):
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


# 12-08 COS 减读写／反爬：按完整 UA、按客户端 IP 排前 30；再看 404 的 URL（数据区只有 data 域名，www 页面在 Pages，不在这里）。
# 过滤器失败只打印原因，不影响上面的输出。
def top(zid, metric, title, filters=None, limit=30):
    params = dict(StartTime=fmt(start), EndTime=fmt(end), MetricName=metric, Limit=limit, ZoneIds=[zid])
    if filters:
        params['Filters'] = filters
    r = call('DescribeTopL7AnalysisData', **params)
    print(f'\n-- {title}（{metric}{" ＋过滤" if filters else ""}）')
    if 'error' in r:
        print('  取不到：', r['error']); return
    for d in (r.get('Data') or [{}]):
        for it in (d.get('DetailData') or [])[:limit]:
            print(f"  {it.get('Key')!s:110.110}  {it.get('Value')}")


zid = os.environ.get('EDGEONE_DATA_ZONE_ID')
if zid:
    print('\n===== 数据区 近 24h：爬虫与回源细分 =====')
    top(zid, 'l7Flow_request_ua', '完整 UA')
    top(zid, 'l7Flow_request_sip', '客户端 IP')
    top(zid, 'l7Flow_request_url', '404 的 URL', [{'Key': 'statusCode', 'Operator': 'equals', 'Value': ['404']}])


# 12-13 回源失败与高频 IP 细分（COS 费用排查）：570/522 的 URL，前 4 个 IP 各自在拿什么、用什么 UA。只读。
if zid:
    print('\n===== 数据区 近 24h：回源失败与高频 IP 细分 =====')
    for code in ('570', '522', '403'):
        top(zid, 'l7Flow_request_url', f'{code} 的 URL', [{'Key': 'statusCode', 'Operator': 'equals', 'Value': [code]}], limit=15)
    r = call('DescribeTopL7AnalysisData', StartTime=fmt(start), EndTime=fmt(end), MetricName='l7Flow_request_sip', Limit=4, ZoneIds=[zid])
    ips = [it.get('Key') for d in (r.get('Data') or [{}]) for it in (d.get('DetailData') or [])][:4]
    for ip in ips:
        top(zid, 'l7Flow_request_url', f'IP {ip} 的 URL', [{'Key': 'clientIp', 'Operator': 'equals', 'Value': [ip]}], limit=8)
        top(zid, 'l7Flow_request_ua', f'IP {ip} 的 UA', [{'Key': 'clientIp', 'Operator': 'equals', 'Value': [ip]}], limit=3)
