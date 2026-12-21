"""ops/iiif/check_seq_contract.py 单测：manifest 与 cord 的 canvas seq 比对。不联网。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'iiif'))
import check_seq_contract as c  # noqa: E402


def manifest(*tails):
    return {'items': [{'id': f'https://data.test/iiif/b/canvas/01/{t}'} for t in tails]}


def cord(n):
    return {'pages': [{'page': i, 'canvas': {'seq': f'{i:04d}'}} for i in range(1, n + 1)]}


class Compare(unittest.TestCase):
    def test_ok(self):
        self.assertEqual(c.compare(manifest('0001', '0002'), cord(2))[0], 'ok')

    def test_half_leaf_even_if_cover_matches(self):
        # 康熙字典：封面 0001 相同，其余半叶编号——也是违反契约
        st, msg = c.compare(manifest('0001', '0002a', '0002b'), cord(3))
        self.assertEqual(st, 'half')
        self.assertIn('0002a', msg)

    def test_count(self):
        self.assertEqual(c.compare(manifest('0001'), cord(2))[0], 'count')

    def test_vol_variants(self):
        self.assertEqual(c.vol_variants('4'), ['4', '04'])
        self.assertEqual(c.vol_variants('010'), ['010', '10'])
        self.assertEqual(c.vol_variants('_all'), ['_all'])


if __name__ == '__main__':
    unittest.main()
