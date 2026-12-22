#!/usr/bin/env python3
"""临时：在免费 zone openguji.com 上给指定主机加一条「回源时带 X-Kyg-Shield 密钥头」的规则。密钥从 Pages 项目环境变量读，只当 secret 用，不打印。
MODE=add（HOST=staging.openguji.com PROJECT=kyg-staging）／ MODE=delete／ MODE=show"""
import json, os, sys, urllib.request
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

mode = os.environ.get('MODE', 'show'); host = os.environ['HOST']; project = os.environ.get('PROJECT', 'kyg-staging')
ZONE = 'zone-3wfs8gj6odh7'; RNAME = '回源密钥头 ' + host
client = teo_client.TeoClient(credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')

def call(name, **params):
    req = getattr(models, name + 'Request')(); req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:300]}

def pages(action, **p):
    req = urllib.request.Request('https://pages-api.edgeone.ai/v1', data=json.dumps({'Action': action, **p}).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + os.environ['EDGEONE_API_TOKEN']})
    with urllib.request.urlopen(req, timeout=30) as r: d = json.load(r)
    return (d.get('Data') or {}).get('Response') or d

rules = call('DescribeL7AccRules', ZoneId=ZONE, Limit=100, Offset=0).get('Rules', [])
mine = [r for r in rules if r['RuleName'] == RNAME]
print('现有同名规则:', [r['RuleId'] for r in mine])
if mode == 'show':
    for r in rules:
        if host in json.dumps(r, ensure_ascii=False): print(r['RuleId'], r['RuleName'], r.get('Status'))
if mode == 'delete':
    for r in mine: print('删除', r['RuleId'], json.dumps(call('DeleteL7AccRules', ZoneId=ZONE, RuleIds=[r['RuleId']]))[:200])
if mode == 'add':
    pid = [p for p in pages('DescribePagesProjects', PageNumber=1, PageSize=50).get('Projects', []) if p.get('Name') == project][0]['ProjectId']
    vals = [e.get('Value') for e in pages('DescribePagesProjectEnvs', ProjectId=pid).get('EnvVars', []) if e.get('Key') == 'SHIELD_SECRET']
    if not vals or not vals[0]: sys.exit('✗ 项目里没有 SHIELD_SECRET')
    print('::add-mask::' + vals[0])
    body = {'RuleName': RNAME, 'Status': 'enable', 'Branches': [{'Condition': "${http.request.host} in ['%s']" % host,
            'Actions': [{'Name': 'ModifyRequestHeader', 'ModifyRequestHeaderParameters': {'HeaderActions': [{'Action': 'set', 'Name': 'X-Kyg-Shield', 'Value': vals[0]}]}}]}]}
    if mine:
        body['RuleId'] = mine[0]['RuleId']
        r = call('ModifyL7AccRule', ZoneId=ZONE, Rule=body)
    else:
        r = call('CreateL7AccRules', ZoneId=ZONE, Rules=[body])
    print('结果:', 'error' in r and r['error'] or 'ok', json.dumps(r)[:200].replace(vals[0], '***'))
