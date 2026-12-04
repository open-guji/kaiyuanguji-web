#!/usr/bin/env python3
"""12-04：数据站点规则「latest-json 不缓存」改为边缘缓存 30 秒（和源站 latest.json 的 max-age=30 一致）。
起因：/latest.json 约 24.7 万次/天、/h1/manifest-root.json 约 6 万次/天，因为「不缓存」全部回源读 COS（占读请求约三成）。
发布时本来就会主动清这些指针的缓存（data.yml "Purge data pointers"），所以 30 秒 TTL 不影响发布后生效。用户 12-04 在 thread 同意改规则。
默认只读（打印规则现状与改后动作）；--apply 才调 ModifyL7AccRule，并读回核对；--revert 改回不缓存。
只动这一条规则的缓存动作，条件和其它动作原样。需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。"""
import copy, json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

RULE_NAME = 'latest-json 不缓存'
TTL = 30
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
zone = os.environ['EDGEONE_DATA_ZONE_ID']


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    return json.loads(getattr(client, name)(req).to_json_string())


def strip(o):
    if isinstance(o, dict):
        d = {k: strip(v) for k, v in o.items()}
        return {k: v for k, v in d.items() if v not in (None, '', {}, [])}
    if isinstance(o, list):
        return [strip(v) for v in o]
    return o


def find():
    r = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0)
    hit = [x for x in r.get('Rules', []) if x.get('RuleName') == RULE_NAME]
    if len(hit) != 1:
        sys.exit(f'✗ 规则 {RULE_NAME!r} 匹配到 {len(hit)} 条')
    return hit[0]


rule = find()
print('现状规则：', json.dumps(strip(rule), ensure_ascii=False))
br = strip(rule['Branches'])
print('条件：', br[0]['Condition'])
VARIANTS = [
    {'CustomTime': {'Switch': 'on', 'CacheTime': TTL, 'IgnoreCacheControl': 'on'}},
    {'CustomTime': {'Switch': 'on', 'CacheTime': TTL}},
    {'FollowOrigin': {'Switch': 'on'}},  # 源站 latest.json 自带 max-age=30
]
NOCACHE = {'NoCache': {'Switch': 'on'}}


def build(params):
    out = copy.deepcopy(br)
    n = 0
    for b in out:
        for a in b.get('Actions', []):
            if a.get('Name') == 'Cache':
                n += 1
                a['CacheParameters'] = params
    if n != 1:
        sys.exit(f'✗ 规则里 Cache 动作有 {n} 个，不自动改')
    return out


revert = '--revert' in sys.argv
candidates = [build(NOCACHE)] if revert else [build(v) for v in VARIANTS]
if '--noop' in sys.argv:
    candidates = [copy.deepcopy(br)]  # 原样提交，用来判断写接口本身是否可用
print('改后分支（首选）：', json.dumps(candidates[0], ensure_ascii=False))
if '--apply' not in sys.argv and not revert and '--noop' not in sys.argv:
    print('（dry-run，未写）'); sys.exit(0)
for new in candidates:
    body = {'RuleId': rule['RuleId'], 'RuleName': rule['RuleName'], 'Status': rule['Status'], 'Branches': new}
    if rule.get('RulePriority') is not None:
        body['RulePriority'] = rule['RulePriority']
    if rule.get('Description'):
        body['Description'] = rule['Description']
    try:
        call('ModifyL7AccRule', ZoneId=zone, RuleId=rule['RuleId'], Rule=body)
        break
    except Exception as e:
        print('✗ 提交失败：', json.dumps(new[0]['Actions'][0], ensure_ascii=False), str(e)[:200])
else:
    sys.exit('✗ 所有写法都被拒')
after = strip(find()['Branches'])
print('读回：', json.dumps(after, ensure_ascii=False))
sys.exit(0 if after == new else 1)
