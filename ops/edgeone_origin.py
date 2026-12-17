#!/usr/bin/env python3
"""12-17：数据站回源协议（EdgeOne -> COS 上海）。
起因：缓存未命中的请求约一半在 ~10.5 秒后返回 522（回源连接超时），条目页因此载入要半分钟。
用法：edgeone_origin.py show | http | https。默认 show 只读；http/https 调 ModifyAccelerationDomain 改 OriginProtocol 并读回核对。
只改数据站（加速域名里 data. 开头那个）的回源协议，不动回源地址／Host 头。需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。"""
import json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

mode = (sys.argv[1] if len(sys.argv) > 1 else 'show').lower()
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
zone = os.environ['EDGEONE_DATA_ZONE_ID']


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    return json.loads(getattr(client, name)(req).to_json_string())


def show():
    r = call('DescribeAccelerationDomains', ZoneId=zone, Limit=50, Offset=0)
    hit = [x for x in r['AccelerationDomains'] if x['DomainName'].startswith('data.')]
    if len(hit) != 1:
        sys.exit(f'✗ data. 开头的加速域名匹配到 {len(hit)} 个')
    d = hit[0]
    print({k: d.get(k) for k in ('DomainName', 'DomainStatus', 'OriginProtocol', 'HttpOriginPort', 'HttpsOriginPort')},
          'origin:', d['OriginDetail'].get('Origin'), 'host:', d['OriginDetail'].get('HostHeader'))
    show.domain = d['DomainName']
    return d


show()
if mode in ('http', 'https'):
    # 只传协议会把回源 Host 头重置成加速域名（COS 回 400），所以每次都带上原回源地址，并读回核对 Host 头
    cur = show()
    od = cur['OriginDetail']
    call('ModifyAccelerationDomain', ZoneId=zone, DomainName=show.domain, OriginProtocol=mode.upper(),
         HttpOriginPort=80, HttpsOriginPort=443,
         OriginInfo={'OriginType': od['OriginType'], 'Origin': od['Origin'], 'HostHeader': od['Origin']})
    d = show()
    if d.get('OriginProtocol') != mode.upper():
        sys.exit('✗ 读回的回源协议不符')
    print('✓ 已改为', mode.upper())
