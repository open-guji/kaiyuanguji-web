import os
import re
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, 'ops'))
import edgeone_rule_br as br  # noqa: E402


class BrRule(unittest.TestCase):
    def test_scope_matches_writer(self):
        with open(os.path.join(ROOT, 'nextjs/scripts/lib/cos-client.mjs'), encoding='utf-8') as f:
            src = f.read()
        js = re.search(r'VARIANT_SCOPE = /(.*)/;', src).group(1).replace('\\/', '/')
        prefix = re.search(r"VARIANT_PREFIX = '(.*?)/';", src).group(1)
        for key in ('current/items/a/default/01.char.json', 'v/abc/search/core-work-0.json', 'current/entry/a.json',
                    'latest.json', 'staging/current/items/a.json', 'current/items/a.webp', '_br/v/a.json', 'h1/roots/a.json'):
            self.assertEqual(bool(re.search(js, key)), bool(re.search(br.PATH_RE, '/' + key)), key)
        self.assertEqual(br.PREFIX, '/' + prefix)

    def test_only_br_requests(self):
        cond = br.rule()['Branches'][0]['Condition']
        self.assertIn("${http.request.headers['accept-encoding']} matches 'br'", cond)
        self.assertIn("in ['data.openguji.com']", cond)


if __name__ == '__main__':
    unittest.main()
