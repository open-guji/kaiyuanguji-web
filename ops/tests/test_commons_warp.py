"""ops/iiif/commons_warp.py 单测：不联网。样例取自页表 96mid1ogzk/05/r004（A20 11-05 给的 0001/0002 页）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'iiif'))
import commons_warp as cw  # noqa: E402

PTS = {"t_R": [3968.9, 3246.7], "t_xr": [2266.9, 3236.0], "t_xl": [2095.8, 3234.9], "t_L": [364.3, 3224.0],
       "b_R": [3997.9, 5755.0], "b_xr": [2279.5, 5739.6], "b_xl": [2091.7, 5737.9], "b_L": [374.8, 5722.5]}
PAD = {"t": 36, "b": 36, "o": 36}
SRC = {"key": "wyg1", "kind": "commons", "name": "文淵閣四庫全書 0001冊.djvu", "commons_title": "File:文淵閣四庫全書 0001冊.djvu",
       "commons_url": "https://upload.wikimedia.org/wikipedia/commons/8/80/%E6%96%87%E6%B7%B5%E9%96%A3%E5%9B%9B%E5%BA%AB%E5%85%A8%E6%9B%B8_0001%E5%86%8A.djvu"}
RIGHT = {"seq": "0001", "w": 1824, "h": 2575, "src": "wyg1", "djvu_page": 234, "half": "右", "frame": {"pts": PTS, "pad": PAD}}
LEFT = {"seq": "0002", "w": 1853, "h": 2571, "src": "wyg1", "djvu_page": 234, "half": "左", "frame": {"pts": PTS, "pad": PAD}}


def apply(m, x, y):
    z = m[6] * x + m[7] * y + m[8]
    return (m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z


class CommonsWarp(unittest.TestCase):
    def test_homography_roundtrip(self):
        h = cw.solve_homography([(0, 0), (10, 1), (11, 12), (-1, 9)], [(0, 0), (5, 0), (5, 8), (0, 8)])
        flat = [v for r in h for v in r]
        self.assertAlmostEqual(apply(flat, 10, 1)[0], 5, 6)
        self.assertAlmostEqual(apply(flat, -1, 9)[1], 8, 6)

    def test_right_half_corners(self):
        m, (W, H) = cw.page_matrix(RIGHT, 4296, 6064)
        self.assertEqual((W, H), (1824, 2575))
        flat = [v for r in m for v in r]
        k = 3840 / 4296
        x, y = apply(flat, PTS['t_R'][0] * k, PTS['t_R'][1] * k)
        self.assertAlmostEqual(x, 1788, delta=0.5)      # 右半叶 l=0，外侧补 o 在右
        self.assertAlmostEqual(y, 36, delta=0.5)
        x, y = apply(flat, PTS['b_R'][0] * k, PTS['b_R'][1] * k)
        self.assertAlmostEqual(y, 2539, delta=0.5)

    def test_left_half_corner(self):
        m, (W, H) = cw.page_matrix(LEFT, 4296, 6064)
        self.assertEqual((W, H), (1853, 2571))
        x, y = apply([v for r in m for v in r], PTS['t_L'][0] * 3840 / 4296, PTS['t_L'][1] * 3840 / 4296)
        self.assertAlmostEqual(x, 36, delta=0.5)
        self.assertAlmostEqual(y, 36, delta=0.5)

    def test_thumb_url_and_field(self):
        u = cw.thumb_url(SRC, 234)
        self.assertTrue(u.startswith('https://upload.wikimedia.org/wikipedia/commons/thumb/8/80/'))
        self.assertTrue(u.endswith('/page234-3840px-%E6%96%87%E6%B7%B5%E9%96%A3%E5%9B%9B%E5%BA%AB%E5%85%A8%E6%9B%B8_0001%E5%86%8A.djvu.jpg'))
        c = cw.canvas_commons({'sources': [SRC]}, RIGHT)
        self.assertEqual(len(c['matrix']), 9)
        self.assertEqual((c['width'], c['height']), (3840, 5420))
        c = cw.canvas_commons({'sources': [SRC], 'rev': 4}, {**RIGHT, 'sha256': 'ab'})
        self.assertEqual((c['table_rev'], c['page_sha256']), (4, 'ab'))

    def test_skips_when_not_applicable(self):
        self.assertIsNone(cw.canvas_commons({'sources': [SRC]}, {**RIGHT, 'frame': None}))
        self.assertIsNone(cw.canvas_commons({'sources': [{**SRC, 'kind': 'ia'}]}, RIGHT))
        self.assertIsNone(cw.canvas_commons({'sources': [SRC]}, {**RIGHT, 'w': 1700}))     # 宽高对不上：不是这套版框


QTW_SRC = {'key': 's1', 'kind': 'commons', 'commons_title': 'File:CADAL01022799 欽定全唐文 序表 職名 凡例.djvu', 'commons_url': ''}
QTW_PAGE = {'seq': '0002', 'page': 1, 'sha256': 'c8', 'w': 4296, 'h': 6065, 'src': 's1:CADAL01022799_0002.tif', 'ops': []}


class Generic(unittest.TestCase):
    """全唐文 001 第 0002 页：A20 12-08 实测 Commons page2-3840px 与本站页图墨迹 IoU 0.94–0.98。"""
    def test_file_url_from_title_md5(self):
        self.assertEqual(cw.commons_file_url(QTW_SRC),
                         'https://upload.wikimedia.org/wikipedia/commons/2/24/CADAL01022799_%E6%AC%BD%E5%AE%9A%E5%85%A8%E5%94%90%E6%96%87_%E5%BA%8F%E8%A1%A8_%E8%81%B7%E5%90%8D_%E5%87%A1%E4%BE%8B.djvu')
        self.assertEqual(cw.commons_file_url({**QTW_SRC, 'commons_url': SRC['commons_url']}), SRC['commons_url'])

    def test_page_no(self):
        self.assertEqual(cw.source_page_no(QTW_PAGE), 2)
        self.assertEqual(cw.source_page_no({'src': 's1:v1_0012.tif'}), 12)
        self.assertEqual(cw.source_page_no({'src': 's1:vol01_0002.jp2'}), 2)
        self.assertIsNone(cw.source_page_no({'src': 's1'}))
        self.assertEqual(cw.source_page_no({'src': 's1', 'djvu_page': 7}), 7)

    def test_single_page_scale(self):
        c = cw.canvas_commons_generic({'sources': [QTW_SRC], 'rev': 1}, QTW_PAGE)
        self.assertTrue(c['url'].endswith('/page2-3840px-CADAL01022799_%E6%AC%BD%E5%AE%9A%E5%85%A8%E5%94%90%E6%96%87_%E5%BA%8F%E8%A1%A8_%E8%81%B7%E5%90%8D_%E5%87%A1%E4%BE%8B.djvu.jpg'))
        self.assertEqual((c['width'], c['height']), (3840, 5421))
        self.assertAlmostEqual(c['matrix'][0], 4296 / 3840)
        self.assertEqual(c['matrix'][2], 0.0)

    def test_crop_from_sidecar(self):
        entry = {'src': {'id': 's1:0243_0006.tif', 'w': 4296, 'h': 6065}, 'H': [[1, 0, 2220], [0, 1, 3084], [0, 0, 1]]}
        page = {'seq': '0006c', 'w': 1764, 'h': 2616, 'src': 's1:0243_0006.tif', 'ops': [{'crop': [2220, 3084, 1764, 2616]}]}
        c = cw.canvas_commons_generic({'sources': [{**QTW_SRC, 'commons_url': SRC['commons_url']}]}, page, entry)
        x, y = apply(c['matrix'], 2220 * 3840 / 4296, 3084 * 3840 / 4296)
        self.assertAlmostEqual(x, 0, delta=1e-6)
        self.assertAlmostEqual(y, 0, delta=1e-6)
        self.assertIn('/page6-3840px-', c['url'])

    def test_small_source_still_3840(self):
        c = cw.canvas_commons_generic({'sources': [QTW_SRC]}, {**QTW_PAGE, 'w': 1900, 'h': 2900})
        self.assertIn('-3840px-', c['url'])
        self.assertEqual(c['height'], round(2900 * 3840 / 1900))

    def test_skips(self):
        t = {'sources': [QTW_SRC]}
        self.assertIsNone(cw.canvas_commons_generic(t, {**QTW_PAGE, 'ops': [{'crop': [1, 1, 5, 5]}]}))   # 裁过、没旁车
        self.assertIsNone(cw.canvas_commons_generic({'sources': [{**QTW_SRC, 'kind': 'file'}]}, QTW_PAGE))
        self.assertIsNone(cw.canvas_commons_generic(t, {**QTW_PAGE, 'src': 's1'}))
        warped = {'src': {'id': 'sha256:ab', 'w': 4296, 'h': 6065}, 'H': [[1.01, 0, 3], [0, 1, 0], [0, 0, 1]]}
        self.assertIsNone(cw.canvas_commons_generic(t, QTW_PAGE, warped))


if __name__ == '__main__':
    unittest.main()


class PdfSource(unittest.TestCase):
    def test_pdf_page_gets_commons(self):
        table = {'rev': 1, 'sources': [{'key': 's1', 'kind': 'commons', 'commons_url': 'https://upload.wikimedia.org/wikipedia/commons/e/ee/NAJDA-303-0050_%E8%84%88%E7%B5%8C2.pdf'}]}
        page = {'seq': '0001b', 'page': 1, 'w': 1400, 'h': 2190, 'src': 's1:vol02_0001.jpg', 'sha256': 'x'}
        c = cw.canvas_commons_generic(table, page)
        self.assertTrue(c['url'].endswith('/page1-3840px-NAJDA-303-0050_%E8%84%88%E7%B5%8C2.pdf.jpg'))
        self.assertAlmostEqual(c['matrix'][0], 1400 / 3840)
