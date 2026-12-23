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


if __name__ == '__main__':
    unittest.main()
