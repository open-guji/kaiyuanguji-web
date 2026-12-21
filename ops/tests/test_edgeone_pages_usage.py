"""ops/edgeone_pages_usage_lib.py 单测（不联网）。跑法（仓库根目录）：python3 -m unittest ops/tests/test_edgeone_pages_usage.py -v"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from edgeone_pages_usage_lib import billing_total, evaluate, series_from_timing, windows_24h  # noqa: E402

TH = {"spike": {"factor": 3, "minRequests": 300000, "minFluxGB": 10},
      "plan": {"name": "P", "fluxGB": 200, "edgefnRequests": 10_000_000, "edgefnCpuMs": 10_000_000, "warnRatio": 0.7}}
NOW = 1_766_300_000 - 1_766_300_000 % 3600 + 1800  # 某小时的半点
BJ_NOW_DAY = 15  # 仅用于月进度，不影响断言


def hourly(per_day):
    """per_day[i]：i=0 为最近一个整 24 小时，每小时平均摊。"""
    end = NOW - NOW % 3600
    out = {}
    for i, v in enumerate(per_day):
        for h in range(24):
            out[end - i * 86400 - (h + 1) * 3600] = v / 24
    return out


class WindowTests(unittest.TestCase):
    def test_windows_sum_whole_days(self):
        w = windows_24h(hourly([240, 120, 120, 120, 120, 120, 120]), NOW)
        self.assertEqual([round(x) for x, _ in w], [240, 120, 120, 120, 120, 120, 120])
        self.assertTrue(all(n == 24 for _, n in w))

    def test_series_sums_zones_and_none_when_missing(self):
        self.assertIsNone(series_from_timing({"Data": []}, "m"))
        r = {"Data": [{"TypeValue": [{"MetricName": "m", "Detail": [{"Timestamp": 1, "Value": 2}]}]},
                      {"TypeValue": [{"MetricName": "m", "Detail": [{"Timestamp": 1, "Value": 3}]}]}]}
        self.assertEqual(series_from_timing(r, "m"), {1: 5})

    def test_billing_total_none_vs_zero(self):
        self.assertIsNone(billing_total({"Data": []}))
        self.assertEqual(billing_total({"Data": [{"Value": 0}]}), 0)


class EvaluateTests(unittest.TestCase):
    def test_unreadable_is_not_a_breach(self):
        r = evaluate({"hourly": {}, "billing": {}}, TH, NOW)
        self.assertEqual(r["breaches"], [])
        self.assertTrue(all(v == "取不到" for _, v, _ in r["rows"]))

    def test_spike_requests_breach(self):
        h = {"req": hourly([2_000_000, 400_000, 400_000, 400_000, 500_000, 350_000, 400_000]), "flux": hourly([5e9] + [4e9] * 6)}
        r = evaluate({"hourly": h, "billing": {}}, TH, NOW)
        self.assertEqual(len(r["breaches"]), 1)
        self.assertIn("请求数", r["breaches"][0])

    def test_missing_history_skips_spike_check(self):
        end = NOW - NOW % 3600
        h = {"req": {end - (i + 1) * 3600: 100_000 for i in range(24)}}  # 只有最近 24 小时有数
        r = evaluate({"hourly": h, "billing": {}}, TH, NOW)
        self.assertEqual(r["breaches"], [])
        self.assertTrue(any("无法比较" in note for _, _, note in r["rows"]))

    def test_small_spike_below_floor_is_quiet(self):
        h = {"req": hourly([100_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000]), "flux": hourly([1e9] + [1e8] * 6)}
        self.assertEqual(evaluate({"hourly": h, "billing": {}}, TH, NOW)["breaches"], [])

    def test_plan_quota_projection(self):
        bill = {"acc_flux": {"Data": [{"Value": 150e9}]}}
        r = evaluate({"hourly": {}, "billing": bill}, TH, NOW)
        self.assertTrue(any("本月出流量" in b for b in r["breaches"]))


if __name__ == "__main__":
    unittest.main()
