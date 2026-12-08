"""ops/iiif/commons_manifest.py 单测：给线上 manifest 补 bim:commons。不联网。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'iiif'))
import commons_manifest as m  # noqa: E402

SRC = {'key': 's1', 'kind': 'commons', 'commons_title': 'File:A B.djvu', 'commons_url': ''}


def table(pages):
    return {'rev': 1, 'sources': [SRC], 'pages': pages}


def canvas(tail, w, h, **kw):
    return {'id': f'https://data.test/iiif/b/canvas/001/{tail}', 'width': w, 'height': h, **kw}


class Attach(unittest.TestCase):
    def test_by_page_number_when_table_renumbered(self):
        # 全唐文：页表 seq 从 0002 起，canvas 按 page 编（0001）
        t = table([{'seq': '0002', 'page': 1, 'w': 100, 'h': 200, 'src': 's1:A_0002.tif', 'ops': []},
                   {'seq': '0003', 'page': 2, 'w': 100, 'h': 200, 'src': 's1:A_0003.tif', 'ops': []}])
        man = {'metadata': [{'label': {'zh': ['頁表']}, 'value': {'zh': ['r001']}}], 'items': [canvas('0001', 100, 200), canvas('0002', 100, 200)]}
        new, st = m.attach(man, t, None)
        self.assertEqual(st['commons'], 2)
        self.assertIn('/page2-1920px-', new['items'][0]['bim:commons']['url'])
        self.assertIn('/page3-1920px-', new['items'][1]['bim:commons']['url'])
        self.assertEqual(m.manifest_rev(man), 1)

    def test_bim_leaf_and_size_mismatch(self):
        t = table([{'seq': '0006c', 'page': 1, 'w': 100, 'h': 200, 'src': 's1:A_0006.tif', 'ops': []},
                   {'seq': '0006d', 'page': 2, 'w': 100, 'h': 200, 'src': 's1:A_0006.tif', 'ops': []}])
        man = {'items': [canvas('0001', 100, 200, **{'bim:leaf': {'leaf': 6, 'part': 'c'}}), canvas('0002', 101, 200, **{'bim:leaf': {'leaf': 6, 'part': 'd'}})]}
        new, st = m.attach(man, t, None)
        self.assertEqual((st['commons'], st['size_mismatch']), (1, 1))
        self.assertNotIn('bim:commons', new['items'][1])

    def test_idempotent_and_not_commons(self):
        t = {'rev': 1, 'sources': [{**SRC, 'kind': 'file'}], 'pages': [{'seq': '0001', 'page': 1, 'w': 1, 'h': 1, 'src': 's1', 'ops': []}]}
        man = {'items': [canvas('0001', 1, 1)]}
        new, st = m.attach(man, t, None)
        self.assertEqual(new, man)
        self.assertEqual(st['not_commons'], 1)


if __name__ == '__main__':
    unittest.main()
