#!/usr/bin/env python3
"""11-30：站点（kaiyuanguji.com）新增一条规则「条目页阅读页缓存键忽略查询串」：/item/*、/read/* 的缓存键不含查询串，
?x=随机数 之类的请求命中同一份缓存（降边缘函数调用）。只新增一条规则，不改现有规则；用户 11-30 在 thread 明确同意。
默认只读（打印将创建的规则、列出同名规则）；--apply 才调 CreateL7AccRules，并读回核对。需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_ZONE_ID。"""
import json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

RULE_NAME = '条目页阅读页缓存键忽略查询串'
COND = "${http.request.host} in ['kaiyuanguji.com'] and ${http.request.uri.path} matches '^/(item|read)/'"
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
zone = os.environ['EDGEONE_ZONE_ID']


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    return json.loads(getattr(client, name)(req).to_json_string())


rules = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0).get('Rules', [])
print('现有规则：', [(r['RuleName'], r['RuleId'], r.get('RulePriority')) for r in rules])
if '--delete' in sys.argv:  # 11-30：规则对真实流量无效（正式站是 www.openguji.com），用户同意删除，只删这一条同名规则
    hit = [r for r in rules if r['RuleName'] == RULE_NAME]
    if len(hit) != 1:
        sys.exit(f'✗ 同名规则 {len(hit)} 条，不删')
    call('DeleteL7AccRules', ZoneId=zone, RuleIds=[hit[0]['RuleId']])
    left = [r['RuleName'] for r in call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0).get('Rules', [])]
    print('已删除，现有规则：', left)
    sys.exit(0 if RULE_NAME not in left else 1)
if any(r['RuleName'] == RULE_NAME for r in rules):
    print('已存在同名规则，不重复创建'); sys.exit(0)
rule = {
    'RuleName': RULE_NAME,
    'Status': 'enable',
    'Branches': [{
        'Condition': COND,
        'Actions': [{
            'Name': 'CacheKey',
            'CacheKeyParameters': {'FullURLCache': 'off', 'IgnoreCase': 'off', 'QueryString': {'Switch': 'off'}},
        }],
    }],
}
print('将创建的规则：', json.dumps(rule, ensure_ascii=False))
if '--apply' not in sys.argv:
    print('（dry-run，未写）'); sys.exit(0)
r = call('CreateL7AccRules', ZoneId=zone, Rules=[rule])
print('创建结果：', json.dumps(r, ensure_ascii=False))
after = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0).get('Rules', [])
hit = [x for x in after if x['RuleName'] == RULE_NAME]
print('读回：', json.dumps(hit, ensure_ascii=False)[:3000])
sys.exit(0 if len(hit) == 1 else 1)
