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

    def test_linux_crawlers_only(self):
        lx = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) %s Safari/537.36'
        self.assertTrue(g.is_gated(lx % 'Chrome/156.0.0.0', None, '/read/d59fyhlydfy9/1'))
        self.assertTrue(g.is_gated(lx % 'Chrome/159.0.0.0', None, '/item/x'))
        self.assertFalse(g.is_gated(lx % 'Chrome/159.0.0.0', 'https://www.google.com/', '/item/x'))
        self.assertFalse(g.is_gated(lx % 'Chrome/159.0.0.0', None, '/catalog'))
        self.assertFalse(g.is_gated(lx % 'Chrome/156.0.0.0', 'https://www.google.com/', '/item/x'))
        for v in ('Chrome/155.0.0.0', 'Chrome/158.0.0.0', 'HeadlessChrome/151.0.7922.34', 'Chrome/156.0.8000.1'):
            self.assertFalse(g.is_gated(lx % v, None, '/item/x'), v)

    def test_bots_kept_off_api(self):
        k = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; %s) Chrome/159.0.0.0 Safari/537.36'
        for b in ('ChatGPT-User/1.0; +https://openai.com/bot', 'OAI-SearchBot/1.0', 'GPTBot/1.2', 'Claude-User/1.0', 'Claude-SearchBot/1.0', 'ClaudeBot/1.0', 'PerplexityBot/1.0',
                  'Perplexity-User/1.0', 'meta-webindexer/1.1', 'Googlebot/2.1', 'Baiduspider/2.0'):
            self.assertTrue(g.is_api_blocked(k % b, '/api/pending'), b)
            self.assertTrue(g.is_api_blocked(k % b, '/oauth/authorize'), b)
            for page in ('/', '/item/x', '/read/x/001', '/catalog', '/robots.txt'):
                self.assertFalse(g.is_api_blocked(k % b, page) or g.is_gated(k % b, None, page), b)
        for ua in ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36', 'kaiyuanguji-monitor/1 (+github actions)', 'openguji-ssr/1',
                   'openguji-edge/1.0', 'openguji-seq-contract/1', 'kaiyuanguji-web/proofing-smoke', 'Playwright/1.62.1 (x64; ubuntu 26.04) node/22.24 CI/1', 'node', 'curl/8.5.0', '',
                   'Mozilla/5.0 (Linux; Android 13; CUBOT X50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36'):
            self.assertFalse(g.is_api_blocked(ua, '/api/search'), ua)

    def test_readers_pass(self):
        old = UA % '132.0.0.0'
        self.assertFalse(g.is_gated(old, 'https://cn.bing.com/', '/item/x'))           # 搜索引擎来的
        self.assertFalse(g.is_gated(old, 'https://www.openguji.com/item/x', '/item/x'))  # 点了「继续阅读」
        self.assertFalse(g.is_gated(old, None, '/'))
        for v in ('155.0.0.0', '158.0.0.0', '160.0.0.0', '119.0.0.0', '151.0.7922.34'):  # 新版、更旧的、自己的验收浏览器
            self.assertFalse(g.is_gated(UA % v, None, '/item/x'), v)
        self.assertFalse(g.is_gated(UA % '154.0.0.0' + ' Edg/154.0.0.0', None, '/item/x'))
        self.assertFalse(g.is_gated('Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)', None, '/item/x'))

    def test_rule_covers_only_given_hosts(self):
        r = g.rule(['staging.openguji.com'])
        self.assertIn("in ['staging.openguji.com'] and", r['Branches'][0]['Condition'])
        self.assertIn('not ${http.request.headers[\'referer\']} exists', r['Branches'][0]['Condition'])
        self.assertEqual(g.rule(['a'], 'disable')['Status'], 'disable')
        c = g.rule(['s', 'w'], api_hosts=['s'])['Branches'][0]['Condition']   # 接口那一半可以只给测试站，先点继续不受影响
        self.assertIn("${http.request.host} in ['s', 'w'] and ${http.request.method}", c)
        self.assertIn("or ${http.request.host} in ['s'] and ${http.request.uri.path} matches '^/(api|oauth)/'", c)

    def test_page_exists_and_only_links_inside(self):
        page = os.path.join(os.path.dirname(__file__), '..', '..', 'nextjs', 'public', g.PAGE.lstrip('/'))
        with open(page, encoding='utf-8') as f:
            html = f.read()
        self.assertIn('noindex', html)
        self.assertIn('/^\\/(item|read)\\//'[:-1], html)


if __name__ == '__main__':
    unittest.main()
