#!/usr/bin/env python3
"""临时只读：Pages 站点（default-pages-zone）的安全策略、规则引擎、加速域名、边缘函数。"""
import json, os
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models as tm, teo_client

cred = credential.Credential(os.environ["TENCENT_SECRET_ID"], os.environ["TENCENT_SECRET_KEY"])
Z = "zone-3l07bqnx3ems"
teo = teo_client.TeoClient(cred, "")


def call(name, **params):
    try:
        req = getattr(tm, name + "Request")()
        req.from_json_string(json.dumps(params))
        return json.loads(getattr(teo, name)(req).to_json_string())
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:300]}


def show(t, o, n=6000):
    print(f"\n===== {t} =====")
    print(json.dumps(o, ensure_ascii=False, indent=1, default=str)[:n])


show("安全策略 ZoneDefaultPolicy", call("DescribeSecurityPolicy", ZoneId=Z, Entity="ZoneDefaultPolicy"))
show("加速域名", call("DescribeAccelerationDomains", ZoneId=Z, Limit=50, Offset=0), 5000)
show("L7 规则", call("DescribeL7AccRules", ZoneId=Z, Limit=100, Offset=0), 6000)
show("站点设置", call("DescribeZoneSetting", ZoneId=Z), 4000)
show("边缘函数", call("DescribeFunctions", ZoneId=Z, Limit=50, Offset=0), 3000)
show("函数规则", call("DescribeFunctionRules", ZoneId=Z, Limit=50, Offset=0), 3000)
