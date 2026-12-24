#!/usr/bin/env python3
"""12-24 只读：取 EdgeOne 回源 IP 段（DescribeOriginProtectionInfo，openguji.com zone），给上海搜索机防火墙「只放 EdgeOne 回源」用。
需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。只打印地址段，不改任何配置。"""
import json, os
from tencentcloud.common import credential
from tencentcloud.common.exception.tencent_cloud_sdk_exception import TencentCloudSDKException
from tencentcloud.common.profile.client_profile import ClientProfile
from tencentcloud.common.profile.http_profile import HttpProfile
from tencentcloud.teo.v20220901 import models, teo_client

cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
zone = os.environ['EDGEONE_DATA_ZONE_ID']
for ep in ('teo.tencentcloudapi.com', 'teo.intl.tencentcloudapi.com'):
    cp = ClientProfile(); cp.httpProfile = HttpProfile(endpoint=ep)
    c = teo_client.TeoClient(cred, '', cp)
    req = models.DescribeOriginProtectionRequest()
    req.from_json_string(json.dumps({'ZoneIds': [zone]}))
    try:
        r = json.loads(c.DescribeOriginProtection(req).to_json_string())
    except TencentCloudSDKException as e:
        print(ep, '失败', e.code, e.message[:120]); continue
    for info in r.get('OriginProtectionInfo', []):
        cur = info.get('CurrentOriginACL') or {}
        nxt = info.get('NextOriginACL') or {}
        print('端点', ep, 'Status', info.get('Status'))
        for k, d in (('当前', cur), ('下一版', nxt)):
            ent = d.get('EntireAddresses') or {}
            print(k, 'IPv4 段数', len(ent.get('IPv4') or []), 'IPv6 段数', len(ent.get('IPv6') or []), 'Version', d.get('Version'))
            for ip in (ent.get('IPv4') or []): print('  v4', ip)
            for ip in (ent.get('IPv6') or []): print('  v6', ip)
    break
