"""cos_rewidth：3840 宽 bim:cos 换 1600 后，应与直接按 1600 算的 bim:cos 一致。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'iiif'))
import cos_rewidth as R  # noqa: E402
import pagemeta as pm  # noqa: E402

PERSP = [[0.5, 0.01, 10], [-0.01, 0.5, 20], [1e-6, 2e-6, 1]]
I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
PUB = lambda k: 'https://d/' + k  # noqa: E731


def entry(H, w, h, sid='WYG-SKQS-0001.djvu#244'):
    return {'src': {'id': sid, 'w': w, 'h': h}, 'H': H}


def size_of_for(entries):
    """新地址 → 按 1600 实际出的图宽高（模拟 WebP 头）。"""
    table = {pm.bim_cos(e, PUB, 'bk', '05', 1600)['url']: pm.cos_size(e, 1600)[1:] for e in entries}
    return lambda u: table[u]


class Rewidth(unittest.TestCase):
    def check(self, e):
        old = pm.bim_cos(e, PUB, 'bk', '05', 3840)
        want = pm.bim_cos(e, PUB, 'bk', '05', 1600)
        man = {'items': [{'id': 'c1', 'bim:cos': old}, {'id': 'c2'}]}
        new, st = R.rewidth(man, 1600, size_of_for([e]))
        got = new['items'][0]['bim:cos']
        self.assertEqual(st, {'cos': 1, 'already': 0, 'rewidth': 1})
        self.assertEqual((got['url'], got['width'], got['height']), (want['url'], want['width'], want['height']))
        for a, b in zip(got['matrix'], want['matrix']):
            self.assertAlmostEqual(a, b, delta=1e-6 * max(1, abs(b)))
        self.assertEqual(man['items'][0]['bim:cos'], old)   # 不改入参
        again, st2 = R.rewidth(new, 1600, size_of_for([e]))
        self.assertEqual((again, st2['rewidth'], st2['already']), (new, 0, 1))

    def test_wide_source_perspective(self):
        self.check(entry(PERSP, 4296, 6064))

    def test_mid_source_was_not_scaled(self):   # 源图 2801 宽：旧图没缩（2801），新图缩到 1600
        self.check(entry(I3, 2801, 4000, 'sha256:x'))

    def test_narrow_source_unchanged_size(self):   # 源图 1200 宽：两档都不缩，只换路径
        self.check(entry(I3, 1200, 1700, 'sha256:y'))

    def test_size_mismatch_refuses(self):
        e = entry(PERSP, 4296, 6064)
        man = {'items': [{'id': 'c1', 'bim:cos': pm.bim_cos(e, PUB, 'bk', '05', 3840)}]}
        with self.assertRaises(ValueError):
            R.rewidth(man, 1600, lambda u: (1600, 3000))

    def test_webp_size(self):
        import io
        from PIL import Image
        buf = io.BytesIO()
        Image.new('1', (1600, 2258), 1).convert('L').save(buf, 'WEBP', lossless=True)
        self.assertEqual(R.webp_size(buf.getvalue()[:30]), (1600, 2258))
        with self.assertRaises(ValueError):
            R.webp_size(b'RIFF0000WEBPVP8 ' + bytes(14))


if __name__ == '__main__':
    unittest.main()
