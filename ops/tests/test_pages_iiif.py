"""ops/iiif/pages_iiif.py 单测：别的书（非四庫總目）从 cv 页表出书影。不联网、不碰 COS。"""
import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'iiif'))

try:
    from PIL import Image
    import pages_iiif as m
    import siku_zongmu_iiif as s
except ImportError:  # 没装 Pillow 时整组跳过
    m = None


@unittest.skipIf(m is None, 'Pillow 未安装')
class PagesIiif(unittest.TestCase):
    def setUp(self):
        self._book = s.BOOK_ID

    def tearDown(self):
        s.BOOK_ID = self._book

    def test_books_registry(self):
        books = m.load_books()
        self.assertNotIn('96mid1ogzk', books)        # 四庫總目走 siku_zongmu_iiif.py
        for bid, meta in books.items():
            self.assertRegex(bid, r'^[0-9a-z]{10}$')
            self.assertTrue(meta['title'] and meta['source'] and meta['vols'])
            self.assertTrue(all(len(v) in (2, 3) and v.isdigit() for v in meta['vols']))
            self.assertEqual(len({len(v) for v in meta['vols']}), 1)   # 一部书的册号位数一致

    def test_books_auto_from_book_text(self):
        """自做书从 book-text 自动补：手写优先、册号位数照手写、新书自动出条目"""
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            def put(bid, chapters, orig=True):
                p = os.path.join(d, 'Book', bid[0], bid[1], bid[2], bid)
                os.makedirs(os.path.join(p, 'default'))
                v = {'key': 'default', 'source_name': '開源古籍CV整理（某本）'}
                if orig:
                    v['is_original'] = True
                json.dump({'id': bid, 'versions': [v]}, open(os.path.join(p, 'manifest.json'), 'w'))
                json.dump({'chapters': chapters}, open(os.path.join(p, 'default', 'index.json'), 'w'))
            put('995ejelvk0', [{'n': 1, 'file': '001', 'title': '不该覆盖手写'}])
            put('zzzzzzzzzz', [{'n': 1, 'file': '001', 'title': '卷一'}])
            put('yyyyyyyyyy', [{'n': 1, 'file': '001', 'title': 'x'}], orig=False)
            base = m.load_books()
            books = m.load_books(book_text=d)
        self.assertEqual(books['995ejelvk0'], base['995ejelvk0'])                  # 手写的不动（含 3 位册号）
        self.assertEqual(books['zzzzzzzzzz']['vols'], {'01': {'juan': '卷一'}})   # 新书自动出
        self.assertEqual(books['zzzzzzzzzz']['title'], '某本')
        self.assertNotIn('yyyyyyyyyy', books)                                      # 不是自做书

    def test_slice_and_manifest_from_table(self):
        s.BOOK_ID = '988g7gsqhd'
        meta = m.load_books()['988g7gsqhd']
        im = Image.new('L', (1600, 1300), 200)
        b = io.BytesIO()
        im.save(b, 'PNG')
        data = b.getvalue()
        sha = __import__('hashlib').sha256(data).hexdigest()
        table = {'rev': 1, 'book_id': '988g7gsqhd',
                 'pages': [{'seq': '0001', 'page': 1, 'sha256': sha, 'ops': []},
                           {'seq': '0002', 'page': 2, 'sha256': sha, 'ops': []}]}
        with tempfile.TemporaryDirectory() as d:
            cache, out = os.path.join(d, 'cache'), os.path.join(d, 'out')
            p = s.page_path(cache, sha)
            os.makedirs(os.path.dirname(p))
            with open(p, 'wb') as f:
                f.write(data)
            r = s.slice_volume('01', {'ia': None}, {}, out, cache, jobs=1, table=table)
            self.assertTrue(os.path.exists(os.path.join(out, 'iiif/988g7gsqhd/01/0002/full/1200,/0/default.webp')))
            r['canvases'][0]['bim_cos'] = {'url': 'u', 'matrix': [1, 0, 0, 0, 1, 0, 0, 0, 1]}
            man = m.build_manifest(meta, '01', r['canvases'], table)
            self.assertEqual(man['items'][0]['bim:cos']['url'], 'u')
            self.assertNotIn('bim:cos', man['items'][1])
            self.assertEqual(s.sample_sheet(out, {'volumes': {'01': r}}, n=1)[0][:5], 'vol01')
        self.assertTrue(man['id'].endswith('/iiif/988g7gsqhd/01/manifest.json'))
        self.assertEqual(len(man['items']), 2)
        body = man['items'][1]['items'][0]['items'][0]['body']['items']
        self.assertEqual(len(body), 1)                # 只有本站图源
        self.assertRegex(body[0]['id'], r'/iiif/988g7gsqhd/01/0002/full/1200,/0/default\.webp$')
        self.assertTrue(man['items'][0]['id'].endswith('/iiif/988g7gsqhd/canvas/01/0001'))
        coll = m.build_collection(meta, {'01'})
        self.assertEqual(coll['items'][0]['id'], man['id'])

    def test_match_cord_revs(self):
        """书文某页图与底版不同：取与书文同图的最高一版；谁都对不上的页记 none；暂存版不算。"""
        import json as _j
        tabs = {1: {'rev': 1, 'pages': [{'page': 1, 'sha256': 'a'}, {'page': 2, 'sha256': 'b'}, {'page': 3, 'sha256': 'c'}]},
                2: {'rev': 2, 'pages': [{'page': 1, 'sha256': 'a'}, {'page': 2, 'sha256': 'b2'}, {'page': 3, 'sha256': 'c2'}]},
                3: {'rev': 3, 'status': 'staged', 'pages': [{'page': 1, 'sha256': 'a'}, {'page': 2, 'sha256': 'b'}, {'page': 3, 'sha256': 'c3'}]}}
        cord = {'pages': [{'page': 1, 'image': {'sha256': 'a'}}, {'page': 2, 'image': {'sha256': 'b'}}, {'page': 3, 'image': {'sha256': 'zz'}}]}

        class FakeS:
            PUBLIC_BASE = 'x'

            @staticmethod
            def http_get(url):
                if url.split('?')[0].endswith('index.json'):
                    return (_j.dumps({'chapters': [{'n': 1, 'cord_file': '01.cord.json'}]}).encode(),)
                return (_j.dumps(cord).encode(),)

            @staticmethod
            def load_page_table(vol, rev=None):
                return tabs.get(rev)
        r = m.match_cord_revs('b', '01', tabs[2], FakeS)   # 底版 r2：第 2 页书文是 b（r1 的图）
        self.assertEqual(r, {'pick': {2: 1}, 'none': [3]})

    def test_three_digit_vol_and_seq_by_page(self):
        # 全唐文：册号 3 位、页表 seq 从 0002 起且有跳号 → 书影目录用 '005'，canvas 页序按 page 编，与 cord 对上
        s.BOOK_ID = '995ejelvk0'
        meta = m.load_books()['995ejelvk0']
        self.assertIn('005', meta['vols'])
        self.assertEqual(m.vol_label(meta, '005'), f'{meta["title"]} 第 5 冊 卷七～卷十')
        table = {'rev': 1, 'book_id': '995ejelvk0',
                 'pages': [{'seq': '0002', 'page': 1, 'sha256': 'a', 'ops': []},
                           {'seq': '0107', 'page': 2, 'sha256': 'b', 'ops': []},
                           {'seq': '0110', 'page': 3, 'sha256': 'c', 'ops': []}]}
        plan = s.plan_from_pages(m.seq_by_page(table))
        self.assertEqual([c['seq'] for c in plan], ['0001', '0002', '0003'])
        self.assertEqual([c['sha256'] for c in plan], ['a', 'b', 'c'])
        self.assertTrue(s.canvas_id('005', '0001').endswith('/iiif/995ejelvk0/canvas/005/0001'))
        self.assertEqual(s.manifest_key('005'), 'iiif/995ejelvk0/005/manifest.json')
        # 拆页后缀的页表不动
        split = {'pages': [{'seq': '0003a', 'page': 3}, {'seq': '0003b', 'page': 4}]}
        self.assertIs(m.seq_by_page(split), split)


if __name__ == '__main__':
    unittest.main()
