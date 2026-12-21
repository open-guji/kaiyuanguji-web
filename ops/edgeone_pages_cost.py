#!/usr/bin/env python3
"""EdgeOne Pages（default-pages-zone）费用排查，只读：站点列表、近 30 天逐日请求与流量、前几名 URL/域名/国家/UA/状态码、账单明细。
需 TENCENT_SECRET_ID／KEY。不打印密钥。"""
import datetime as dt
import json
import os

from tencentcloud.common import credential

cred = credential.Credential(os.environ["TENCENT_SECRET_ID"], os.environ["TENCENT_SECRET_KEY"])
PAGES_ZONE = os.environ.get("PAGES_ZONE", "zone-3l07bqnx3ems")
now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
fmt = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731


def call(client, models, name, **params):
    try:
        req = getattr(models, name + "Request")()
        req.from_json_string(json.dumps(params))
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:300]}


def show(title, obj, limit=6000):
    print(f"\n===== {title} =====")
    print(json.dumps(obj, ensure_ascii=False, indent=1, default=str)[:limit])


from tencentcloud.teo.v20220901 import models as tm, teo_client  # noqa: E402

teo = teo_client.TeoClient(cred, "")
z = call(teo, tm, "DescribeZones", Limit=100, Offset=0)
show("站点列表", [{k: x.get(k) for k in ("ZoneId", "ZoneName", "Type", "Area", "Status", "PlanId")} for x in (z.get("Zones") or [])] or z)
zone_info = [x for x in (z.get("Zones") or []) if x.get("ZoneId") == PAGES_ZONE]
show("Pages 站点详情", zone_info, 3000)

# 逐日：请求、出流量
for metric in ("l7Flow_request", "l7Flow_outFlux", "l7Flow_inFlux"):
    r = call(teo, tm, "DescribeTimingL7AnalysisData", StartTime=fmt(now - dt.timedelta(days=30)), EndTime=fmt(now),
             MetricNames=[metric], ZoneIds=[PAGES_ZONE], Interval="day")
    print(f"\n--- 逐日 {metric}" + (f" 错误: {r['error']}" if "error" in r else ""))
    print(json.dumps(r, ensure_ascii=False, default=str)[:2500])

# 前几名（近 7 天，Top 接口失败则退 24h）
for metric in ("l7Flow_request_host", "l7Flow_request_url", "l7Flow_flux_url", "l7Flow_flux_host", "l7Flow_request_country",
               "l7Flow_request_statusCode", "l7Flow_request_ua_device", "l7Flow_request_ua_browser", "l7Flow_request_ua",
               "l7Flow_flux_country", "l7Flow_request_cacheStatus", "l7Flow_request_sip"):
    for days in (7, 1):
        r = call(teo, tm, "DescribeTopL7AnalysisData", StartTime=fmt(now - dt.timedelta(days=days)), EndTime=fmt(now),
                 MetricName=metric, Limit=15, ZoneIds=[PAGES_ZONE])
        if "error" not in r:
            break
    print(f"\n-- Top {metric}（近 {days} 天）" + (f" 错误: {r['error']}" if "error" in r else ""))
    for d in r.get("Data") or []:
        for it in (d.get("DetailData") or [])[:15]:
            print(f"  {str(it.get('Key'))[:170]:170}  {it.get('Value')}")

# 计费用量（指标名试探）
for metric in ("acc_flux", "smt_flux", "l7_flux", "edgefunction_request", "edgefunction_cpu_time", "edgefunction_flux", "l7_request", "smt_request"):
    r = call(teo, tm, "DescribeBillingData", StartTime=fmt(now - dt.timedelta(days=10)), EndTime=fmt(now), ZoneIds=[PAGES_ZONE],
             MetricName=metric, Interval="day")
    print(f"\n-- Billing {metric}: ", r.get("error") or json.dumps(r, ensure_ascii=False, default=str)[:1500])

# 账单明细
try:
    from tencentcloud.billing.v20180709 import billing_client, models as bm
    bc = billing_client.BillingClient(cred, "")
    month = now.strftime("%Y-%m")
    r = call(bc, bm, "DescribeBillResourceSummary", Month=month, Offset=0, Limit=100)
    show(f"资源汇总 {month}", r, 20000)
    r = call(bc, bm, "DescribeBillSummaryByProduct", BeginTime=(now - dt.timedelta(days=30)).strftime("%Y-%m-%d 00:00:00"), EndTime=now.strftime("%Y-%m-%d 23:59:59"))
    show("按产品汇总", r, 8000)
    r = call(bc, bm, "DescribeBillDetail", Month=month, Offset=0, Limit=100, NeedRecordNum=1)
    show("账单明细", r, 30000)
except Exception as e:  # noqa: BLE001
    print("账单 SDK 失败", e)

for label, flt in (("Linux Chrome/156", "Chrome/156.0.0.0"),):
    for metric in ("l7Flow_request_sip", "l7Flow_request_url", "l7Flow_request_country"):
        r = call(teo, tm, "DescribeTopL7AnalysisData", StartTime=fmt(now - dt.timedelta(days=7)), EndTime=fmt(now), MetricName=metric,
                 Limit=12, ZoneIds=[PAGES_ZONE], Filters=[{"Key": "ua", "Operator": "include", "Value": [flt]}])
        print(f"\n-- Top {metric} 过滤 ua 含 {flt}" + (f" 错误: {r['error']}" if "error" in r else ""))
        for d in r.get("Data") or []:
            for it in (d.get("DetailData") or [])[:12]:
                print(f"  {str(it.get('Key'))[:100]:100}  {it.get('Value')}")
