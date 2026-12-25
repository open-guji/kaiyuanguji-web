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
    # 12-25：缓存层回源 COS 走全球加速要钱，看流量大的文件是哪些（字节）
    top(zid, 'l7Flow_outFlux_url', '下行流量最大的 URL（字节）')
    top(zid, 'l7Flow_outFlux_url', '回源（未命中缓存）下行流量最大的 URL（字节）', [{'Key': 'cacheType', 'Operator': 'equals', 'Value': ['miss', 'dynamic']}])
    top(zid, 'l7Flow_request_cacheType', '缓存命中类型')
    top(zid, 'l7Flow_request_ua', '完整 UA')
    top(zid, 'l7Flow_request_sip', '客户端 IP')
    top(zid, 'l7Flow_request_url', '404 的 URL', [{'Key': 'statusCode', 'Operator': 'equals', 'Value': ['404']}])


# 12-22：读者信标里 95% 的 PV 来自新加坡，按国家过滤看 UA、IP、URL（过滤键 country，取不到只打印原因）
if zid:
    for cc in ('SG',):
        flt = [{'Key': 'country', 'Operator': 'equals', 'Value': [cc]}]
        print(f'\n===== 数据区 近 24h：仅 {cc} =====')
        top(zid, 'l7Flow_request_ua', f'{cc} 完整 UA', flt)
        top(zid, 'l7Flow_request_sip', f'{cc} 客户端 IP', flt)
        top(zid, 'l7Flow_request_url', f'{cc} URL', flt, 15)
        top(zid, 'l7Flow_request_statusCode', f'{cc} 状态码', flt, 10)


# 12-24：大陆请求 24h 到 520 万（平时几十万），按国家 CN、再按 CN 里最多的浏览器 UA 细分来源
if zid:
    cn = [{'Key': 'country', 'Operator': 'equals', 'Value': ['CN']}]
    ua154 = cn + [{'Key': 'ua', 'Operator': 'equals', 'Value': ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36']}]
    for label, flt in (('CN', cn), ('CN 且 Chrome/154', ua154)):
        print(f'\n===== 数据区 近 24h：仅 {label} =====')
        top(zid, 'l7Flow_request_ua', f'{label} 完整 UA', flt, 8)
        top(zid, 'l7Flow_request_domain', f'{label} 域名', flt, 6)
        top(zid, 'l7Flow_request_url', f'{label} URL', flt, 20)
        top(zid, 'l7Flow_request_referer', f'{label} Referer', flt, 8)
        top(zid, 'l7Flow_request_province', f'{label} 省份', flt, 10)
        top(zid, 'l7Flow_request_sip', f'{label} 客户端 IP', flt, 30)
        top(zid, 'l7Flow_request_statusCode', f'{label} 状态码', flt, 6)


# 12-22：按小时看请求量规律（固定轮询 vs 跟读者流量走），SG、CN、其余各一条；再按 UA 过滤看 Chrome/158 的 IP 与 URL
def hourly(zid, title, filters=None, metric='l7Flow_request'):
    params = dict(StartTime=fmt(start), EndTime=fmt(end), MetricNames=[metric], Interval='hour', ZoneIds=[zid])
    if filters:
        params['Filters'] = filters
    r = call('DescribeTimingL7AnalysisData', **params)
    print(f'\n-- 按小时 {title}')
    if 'error' in r:
        print('  取不到：', r['error']); return
    for d in (r.get('Data') or []):
        for tv in (d.get('TypeValue') or []):
            vals = [(x.get('Timestamp'), x.get('Value')) for x in (tv.get('Detail') or [])]
            print('  ' + ' '.join(f"{datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime('%H')}:{v}" for t, v in vals))


if zid:
    print('\n===== 数据区 近 24h：按小时（UTC 小时:请求数）=====')
    hourly(zid, '全部')
    hourly(zid, 'SG', [{'Key': 'country', 'Operator': 'equals', 'Value': ['SG']}])
    hourly(zid, 'CN', [{'Key': 'country', 'Operator': 'equals', 'Value': ['CN']}])
    hourly(zid, 'US', [{'Key': 'country', 'Operator': 'equals', 'Value': ['US']}])
    ua158 = [{'Key': 'country', 'Operator': 'equals', 'Value': ['SG']}, {'Key': 'ua', 'Operator': 'equals', 'Value': ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36']}]
    hourly(zid, 'SG 且 Chrome/158', ua158)
    top(zid, 'l7Flow_request_sip', 'SG 且 Chrome/158 的 IP', ua158, 10)
    top(zid, 'l7Flow_request_url', 'SG 且 Chrome/158 的 URL', ua158, 10)
    top(zid, 'l7Flow_request_sip', 'node UA 的 IP（全部国家）', [{'Key': 'ua', 'Operator': 'equals', 'Value': ['node']}], 10)
    top(zid, 'l7Flow_request_country', 'node UA 的国家', [{'Key': 'ua', 'Operator': 'equals', 'Value': ['node']}], 5)
