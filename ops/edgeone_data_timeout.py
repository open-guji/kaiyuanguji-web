#!/usr/bin/env python3
"""数据站点 data.openguji.com 回源超时规则（海外边缘跨境回源 COS 上海常 522）。只新增一条同名规则；--delete 回滚。
--apply 才写，写后读回。需要 TENCENT_SECRET_ID/KEY、EDGEONE_DATA_ZONE_ID。"""
import json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client
NAME = 'data.openguji.com 回源超时'
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
zone = os.environ['EDGEONE_DATA_ZONE_ID']
def call(name, **p):
    req = getattr(models, name + 'Request')(); req.from_json_string(json.dumps(p))
    return json.loads(getattr(client, name)(req).to_json_string())
def rules(): return call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0).get('Rules', [])
rs = rules(); print('现有：', [r['RuleName'] for r in rs])
hit = [r for r in rs if r['RuleName'] == NAME]
if '--delete' in sys.argv:
    if len(hit) == 1: call('DeleteL7AccRules', ZoneId=zone, RuleIds=[hit[0]['RuleId']])
    print('删除后：', [r['RuleName'] for r in rules()]); sys.exit(0)
rule = {'RuleName': NAME, 'Status': 'enable', 'Branches': [{
    'Condition': "${http.request.host} in ['data.openguji.com']",
    'Actions': [{'Name': 'HTTPUpstreamTimeout', 'HTTPUpstreamTimeoutParameters': {'TCPConnectTimeout': 30, 'ResponseTimeout': 60}}]}]}
print(json.dumps(rule, ensure_ascii=False))
if hit: print('已存在'); sys.exit(0)
if '--apply' not in sys.argv: print('dry-run'); sys.exit(0)
print(json.dumps(call('CreateL7AccRules', ZoneId=zone, Rules=[rule])))
back = [r for r in rules() if r['RuleName'] == NAME]
print('读回：', json.dumps([{k: v for k, v in a.items() if v} for b in back[0]['Branches'] for a in b['Actions']], ensure_ascii=False) if back else '无')
sys.exit(0 if back else 1)
