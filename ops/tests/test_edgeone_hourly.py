import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from edgeone_hourly import chunks, fmt, parse, rows_of  # noqa: E402


class HourlyTest(unittest.TestCase):
    def test_chunks_cover_range_without_gap(self):
        got = [(fmt(a), fmt(b)) for a, b in chunks(parse("2026-12-01T00:00:00Z"), parse("2026-12-08T05:00:00Z"))]
        self.assertEqual(got[0][0], "2026-12-01T00:00:00Z")
        self.assertEqual(got[-1][1], "2026-12-08T05:00:00Z")
        self.assertTrue(all(got[i][1] == got[i + 1][0] for i in range(len(got) - 1)))
        self.assertEqual(len(got), 3)

    def test_rows_of_missing_fields(self):
        self.assertEqual(rows_of(None), [])
        self.assertEqual(rows_of({"Data": [{"Time": "t", "Value": None, "ZoneId": "z"}]}), [("t", 0, "z", "")])


if __name__ == "__main__":
    unittest.main()
