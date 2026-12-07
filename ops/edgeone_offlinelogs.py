#!/usr/bin/env python3
"""12-07 只读：核实 EdgeOne 当前套餐能否用「离线日志」（DownloadL7Logs）。
打印：各 zone 的套餐类型；DownloadL7Logs 最近 6 小时的日志包清单（时间、大小、域名，不含下载地址）；
若有包，取第一个包的首行只打印字段名（不打印任何值）。需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID、EDGEONE_ZONE_ID。"""
import gzip, io, json, os, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
from tencentcloud.common import credential
from tencentcloud.common.exception.tencent_cloud_sdk_exception import TencentCloudSDKException
from tencentcloud.teo.v20220901 import models, teo_client

cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
clients = {'': teo_client.TeoClient(cred, ''), 'intl': None}


def call(name, **params):
    last = None
    for ep in ('teo.tencentcloudapi.com', 'teo.intl.tencentcloudapi.com'):
        from tencentcloud.common.profile.client_profile import ClientProfile
        from tencentcloud.common.profile.http_profile import HttpProfile
        cp = ClientProfile(); cp.httpProfile = HttpProfile(endpoint=ep)
        c = teo_client.TeoClient(cred, '', cp)
        req = getattr(models, name + 'Request')()
        req.from_json_string(json.dumps(params))
        try:
            return ep, json.loads(getattr(c, name)(req).to_json_string())
        except TencentCloudSDKException as e:
            last = (ep, f'{e.code}: {e.message}')
    return last[0], {'_error': last[1]}


zones = {'data(openguji.com 数据站点)': os.environ.get('EDGEONE_DATA_ZONE_ID'), 'site(kaiyuanguji.com)': os.environ.get('EDGEONE_ZONE_ID')}
for label, zid in zones.items():
    if not zid:
        continue
    print('=====', label)
    ep, r = call('DescribeZones', Filters=[{'Name': 'zone-id', 'Values': [zid]}])
    if '_error' in r:
        print('DescribeZones 失败', ep, r['_error'])
    for z in r.get('Zones', []):
        print({k: z.get(k) for k in ('ZoneName', 'Type', 'Area', 'Status', 'PlanType', 'CnameStatus') if k in z})
    ep, r = call('DescribePlans')
    print('DescribePlans：', json.dumps([{k: p.get(k) for k in ('PlanType', 'Status', 'ZoneNumber', 'ExpireTime', 'Currency') if k in p} for p in r.get('PlanInfoList', r.get('Plans', []))], ensure_ascii=False)[:800] if '_error' not in r else r['_error'])
    ep, r = call('DescribeRealtimeLogDeliveryTasks', ZoneId=zid, Limit=10, Offset=0)
    print('实时日志推送任务：', ('不可用 ' + r['_error']) if '_error' in r else f"{len(r.get('RealtimeLogDeliveryTasks', []))} 个")
    end = datetime.now(timezone.utc).replace(microsecond=0)
    start = end - timedelta(hours=72)
    ep, r = call('DownloadL7Logs', StartTime=start.strftime('%Y-%m-%dT%H:%M:%SZ'), EndTime=end.strftime('%Y-%m-%dT%H:%M:%SZ'),
                 ZoneIds=[zid], Domains=['*'], Limit=20, Offset=0)
    if '_error' in r:
        print('DownloadL7Logs 失败', ep, r['_error'])
        continue
    data = r.get('Data') or []
    print('DownloadL7Logs 可用，端点', ep, '日志包数', len(data), 'TotalCount', r.get('TotalCount'))
    for d in data[:5]:
        print({k: d.get(k) for k in d if k.lower() not in ('url',)})
    if data and data[0].get('Url'):
        try:
            raw = urllib.request.urlopen(data[0]['Url'], timeout=60).read(2_000_000)
            try:
                txt = gzip.GzipFile(fileobj=io.BytesIO(raw)).read(200000).decode('utf-8', 'replace')
            except Exception:
                txt = raw[:200000].decode('utf-8', 'replace')
            line = txt.splitlines()[0] if txt else ''
            try:
                print('首行字段名：', sorted(json.loads(line).keys()))
            except Exception:
                print('首行不是 JSON；列数/前 80 字符里的分隔：', line.count('\t'), len(line))
        except Exception as e:
            print('取首包失败', type(e).__name__, str(e)[:120])
