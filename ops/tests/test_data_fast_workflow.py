"""data-fast.yml（增量快路径）的一致性检查：写锁与 data.yml 同一把、密钥只在 step 级 env、只跑本仓 main 的代码、不碰 web.json。"""
import os
import re
import unittest

try:
    import yaml
except ImportError:
    yaml = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
FAST = os.path.join(ROOT, '.github', 'workflows', 'data-fast.yml')


@unittest.skipIf(yaml is None, 'PyYAML 未安装')
class DataFastWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(FAST, encoding='utf-8') as f:
            cls.raw = f.read()
        cls.wf = yaml.safe_load(cls.raw)
        cls.job = cls.wf['jobs']['fast']
        cls.steps = cls.job['steps']

    def test_shares_writer_lock_with_data_yml(self):
        self.assertIn("'publish-data-writer'", self.job['concurrency']['group'])
        self.assertFalse(self.job['concurrency'].get('cancel-in-progress'))
        self.assertIn("'deploy-edgeone-build-staging'", self.job['concurrency']['group'])   # 演练与 data.yml 演练同锁

    def test_secrets_only_in_step_env(self):
        self.assertNotIn('secrets.', str(self.wf.get('env', {})))
        for name, job in self.wf['jobs'].items():
            self.assertNotIn('secrets.', str(job.get('env', {})), name)
            for s in job['steps']:
                self.assertNotIn('secrets.', s.get('run', ''), s.get('name'))
                self.assertNotIn('secrets.', str(s.get('with', {})), s.get('name'))
        # 打包（跑 book-text 数据、字体工具）的步骤一个密钥都没有
        for n in ('Bundle changed items only', 'Clone book-text', 'Setup chapter-font tools', 'Plan (what changed since live)'):
            step = [s for s in self.steps if s.get('name') == n][0]
            self.assertNotIn('secrets.', str(step), n)

    def test_bundle_runs_before_sync_and_sync_is_the_only_cos_writer(self):
        names = [s.get('name') for s in self.steps]
        self.assertLess(names.index('Bundle changed items only'), names.index('Sync changed items to Tencent COS'))
        for s in self.steps:
            if 'COS_SECRET_ID' in str(s.get('env', {})):
                self.assertEqual(s['name'], 'Sync changed items to Tencent COS')

    def test_yields_to_full_publish_and_never_touches_web_pointer(self):
        plan = [s for s in self.steps if s.get('name') == 'Plan (what changed since live)'][0]['run']
        self.assertIn('gh run list --workflow data.yml', plan)
        code = '\n'.join(l for l in self.raw.splitlines() if not l.lstrip().startswith('#'))
        self.assertNotIn('write-web-pointer', code)
        self.assertNotIn('latest-only', code)

    def test_exit3_means_fall_back_without_failing(self):
        sync = [s for s in self.steps if s.get('name') == 'Sync changed items to Tencent COS'][0]['run']
        self.assertIn('-eq 3', sync)
        self.assertIn('published=false', sync)

    def test_publish_hold_applied_between_clone_and_bundle_and_recorded_on_sync(self):
        names = [s.get('name') for s in self.steps]
        self.assertGreater(names.index('Apply publish hold'), names.index('Clone book-text'))
        self.assertLess(names.index('Apply publish hold'), names.index('Bundle changed items only'))
        hold = [s for s in self.steps if s.get('name') == 'Apply publish hold'][0]
        self.assertNotIn('secrets.', str(hold))
        self.assertIn('--fast-list', hold['run'])
        sync = [s for s in self.steps if s.get('name') == 'Sync changed items to Tencent COS'][0]
        self.assertIn('HOLD_STATE_FILE', sync['env'])
        # 表写坏了：整趟停下，兜底不再派一次必然同样失败的全量
        self.assertIn("hold_error != 'true'", self.wf['jobs']['fallback']['if'])

    def test_refresh_only_after_publish(self):
        r = self.wf['jobs']['refresh']
        self.assertIn("needs.fast.outputs.published == 'true'", r['if'])

    def test_refresh_revalidate_retries_and_turns_red(self):
        # 阅读页是 ISR（86400 秒）：失效没成最坏旧 24 小时，所以重试、仍不通过就让这次运行变红，不能再只告警
        steps = {s.get('name'): s for s in self.wf['jobs']['refresh']['steps']}
        reval = steps['Revalidate changed item pages']
        self.assertFalse(reval.get('continue-on-error'))
        self.assertIn('for round in 1 2 3', reval['run'])
        self.assertIn('exit $rc', reval['run'])
        missing = steps['Item changes missing (cannot revalidate)']
        self.assertIn('exit 1', missing['run'])
        self.assertFalse(missing.get('continue-on-error'))


if __name__ == '__main__':
    unittest.main()
