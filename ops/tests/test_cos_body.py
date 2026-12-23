"""cos_body：主图改指 COS 黑白整页。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'iiif'))
import cos_body as B  # noqa: E402
import pagemeta as pm  # noqa: E402

PUB = lambda k: 'https://d/' + k  # noqa: E731
OLD = 'https://d/iiif/bk/05/{}/full/1200,/0/default.webp'


def canvas(seq, w, h, cos, leaf=None):
    c = {'id': f'https://d/iiif/bk/canvas/05/{seq}', 'width': w, 'height': h, 'bim:cos': cos,
         'items': [{'items': [{'motivation': 'painting', 'body': {'type': 'Choice', 'items': [
             {'id': OLD.format(seq), 'type': 'Image', 'service': [{'id': 'x', 'type': 'ImageService3'}]}]}}]}]}
    if leaf:
        c['bim:leaf'] = leaf
    return c


class Rebody(unittest.TestCase):
    def test_single_page_image(self):
        cos = pm.bim_cos_page('0002', 4296, 6065, PUB, 'bk', '05')
        man = {'items': [canvas('0002', 4296, 6065, cos), {'id': 'x', 'width': 1, 'height': 1}]}
        new, st = B.rebody(man)
        item = new['items'][0]['items'][0]['items'][0]['body']['items'][0]
        self.assertEqual(st['image'], 1)
        self.assertEqual((item['type'], item['id'], item['width']), ('Image', cos['url'], cos['width']))
        self.assertNotIn('service', item)
        self.assertEqual(new['items'][0]['bim:leaf'], {'leaf': 2, 'part': ''})
        again, st2 = B.rebody(new)
        self.assertEqual((again, st2['already']), (new, 1))

    def test_spread_region(self):
        # 整页图 4 个半叶：本页是右上那一叶（页图 1000×1500 ＝ 源图 x 2000–3000，y 0–1500）
        e = {'src': {'id': 'WYG-0001.djvu#5', 'w': 4000, 'h': 3000}, 'H': [[1, 0, 2000], [0, 1, 0], [0, 0, 1]]}
        cos = pm.bim_cos(e, PUB, 'bk', '05')      # 1600 宽：缩放 0.4
        new, st = B.rebody({'items': [canvas('0007', 1000, 1500, cos, leaf={'leaf': 3, 'part': 'b'})]})
        item = new['items'][0]['items'][0]['items'][0]['body']['items'][0]
        self.assertEqual(st['region'], 1)
        self.assertEqual(item['type'], 'SpecificResource')
        self.assertEqual(item['source']['id'], cos['url'])
        self.assertEqual(item['selector']['value'], 'xywh=800,0,400,600')
        self.assertEqual(new['items'][0]['bim:leaf'], {'leaf': 3, 'part': 'b'})   # 已有不动

    def test_dead_thumbnail_dropped(self):
        # 旧 300 宽缩略档已删：去掉 thumbnail；主图已指 srcbw 的册也要去（幂等地只剩这一处改动）；没有 thumbnail 的不动
        cos = pm.bim_cos_page('0002', 4296, 6065, PUB, 'bk', '05')
        c = canvas('0002', 4296, 6065, cos)
        c['thumbnail'] = [{'id': 'https://d/iiif/bk/05/0002/full/300,/0/default.webp', 'type': 'Image'}]
        new, st = B.rebody({'items': [c]})
        self.assertNotIn('thumbnail', new['items'][0])
        self.assertEqual(st['thumb'], 1)
        again, st2 = B.rebody(new)
        self.assertEqual((again, st2['thumb'], st2['already']), (new, 0, 1))
        # 主图早已改过、只剩死缩略图
        done = dict(new['items'][0], thumbnail=c['thumbnail'])
        fixed, st3 = B.rebody({'items': [done]})
        self.assertNotIn('thumbnail', fixed['items'][0])
        self.assertEqual((st3['thumb'], st3['already']), (1, 1))

    def test_no_cos_untouched(self):
        c = canvas('0002', 100, 100, None)
        del c['bim:cos']
        new, st = B.rebody({'items': [c]})
        self.assertEqual(new['items'][0], c)


if __name__ == '__main__':
    unittest.main()


class Builders(unittest.TestCase):
    def test_drop_old_tiers_keeps_manifest_and_srcbw(self):
        import tempfile
        import siku_zongmu_iiif as S
        keep = ['iiif/bk/05/manifest.json', 'iiif/bk/manifest.json', 'iiif/bk/05/srcbw/p0002/full/1600,/0/default.webp']
        drop = ['iiif/bk/05/0002/full/1200,/0/default.webp', 'iiif/bk/05/0002/full/300,/0/default.webp',
                'iiif/bk/05/0002/info.json', 'iiif/bk/05/wyg/0003a/full/4296,/0/default.webp']
        with tempfile.TemporaryDirectory() as d:
            for k in keep + drop:
                p = os.path.join(d, k)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                open(p, 'w').close()
            self.assertEqual(S.drop_old_tiers(d), len(drop))
            left = sorted(k for _, k in S.walk_files(d))
        self.assertEqual(left, sorted(keep))

    def test_cos_main_image(self):
        import siku_zongmu_iiif as S
        cos = pm.bim_cos_page('0002', 1200, 1800, PUB, 'bk', '05')
        new = S.cos_main_image({'items': [canvas('0002', 1200, 1800, cos)]})
        self.assertEqual(new['items'][0]['items'][0]['items'][0]['body']['items'][0]['id'], cos['url'])
