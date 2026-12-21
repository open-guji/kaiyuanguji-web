#!/usr/bin/env python3
"""Pages 站点（default-pages-zone）用量日检：只读。突增与套餐额度判定在 edgeone_pages_usage_lib.py（纯函数，有单测）。

读 TEO API（凭据同 edgeone-usage.yml）：按小时 L7 请求与出流量（近 8 天）、本月计费用量（出流量、边缘函数次数与 CPU）、
本月请求数、最近 24 小时请求与出流量前几名的 UA／客户端 IP／国家（突增时一眼看出是谁）。
输出 Markdown 到 stdout 与 $OUT_MD；超阈值项另写到 $OUT_BREACH（每行一条，空文件＝没有超标）。
站点 ID 取 $EDGEONE_PAGES_ZONE_ID，缺省为 default-pages-zone（不是机密）。阈值在 ops/edgeone-pages-usage-thresholds.json。"""
import datetime as dt
import json
import os
import sys

from edgeone_pages_usage_lib import evaluate, render_md, series_from_timing, top_rows

HERE = os.path.dirname(os.path.abspath(__file__))
ZONE = os.environ.get("EDGEONE_PAGES_ZONE_ID", "zone-3l07bqnx3ems")


def main():
    from tencentcloud.common import credential
    from tencentcloud.teo.v20220901 import models, teo_client

    client = teo_client.TeoClient(credential.Credential(os.environ["TENCENT_SECRET_ID"], os.environ["TENCENT_SECRET_KEY"]), "")
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    fmt = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    errors = []

    def call(name, label, **params):
        try:
            req = getattr(models, name + "Request")()
            req.from_json_string(json.dumps(params))
            return json.loads(getattr(client, name)(req).to_json_string())
        except Exception as e:  # noqa: BLE001 — 取数失败写「取不到」，不让整个检查失败
            errors.append(f"{label}：{type(e).__name__}: {str(e)[:200]}")
            return None

    def hourly(metric, start):
        """按小时取数；接口对 Pages 站点的 Interval=day 返回空，hour 可用。跨度分 7 天一段。"""
        acc, ok = {}, False
        s = start
        while s < now:
            e = min(s + dt.timedelta(days=7), now)
            r = call("DescribeTimingL7AnalysisData", f"L7 {metric}", StartTime=fmt(s), EndTime=fmt(e), MetricNames=[metric], ZoneIds=[ZONE], Interval="hour")
            got = series_from_timing(r, metric) if r else None
            print(f"[debug] {metric} {s:%m-%d %H}~{e:%m-%d %H} 点数 {len(got) if got else got} 范围 {(min(got), max(got)) if got else None} 原始 {json.dumps(r)[:200] if r else r}", file=sys.stderr)
            if got is not None:
                ok = True
                acc.update(got)
            s = e
        return acc if ok else None

    bj_month_start = (now + dt.timedelta(hours=8)).replace(day=1, hour=0, minute=0, second=0) - dt.timedelta(hours=8)
    data = {"hourly": {}, "billing": {}, "top": {}}
    data["hourly"]["req"] = hourly("l7Flow_request", now - dt.timedelta(days=8))
    data["hourly"]["flux"] = hourly("l7Flow_outFlux", now - dt.timedelta(days=8))
    month_req = hourly("l7Flow_request", bj_month_start)
    data["month_req"] = sum(month_req.values()) if month_req else None
    for metric in ("acc_flux", "edgefunction_request", "edgefunction_cpu_time"):
        data["billing"][metric] = call("DescribeBillingData", f"计费 {metric}", StartTime=fmt(bj_month_start), EndTime=fmt(now), ZoneIds=[ZONE], MetricName=metric, Interval="day")

    tops = []
    for title, metric in (("最近 24 小时请求数前几名 UA", "l7Flow_request_ua"), ("最近 24 小时请求数前几名客户端 IP", "l7Flow_request_sip"),
                          ("最近 24 小时出流量前几名 URL", "l7Flow_outFlux_url"), ("最近 24 小时请求数前几名国家", "l7Flow_request_country")):
        r = call("DescribeTopL7AnalysisData", f"Top {metric}", StartTime=fmt(now - dt.timedelta(hours=24)), EndTime=fmt(now), MetricName=metric, Limit=6, ZoneIds=[ZONE])
        rows = top_rows(r, 6)
        if "outFlux" in metric:
            rows = [(k, f"{v / 1e9:.2f} GB") for k, v in rows]
        tops.append((title, rows))

    with open(os.path.join(HERE, "edgeone-pages-usage-thresholds.json"), encoding="utf-8") as f:
        thresholds = json.load(f)
    result = evaluate(data, thresholds, int(now.timestamp()))
    md = render_md(result, tops, errors, now.strftime("%Y-%m-%d %H:%M UTC"))
    print(md)
    for var, content in (("OUT_MD", md), ("OUT_BREACH", "\n".join(result["breaches"]))):
        path = os.environ.get(var)
        if path:
            with open(path, "w", encoding="utf-8") as f:
                f.write(content + ("\n" if content else ""))
    if not data["hourly"]["req"] and not any(data["billing"].values()):
        sys.exit("✗ 请求和计费数据一个都没读到（凭据权限不够？）——见上面的「取数失败」原因")


if __name__ == "__main__":
    main()
