#!/usr/bin/env python3
"""只读：导出数据站点（EDGEONE_DATA_ZONE_ID）的回源相关配置。"""
import json, os
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
zone = os.environ['EDGEONE_DATA_ZONE_ID']
def call(name, **p):
    try:
        req = getattr(models, name + 'Request')(); req.from_json_string(json.dumps(p))
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:300]}
for n, p in [('DescribeZones', {'Filters': [{'Name': 'zone-id', 'Values': [zone]}]}),
             ('DescribeAccelerationDomains', {'ZoneId': zone, 'Limit': 100, 'Offset': 0}),
             ('DescribeZoneSetting', {'ZoneId': zone}),
             ('DescribeL7AccRules', {'ZoneId': zone, 'Limit': 100, 'Offset': 0})]:
    print('=====', n); print(json.dumps(call(n, **p), ensure_ascii=False, indent=1)[:9000])
