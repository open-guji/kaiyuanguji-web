import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import edgeone_ip_block as b  # noqa: E402

OLD = [{'Id': '1', 'Name': '旧', 'Condition': "${http.request.ip} in ['1.2.3.0/24']", 'Enabled': 'on', 'RuleType': 'BasicAccessRule',
        'Action': {'Name': 'Deny', 'DenyActionParameters': None}, 'Priority': None}]


class IpBlockTests(unittest.TestCase):
    def test_add_keeps_old_rules_with_id(self):
        out = b.with_added(OLD, '新', ['39.101.88.0/21'])
        self.assertEqual([r.get('Id') for r in out], ['1', None])
        self.assertEqual(out[1]['Condition'], "${http.request.ip} in ['39.101.88.0/21']")
        self.assertNotIn('Priority', out[0])

    def test_add_refuses_duplicate_name_and_full_table(self):
        with self.assertRaises(ValueError):
            b.with_added(OLD, '旧', ['39.101.88.0/21'])
        with self.assertRaises(ValueError):
            b.with_added(OLD * 5, '新', ['39.101.88.0/21'])

    def test_ua_rule(self):
        ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.7922.34 Safari/537.36'
        out = b.with_ua_added(OLD, 'UA', ua)
        self.assertEqual(out[1]['Condition'], "${http.request.headers['user-agent']} in ['" + ua + "']")
        self.assertEqual(out[1]['Action'], {'Name': 'Deny'})
        two = b.with_ua_added(OLD, 'UA', ua + ' || ' + ua.replace('151', '152'))
        self.assertEqual(two[1]['Condition'].count("','"), 1)
        for bad in ('', 'Chrome', ' ' + ua, ua + ' || ', ua + ' || Chrome', "a'b" * 20):
            with self.assertRaises(ValueError):
                b.with_ua_added(OLD, 'UA2', bad)

    def test_ua_contains(self):
        r = b.ua_rule('X', 'contains:meta-webindexer')
        self.assertEqual(r['Condition'], "${http.request.headers['user-agent']} contains 'meta-webindexer'")
        for bad in ('contains:abc', "contains:meta-web'indexer", 'contains: meta-webindexer'):
            with self.assertRaises(ValueError):
                b.ua_rule('X', bad)

    def test_remove_only_named(self):
        self.assertEqual(b.with_removed(b.with_added(OLD, '新', ['39.101.88.0/21']), '新'), [b.strip(OLD[0])])
        with self.assertRaises(ValueError):
            b.with_removed(OLD, '没有')

    def test_cidrs(self):
        self.assertEqual(b.parse_cidrs('39.101.88.0/21, 1.2.3.0/24'), ['39.101.88.0/21', '1.2.3.0/24'])
        for bad in ('', '0.0.0.0/0', '39.0.0.0/8', '39.101.89.0/21', "1.2.3.4'] or"):
            with self.assertRaises(ValueError):
                b.parse_cidrs(bad)

    def test_same_rules(self):
        self.assertEqual(b.same_rules(OLD, OLD), [])
        self.assertEqual(b.same_rules(OLD, []), ['1'])

    def test_other_changes_ignores_custom_rules_and_empty_values(self):
        a = {'CustomRules': {'Rules': OLD}, 'ManagedRules': {'Enabled': 'on', 'X': None}}
        self.assertEqual(b.other_changes(a, {'ManagedRules': {'Enabled': 'on'}}), [])
        self.assertEqual(b.other_changes(a, {'ManagedRules': {'Enabled': 'off'}}), ['ManagedRules'])
        x, y = {'M': {'L': [{'Id': '1'}, {'Id': '2'}]}}, {'M': {'L': [{'Id': '2'}, {'Id': '1'}]}}
        self.assertEqual(b.other_changes(x, y), [])

    def test_append_keeps_old_cidrs(self):
        out = b.with_appended(OLD, '旧', ['1.2.3.0/24', '39.101.88.0/21'])
        self.assertEqual(b.rule_cidrs(out[0]), ['1.2.3.0/24', '39.101.88.0/21'])
        self.assertEqual(out[0]['Id'], '1')
        for name, cidrs in (('没有', ['39.101.88.0/21']), ('旧', ['1.2.3.0/24'])):
            with self.assertRaises(ValueError):
                b.with_appended(OLD, name, cidrs)
        with self.assertRaises(ValueError):
            b.with_appended([dict(OLD[0], Condition="${http.request.headers['user-agent']} in ['x']")], '旧', ['39.101.88.0/21'])

    def test_protected_refused(self):
        for c in ('43.153.0.0/18', '170.106.0.0/16', '66.249.66.0/24'):
            with self.assertRaises(ValueError):
                b.parse_cidrs(c)

    def test_segments_smallest_cover(self):
        out = b.segments({'39.101.88.1': 30, '39.101.95.250': 20, '8.8.8.8': 5, '2001:db8::1': 99})
        self.assertEqual([(str(n), c, k) for n, c, k in out], [('39.101.88.0/21', 50, 2), ('8.8.8.8/32', 5, 1)])

    def test_same_ip_in_country_and_province_counted_once(self):
        self.assertEqual(b.merge_max([{'3.42.157.20': 42869}, {'3.42.157.20': 42869, '8.8.8.8': 5}]), {'3.42.157.20': 42869, '8.8.8.8': 5})


if __name__ == '__main__':
    unittest.main()
