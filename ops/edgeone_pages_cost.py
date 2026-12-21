#!/usr/bin/env python3
"""EdgeOne Pages 费用排查（只读，临时）：逐日、逐小时流量，按 UA／IP／URL／国家的请求数与出流量，分天。需 TENCENT_SECRET_ID／KEY。"""
import datetime as dt
import json
import os

from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models as tm, teo_client

cred = credential.Credential(os.environ["TENCENT_SECRET_ID"], os.environ["TENCENT_SECRET_KEY"])
Z = os.environ.get("PAGES_ZONE", "zone-3l07bqnx3ems")
teo = teo_client.TeoClient(cred, "")
now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
fmt = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731


def call(name, **params):
    try:
        req = getattr(tm, name + "Request")()
        req.from_json_string(json.dumps(params))
        return json.loads(getattr(teo, name)(req).to_json_string())
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:200]}


def top(metric, start, end, limit=8, w=90):
    r = call("DescribeTopL7AnalysisData", StartTime=fmt(start), EndTime=fmt(end), MetricName=metric, Limit=limit, ZoneIds=[Z])
    if "error" in r:
        print(f"  [{metric}] 错误 {r['error'][:80]}")
        return
    for d in r.get("Data") or []:
        for it in (d.get("DetailData") or [])[:limit]:
            v = it.get("Value")
            if "outFlux" in metric:
                v = f"{v/1e9:.1f}GB"
            print(f"  {str(it.get('Key'))[:w]:{w}} {v}")


# 逐小时（近 3 天）：请求、出流量
for metric in ("l7Flow_request", "l7Flow_outFlux"):
    r = call("DescribeTimingL7AnalysisData", StartTime=fmt(now - dt.timedelta(days=5)), EndTime=fmt(now), MetricNames=[metric], ZoneIds=[Z], Interval="hour")
    print(f"\n--- 逐小时 {metric}", r.get("error", ""))
    rows = []
    for d in r.get("Data") or []:
        for t in d.get("TypeValue") or []:
            for p in t.get("Detail") or []:
                rows.append((p["Timestamp"], p["Value"]))
    day = {}
    for ts, v in rows:
        k = dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%m-%d")
        day[k] = day.get(k, 0) + v
    print("  按 UTC 日合计:", {k: (round(v / 1e9, 1) if "Flux" in metric else v) for k, v in sorted(day.items())})
    print("  最近 48 小时:", [(dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%d%H"), (round(v / 1e9, 1) if "Flux" in metric else v)) for ts, v in sorted(rows)[-48:]])

# 分天：UA、IP、URL（请求数与出流量）
for i in range(5, -1, -1):
    end = (now - dt.timedelta(days=i)).replace(hour=0, minute=0, second=0)
    end = end if i else now
    start = (end - dt.timedelta(days=1)) if i else now.replace(hour=0, minute=0, second=0)
    print(f"\n######## {start:%m-%d} (UTC 日) ########")
    for m in ("l7Flow_outFlux_ua", "l7Flow_request_ua", "l7Flow_outFlux_sip", "l7Flow_outFlux_url", "l7Flow_outFlux_country"):
        print(f"-- {m}")
        top(m, start, end, 6 if "ua" in m or "sip" in m else 6, 100)
