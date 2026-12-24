import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import edgeone_rule_reader_gate as g  # noqa: E402

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s Safari/537.36'


class Gate(unittest.TestCase):
    def test_crawler_is_gated(self):
        for v in ('120', '130', '144', '150', '154'):
            self.assertTrue(g.is_gated(UA % f'{v}.0.0.0', None, '/item/d59gebjqoxmi'), v)
        self.assertTrue(g.is_gated(UA % '154.0.0.0', '', '/read/d59fyhlydfy9/1'))

    def test_readers_pass(self):
        old = UA % '132.0.0.0'
        self.assertFalse(g.is_gated(old, 'https://cn.bing.com/', '/item/x'))           # 搜索引擎来的
        self.assertFalse(g.is_gated(old, 'https://www.openguji.com/item/x', '/item/x'))  # 点了「继续阅读」
        self.assertFalse(g.is_gated(old, None, '/'))
        for v in ('155.0.0.0', '158.0.0.0', '160.0.0.0', '119.0.0.0', '151.0.7922.34'):  # 新版、更旧的、自己的验收浏览器
            self.assertFalse(g.is_gated(UA % v, None, '/item/x'), v)
        self.assertFalse(g.is_gated(UA % '154.0.0.0' + ' Edg/154.0.0.0', None, '/item/x'))
        self.assertFalse(g.is_gated('Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)', None, '/item/x'))

    def test_page_fits_limit(self):
        self.assertLess(len(g.HTML.encode()), 16 * 1024)
        self.assertIn('<a class="go" href="">', g.HTML)


if __name__ == '__main__':
    unittest.main()
