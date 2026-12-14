#!/usr/bin/env python3
"""12-14：数据站点（EDGEONE_DATA_ZONE_ID，openguji.com）规则引擎加一条「无 UA 请求 → 302 到 /for-crawlers.html」。
在边缘规则里就返回，不进云函数，不耗函数额度。范围：www／data 两个主机的 GET／HEAD；放过 /api/ /oauth/ /.well-known/ /_next/ 和提示页本身。
用法：python3 edgeone_rule_noua.py create   （建规则，状态 disable；条件语法会依次试几种写法）
      python3 edgeone_rule_noua.py enable | disable | delete
需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。"""
import json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hosts  # noqa: E402

SITE_HOST = hosts.SITE_ORIGIN.split('://', 1)[1]
DATA_HOST = hosts.DATA_ORIGIN.split('://', 1)[1]

RULE_NAME = '无 UA 请求引到 GitHub 提示页'
PAGE = '/for-crawlers.html'
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
zone = os.environ['EDGEONE_DATA_ZONE_ID']

UA = "${http.request.headers['user-agent']}"
SCOPE = (f"${{http.request.host}} in ['{SITE_HOST}', '{DATA_HOST}'] and ${{http.request.method}} in ['GET', 'HEAD']"
         " and not ${http.request.uri.path} matches '/api/*'"
         " and not ${http.request.uri.path} matches '/oauth/*'"
         " and not ${http.request.uri.path} matches '/.well-known/*'"
         " and not ${http.request.uri.path} matches '/_next/*'"
         f" and not ${{http.request.uri.path}} in ['{PAGE}']")
UA_CANDIDATES = [f"not {UA} matches '.+'", f"not {UA} matches '*'", f"not {UA} exists", f"not {UA} exist"]


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    return json.loads(getattr(client, name)(req).to_json_string())


def find():
    r = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0)
    return [x for x in r.get('Rules', []) if x.get('RuleName') == RULE_NAME]


def rule_body(cond):
    action = {'Name': 'AccessURLRedirect', 'AccessURLRedirectParameters': {
        'StatusCode': 302, 'Protocol': 'https',
        'HostName': {'Action': 'custom', 'Value': SITE_HOST},
        'URLPath': {'Action': 'custom', 'Value': PAGE},
        'QueryString': {'Action': 'ignore'}}}
    return {'RuleName': RULE_NAME, 'Status': 'disable', 'Branches': [{'Condition': cond, 'Actions': [action]}]}


def create():
    if find():
        sys.exit('规则已存在，先 delete 再 create')
    for ua in UA_CANDIDATES:
        cond = f"{SCOPE} and {ua}"
        try:
            r = call('CreateL7AccRules', ZoneId=zone, Rules=[rule_body(cond)])
            print('✓ 已创建（disable），条件：', cond); print(json.dumps(r, ensure_ascii=False)); return
        except Exception as e:  # noqa: BLE001
            print('✗ 条件被拒：', ua, '→', str(e)[:300])
    sys.exit('所有条件写法都被拒')


def set_status(st):
    hit = find()
    if len(hit) != 1:
        sys.exit(f'规则匹配到 {len(hit)} 条')
    x = hit[0]
    body = {'RuleId': x['RuleId'], 'RuleName': x['RuleName'], 'Status': st,
            'Branches': [{'Condition': b['Condition'], 'Actions': strip(b['Actions'])} for b in x['Branches']]}
    call('ModifyL7AccRule', ZoneId=zone, RuleId=x['RuleId'], Rule=body)
    print('✓', st, x['RuleId'])


def strip(o):
    if isinstance(o, dict):
        d = {k: strip(v) for k, v in o.items()}
        return {k: v for k, v in d.items() if v not in (None, '', {}, [])}
    if isinstance(o, list):
        return [strip(v) for v in o]
    return o


def delete():
    for x in find():
        call('DeleteL7AccRules', ZoneId=zone, RuleIds=[x['RuleId']]); print('✓ 已删除', x['RuleId'])


mode = sys.argv[1] if len(sys.argv) > 1 else ''
if mode == 'create': create()
elif mode == 'enable': set_status('enable')
elif mode == 'disable': set_status('disable')
elif mode == 'delete': delete()
else: sys.exit(__doc__)
