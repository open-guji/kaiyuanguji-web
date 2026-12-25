#!/usr/bin/env python3
"""EdgeOne 计费用量按小时导出（只读）。输出一个 JSON 文件，不打印任何密钥。

取 TEO DescribeBillingData：安全加速请求数、安全加速流量、边缘函数次数与 CPU 毫秒，按站点（流量另按计费大区）分组。
凭据同 edgeone-usage.yml（TENCENT_SECRET_ID／TENCENT_SECRET_KEY）；本机有带 TEO 只读权限的钥匙时也能直接跑。
环境变量：START、END（UTC，如 2026-12-01T00:00:00Z，缺省最近 30 天）、OUT（缺省 edgeone-hourly.json）。
费用换算与汇总在 ai-team 仓 网站架构/用量/。"""
import datetime as dt
import json
import os
import sys

# 指标名 → 分组维度。流量单价按计费大区分档，所以多取一个 region-id。
METRICS = {
    "sec_request_clean": ["zone-id"],
    "sec_flux": ["zone-id", "region-id"],
    "acc_flux": ["zone-id", "region-id"],
    "edgefunction_request": ["zone-id"],
    "edgefunction_cpu_time": ["zone-id"],
}
CHUNK_DAYS = 3


def parse(s):
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)


def fmt(d):
    return d.strftime("%Y-%m-%dT%H:%M:%SZ")


def chunks(start, end, days=CHUNK_DAYS):
    """[start, end) 切成不超过 days 天的段。"""
    s = start
    while s < end:
        e = min(s + dt.timedelta(days=days), end)
        yield s, e
        s = e


def rows_of(resp):
    """DescribeBillingData 响应 → [(时间, 值, 站点, 大区)]。"""
    out = []
    for p in (resp or {}).get("Data") or []:
        out.append((p.get("Time"), p.get("Value") or 0, p.get("ZoneId") or "", p.get("RegionId") or ""))
    return out


def main():
    from tencentcloud.common import credential
    from tencentcloud.teo.v20220901 import models, teo_client

    client = teo_client.TeoClient(credential.Credential(os.environ["TENCENT_SECRET_ID"], os.environ["TENCENT_SECRET_KEY"]), "")
    now = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    end = parse(os.environ["END"]) if os.environ.get("END") else now
    start = parse(os.environ["START"]) if os.environ.get("START") else end - dt.timedelta(days=30)
    errors = []

    def call(name, params):
        req = getattr(models, name + "Request")()
        req.from_json_string(json.dumps(params))
        return json.loads(getattr(client, name)(req).to_json_string())

    zones = {}
    try:
        for z in call("DescribeZones", {"Limit": 100}).get("Zones") or []:
            zones[z.get("ZoneId")] = z.get("ZoneName") or z.get("AliasZoneName") or ""
    except Exception as e:  # noqa: BLE001
        errors.append(f"DescribeZones：{str(e)[:200]}")

    metrics = {}
    for metric, group in METRICS.items():
        acc = {}
        for s, e in chunks(start, end):
            try:
                r = call("DescribeBillingData", {"StartTime": fmt(s), "EndTime": fmt(e), "ZoneIds": ["*"],
                                                 "MetricName": metric, "Interval": "hour", "GroupBy": group})
            except Exception as ex:  # noqa: BLE001 — 某一段取不到写进 errors，其余照取
                errors.append(f"{metric} {fmt(s)}：{str(ex)[:200]}")
                continue
            for t, v, zone, region in rows_of(r):
                acc[(t, zone, region)] = v  # 段边界重复的点按键覆盖，不会加两次
        metrics[metric] = [[t, z, r, v] for (t, z, r), v in sorted(acc.items())]
        print(f"{metric}: {len(acc)} 点，合计 {sum(acc.values()):,}")

    out = {"generated": fmt(dt.datetime.now(dt.timezone.utc)), "start": fmt(start), "end": fmt(end), "zones": zones, "metrics": metrics, "errors": errors}
    with open(os.environ.get("OUT", "edgeone-hourly.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    for e in errors[:10]:
        print("取数失败", e)
    if not any(metrics.values()):
        sys.exit("✗ 一个指标都没读到（凭据权限不够？）")


if __name__ == "__main__":
    main()
