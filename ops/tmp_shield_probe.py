#!/usr/bin/env python3
"""临时实验：免费 zone（kaiyuanguji.com）上加测试域名 shield-test，回源到测试 Pages 项目 kyg-staging 的预设域名。
只动 shield-test.kaiyuanguji.com 这一个加速域名和一条只对它生效的规则。MODE=apply 创建，MODE=delete 删除，MODE=show 只读。"""
import json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

ZONE = 'zone-3l3xv2holoor'
DOMAIN = 'shield-test.kaiyuanguji.com'
ORIGIN = 'kyg-staging.edgeone.dev'
RULE = 'shield-test 缓存'
mode = os.environ.get('MODE', 'show').strip()
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')

def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:400]}

def show():
    r = call('DescribeAccelerationDomains', ZoneId=ZONE, Limit=100, Offset=0)
    d = [x for x in r.get('AccelerationDomains', []) if x['DomainName'] == DOMAIN]
    print('加速域名:', {k: d[0].get(k) for k in ('DomainStatus','IdentificationStatus','OwnershipVerification','Cname')} if d else '无', 'cert=', (d[0].get('Certificate') or {}).get('Mode') if d else '')
    rr = call('DescribeL7AccRules', ZoneId=ZONE, Limit=100, Offset=0)
    print('规则:', [x['RuleName'] for x in rr.get('Rules', []) if x['RuleName'] == RULE] or '无')
    dn = call('DescribeDnsRecords', ZoneId=ZONE, Limit=100, Offset=0)
    print('DNS:', [(x['Name'], x['Type'], x['Content']) for x in dn.get('DnsRecords', []) if x['Name'] == DOMAIN] or '无')
    return d, rr

def strip(o):
    if isinstance(o, dict):
        d = {k: strip(v) for k, v in o.items()}
        return {k: v for k, v in d.items() if v not in (None, '', {}, [])}
    if isinstance(o, list):
        return [strip(v) for v in o]
    return o

if mode == 'show':
    show(); sys.exit(0)

if mode == 'apply':
    d, rr = show()
    if not d:
        r = call('CreateAccelerationDomain', ZoneId=ZONE, DomainName=DOMAIN, OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': ORIGIN, 'HostHeader': ORIGIN},
                 OriginProtocol='HTTPS', HttpsOriginPort=443)
        print('创建加速域名:', json.dumps(r)[:500])
    if not any(x['RuleName'] == RULE for x in rr.get('Rules', [])):
        rule = {'RuleName': RULE, 'Status': 'enable', 'Branches': [{
            'Condition': "${http.request.host} in ['%s']" % DOMAIN,
            'Actions': [{'Name': 'Cache', 'CacheParameters': {'CustomTime': {'Switch': 'on', 'IgnoreCacheControl': 'on', 'CacheTime': 3600}}}],
            'SubRules': [
                {'Branches': [{'Condition': "${http.request.uri.path} matches '/_next/static/*'",
                               'Actions': [{'Name': 'Cache', 'CacheParameters': {'CustomTime': {'Switch': 'on', 'IgnoreCacheControl': 'on', 'CacheTime': 31536000}}}]}]},
                {'Branches': [{'Condition': "${http.request.uri.path} matches '/api/*'",
                               'Actions': [{'Name': 'Cache', 'CacheParameters': {'NoCache': {'Switch': 'on'}}}]}]},
            ]}]}
        r = call('CreateL7AccRules', ZoneId=ZONE, Rules=[rule])
        print('创建规则:', json.dumps(r, ensure_ascii=False)[:500])
    show()

if mode == 'cert':
    d, rr = show()
    print('证书模式:', (d[0].get('Certificate') or {}).get('Mode') if d else None)
    print('申请免费证书:', json.dumps(call('ModifyHostsCertificate', ZoneId=ZONE, Hosts=[DOMAIN], Mode='eofreecert'))[:400])
    d, rr = show()
    print('证书(读回):', json.dumps((d[0].get('Certificate') or {}) if d else {}, ensure_ascii=False)[:500])

if mode == 'tune':
    rr = call('DescribeL7AccRules', ZoneId=ZONE, Limit=100, Offset=0)
    rule = [x for x in rr.get('Rules', []) if x['RuleName'] == RULE][0]
    br = strip(rule['Branches'])
    br[0]['Actions'].append({'Name': 'MaxAge', 'MaxAgeParameters': {'FollowOrigin': 'on', 'CacheTime': 0}})
    body = {'RuleId': rule['RuleId'], 'RuleName': RULE, 'Status': 'enable', 'Branches': br}
    print('改规则:', json.dumps(call('ModifyL7AccRule', ZoneId=ZONE, RuleId=rule['RuleId'], Rule=body))[:300])
    rr = call('DescribeL7AccRules', ZoneId=ZONE, Limit=100, Offset=0)
    print('读回动作:', [a['Name'] for x in rr['Rules'] if x['RuleName'] == RULE for a in x['Branches'][0]['Actions']])

if mode == 'delete':
    d, rr = show()
    for x in rr.get('Rules', []):
        if x['RuleName'] == RULE:
            print('删规则', json.dumps(call('DeleteL7AccRules', ZoneId=ZONE, RuleIds=[x['RuleId']]))[:300])
    if d:
        print('停用并删域名', json.dumps(call('ModifyAccelerationDomainStatuses', ZoneId=ZONE, DomainNames=[DOMAIN], Status='offline'))[:300])
        import time; time.sleep(5)
        print(json.dumps(call('DeleteAccelerationDomains', ZoneId=ZONE, DomainNames=[DOMAIN], Force=True))[:300])
    show()
