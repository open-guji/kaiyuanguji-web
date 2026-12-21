"""Pages 站点（default-pages-zone）用量日检的纯函数部分（取数在 edgeone_pages_usage.py；这里不联网，便于单测）。

背景（2026-12-21）：Pages 站点的 Makers Pro 套餐超额按小时后付费，ExaSearchBot 爬虫一天拉了约 110GB 才被发现。
旧的 edgeone_usage.py 只读数据站与旧站点，看不到 Pages 站点，所以这里单独做。两类告警：
  1. 突增：最近 24 小时请求数或出流量超过此前 6 个整 24 小时窗口中位数的 spikeFactor 倍（且超过绝对下限）；
  2. 套餐额度：本月已用与按当前速率月底预计，对照 thresholds["plan"] 的月额度（换套餐要改这份阈值）。
     请求数没有计费口径可读，且按小时统计只留几天，所以不单列；Pages 边缘函数次数实测等于请求数（比值 0.98~1.0），看边缘函数次数即可。
"""
import calendar
import statistics

BJ = 8 * 3600


def series_from_timing(resp, metric):
    """DescribeTimingL7AnalysisData 响应 → {timestamp: value}（同一时间点相加）。取不到返回 None。"""
    if not resp:
        return None
    acc, found = {}, False
    for d in resp.get("Data") or []:
        for tv in d.get("TypeValue") or []:
            if tv.get("MetricName") in (metric, None):
                found = True
                for p in tv.get("Detail") or []:
                    acc[p["Timestamp"]] = acc.get(p["Timestamp"], 0) + (p.get("Value") or 0)
    return acc if found else None


def windows_24h(hourly, now_ts, n=7):
    """把按小时的 {ts: value} 切成最近 n 个整 24 小时窗口（最近的在前），窗口以已完整的小时为界。
    返回 [(合计, 小时数据点数)]：TEO 对 Pages 站点的按小时统计只留较短时间，更早的窗口点数不足，调用方要跳过。"""
    end = now_ts - now_ts % 3600  # 当前小时未完整，不算
    out = []
    for i in range(n):
        hi = end - i * 86400
        lo = hi - 86400
        pts = [v for t, v in hourly.items() if lo <= t < hi]
        out.append((sum(pts), len(pts)))
    return out


def billing_total(resp):
    """DescribeBillingData：各数据点 Value 相加；无数据返回 None。"""
    pts = (resp or {}).get("Data") or []
    if not pts:
        return None
    return sum(p["Value"] for p in pts if isinstance(p.get("Value"), (int, float)))


def top_rows(resp, limit=5):
    items = []
    for d in (resp or {}).get("Data") or []:
        for it in d.get("DetailData") or []:
            items.append((str(it.get("Key")), it.get("Value")))
    return items[:limit]


def evaluate(data, thresholds, now_ts):
    """data: {"hourly": {"req": {ts: v}, "flux": {ts: v}} 或 None, "billing": {metric: resp}}。
    返回 {"rows": [(名, 值, 备注)], "breaches": [说明]}。取不到的项写「取不到」，不算超标。"""
    rows, breaches = [], []
    sp = thresholds["spike"]
    hourly = data.get("hourly") or {}
    for key, label, unit, floor in (("req", "请求数", 1, sp["minRequests"]), ("flux", "出流量", 1e9, sp["minFluxGB"] * 1e9)):
        h = hourly.get(key)
        if not h:
            rows.append((f"最近 24 小时{label}", "取不到", ""))
            continue
        w = windows_24h(h, now_ts)
        last = w[0][0]
        prev = [v for v, n_pts in w[1:] if n_pts >= 20]  # 点数不足的窗口（接口没保留）不参与比较
        fmt = (lambda v: f"{v / unit:.2f} GB") if key == "flux" else (lambda v: f"{int(v):,}")
        if not prev:
            rows.append((f"最近 24 小时{label}", fmt(last), "接口没有更早的按小时数据，暂无法比较突增"))
            continue
        med = statistics.median(prev)
        rows.append((f"最近 24 小时{label}", fmt(last), f"此前 {len(prev)} 个完整 24 小时：{' '.join(fmt(v) for v in prev)}（中位 {fmt(med)}）"))
        if last > floor and med > 0 and last > med * sp["factor"]:
            breaches.append(f"最近 24 小时{label} {fmt(last)}，是此前 {len(prev)} 天中位数 {fmt(med)} 的 {last / med:.1f} 倍（阈值 {sp['factor']} 倍）——查是不是爬虫")

    plan = thresholds["plan"]
    mdays = calendar.monthrange(*_ym(now_ts))[1]
    elapsed = max(_elapsed_days(now_ts), 0.5)
    bill = data.get("billing") or {}
    items = (
        ("本月出流量", billing_total(bill.get("acc_flux")), 1e9, "GB", plan["fluxGB"] * 1e9),
        ("本月边缘函数次数", billing_total(bill.get("edgefunction_request")), 1, "", plan["edgefnRequests"]),
        ("本月边缘函数 CPU 毫秒", billing_total(bill.get("edgefunction_cpu_time")), 1, "ms", plan["edgefnCpuMs"]),
    )
    for label, used, unit, suffix, quota in items:
        if used is None:
            rows.append((label, "取不到", ""))
            continue
        proj = used / elapsed * mdays
        show = (lambda v: f"{v / unit:.1f} GB") if suffix == "GB" else (lambda v: f"{int(v):,}" + (f" {suffix}" if suffix else ""))  # noqa: E731
        rows.append((label, show(used), f"月底预计 {show(proj)}；{plan['name']} 内含 {show(quota)}"))
        if max(used, proj) > quota * plan["warnRatio"]:
            breaches.append(f"{label}已 {show(used)}、月底预计 {show(proj)}，超过 {plan['name']} 内含 {show(quota)} 的 {int(plan['warnRatio'] * 100)}%")
    return {"rows": rows, "breaches": breaches}


def _ym(ts):
    import datetime as dt
    t = dt.datetime.fromtimestamp(ts + BJ, dt.timezone.utc)
    return t.year, t.month


def _elapsed_days(ts):
    import datetime as dt
    t = dt.datetime.fromtimestamp(ts + BJ, dt.timezone.utc)
    return t.day - 1 + t.hour / 24


def render_md(result, tops, errors, now_label):
    lines = [f"## Pages 站点用量（{now_label}）", "", "| 项目 | 数值 | 备注 |", "|---|---|---|"]
    for name, val, note in result["rows"]:
        lines.append(f"| {name} | {val} | {note} |")
    if result["breaches"]:
        lines += ["", "### 超阈值", *[f"- {b}" for b in result["breaches"]]]
    for title, rows in tops:
        if rows:
            lines += ["", f"### {title}", *[f"- `{k[:90]}`：{v}" for k, v in rows]]
    if errors:
        lines += ["", "### 取数失败（原因）", *[f"- {e}" for e in errors]]
    return "\n".join(lines)
