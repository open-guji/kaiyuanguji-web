#!/usr/bin/env python3
"""临时实验：免费 zone 上的 shield-test 缓存域名。只动 shield-test.* 这两个加速域名和各自一条只对它生效的规则。
MODE=origin-prod：把 shield-test.kaiyuanguji.com 的回源改成正式站 Pages（Pages 侧域名 + www.openguji.com 的 Host 头）。
MODE=apply-oj：在 openguji.com 免费 zone 创建 shield-test.openguji.com + 规则，回源同上。MODE=show 只读。MODE=delete-oj 删除。"""
import json, os, sys
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

mode = os.environ.get('MODE', 'show').strip()
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
ORIGIN = 'www.openguji.com.pages.dnsoe8.com'
HOST = 'www.openguji.com'
KY = ('zone-3l3xv2holoor', 'shield-test.kaiyuanguji.com', 'shield-test 缓存')
OJ = ('zone-3wfs8gj6odh7', 'shield-test.openguji.com', 'shield-test 缓存')

def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:500]}

def strip(o):
    if isinstance(o, dict):
        d = {k: strip(v) for k, v in o.items()}
        return {k: v for k, v in d.items() if v not in (None, '', {}, [])}
    if isinstance(o, list):
        return [strip(v) for v in o]
    return o

def show(z):
    zone, dom, rule = z
    r = call('DescribeAccelerationDomains', ZoneId=zone, Limit=100, Offset=0)
    d = [x for x in r.get('AccelerationDomains', []) if x['DomainName'] == dom]
    if d:
        x = d[0]
        print(dom, {k: x.get(k) for k in ('DomainStatus', 'IdentificationStatus', 'OwnershipVerification', 'Cname')},
              'origin=', x['OriginDetail'].get('Origin'), 'host=', x['OriginDetail'].get('HostHeader'), 'cert=', (x.get('Certificate') or {}).get('Mode'))
    else:
        print(dom, '无', r.get('error', ''))
    rr = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0)
    print('  规则:', [x['RuleName'] for x in rr.get('Rules', []) if x['RuleName'] == rule] or '无')
    return d, rr

def rule_body(dom, name):
    return {'RuleName': name, 'Status': 'enable', 'Branches': [{
        'Condition': "${http.request.host} in ['%s']" % dom,
        'Actions': [{'Name': 'Cache', 'CacheParameters': {'CustomTime': {'Switch': 'on', 'IgnoreCacheControl': 'on', 'CacheTime': 3600}}},
                    {'Name': 'MaxAge', 'MaxAgeParameters': {'FollowOrigin': 'off', 'CacheTime': 0}},
                    {'Name': 'ModifyResponseHeader', 'ModifyResponseHeaderParameters': {'HeaderActions': [{'Action': 'set', 'Name': 'Cache-Control', 'Value': 'public, max-age=0, must-revalidate'}]}}],
        'SubRules': [
            {'Branches': [{'Condition': "${http.request.uri.path} matches '/_next/static/*'",
                           'Actions': [{'Name': 'Cache', 'CacheParameters': {'CustomTime': {'Switch': 'on', 'IgnoreCacheControl': 'on', 'CacheTime': 31536000}}},
                                       {'Name': 'MaxAge', 'MaxAgeParameters': {'FollowOrigin': 'off', 'CacheTime': 31536000}},
                                       {'Name': 'ModifyResponseHeader', 'ModifyResponseHeaderParameters': {'HeaderActions': [{'Action': 'set', 'Name': 'Cache-Control', 'Value': 'public, max-age=31536000, immutable'}]}}]}]},
            {'Branches': [{'Condition': "${http.request.uri.path} matches '/api/*'",
                           'Actions': [{'Name': 'Cache', 'CacheParameters': {'NoCache': {'Switch': 'on'}}},
                                       {'Name': 'ModifyResponseHeader', 'ModifyResponseHeaderParameters': {'HeaderActions': [{'Action': 'set', 'Name': 'Cache-Control', 'Value': 'no-store'}]}}]}]},
        ]}]}

if mode == 'show':
    show(KY); show(OJ)

if mode == 'origin-prod':
    zone, dom, _ = KY
    d, _ = show(KY)
    cur = d[0]
    print('改回源:', json.dumps(call('ModifyAccelerationDomain', ZoneId=zone, DomainName=dom, OriginProtocol='HTTPS', HttpOriginPort=80, HttpsOriginPort=443,
                                   OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': ORIGIN, 'HostHeader': HOST}))[:300])
    show(KY)

if mode == 'apply-oj':
    zone, dom, rname = OJ
    d, rr = show(OJ)
    if not d:
        print('创建加速域名:', json.dumps(call('CreateAccelerationDomain', ZoneId=zone, DomainName=dom, OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': ORIGIN, 'HostHeader': HOST},
                                           OriginProtocol='HTTPS', HttpsOriginPort=443), ensure_ascii=False)[:600])
    if not any(x['RuleName'] == rname for x in rr.get('Rules', [])):
        print('创建规则:', json.dumps(call('CreateL7AccRules', ZoneId=zone, Rules=[rule_body(dom, rname)]), ensure_ascii=False)[:400])
    show(OJ)

if mode == 'cert-oj':
    zone, dom, rname = OJ
    show(OJ)
    print('申请免费证书:', json.dumps(call('ModifyHostsCertificate', ZoneId=zone, Hosts=[dom], Mode='eofreecert'))[:400])
    r = call('DescribeAccelerationDomains', ZoneId=zone, Limit=100, Offset=0)
    for x in r.get('AccelerationDomains', []):
        if x['DomainName'] == dom:
            print('证书读回:', json.dumps(strip(x.get('Certificate')), ensure_ascii=False)[:500], 'OwnershipVerification=', x.get('OwnershipVerification'))
    show(OJ)

if mode == 'tune-oj':
    for z in (OJ, KY):
        zone, dom, rname = z
        rr = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0)
        rule = [x for x in rr.get('Rules', []) if x['RuleName'] == rname]
        if not rule:
            print(dom, '没有规则'); continue
        body = rule_body(dom, rname); body['RuleId'] = rule[0]['RuleId']
        print(dom, '改规则:', json.dumps(call('ModifyL7AccRule', ZoneId=zone, RuleId=rule[0]['RuleId'], Rule=body))[:200])

STG = ('zone-3wfs8gj6odh7', 'staging.openguji.com', '双挂试验 staging')
if mode in ('dual-stg', 'dual-stg-show', 'dual-stg-delete'):
    zone, dom, rname = STG
    d, rr = show(STG)
    if mode == 'dual-stg' and not d:
        print('创建同名加速域名:', json.dumps(call('CreateAccelerationDomain', ZoneId=zone, DomainName=dom, OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': 'staging.openguji.com.pages.dnsoe8.com', 'HostHeader': dom},
                                           OriginProtocol='HTTPS', HttpsOriginPort=443), ensure_ascii=False)[:800])
    if mode == 'dual-stg-delete' and d:
        call('ModifyAccelerationDomainStatuses', ZoneId=zone, DomainNames=[dom], Status='offline')
        import time; time.sleep(5)
        print(json.dumps(call('DeleteAccelerationDomains', ZoneId=zone, DomainNames=[dom], Force=True))[:300])
    show(STG)

if mode == 'delete-oj':
    zone, dom, rname = OJ
    d, rr = show(OJ)
    for x in rr.get('Rules', []):
        if x['RuleName'] == rname:
            print('删规则', json.dumps(call('DeleteL7AccRules', ZoneId=zone, RuleIds=[x['RuleId']]))[:300])
    if d:
        call('ModifyAccelerationDomainStatuses', ZoneId=zone, DomainNames=[dom], Status='offline')
        import time; time.sleep(5)
        print(json.dumps(call('DeleteAccelerationDomains', ZoneId=zone, DomainNames=[dom], Force=True))[:300])
    show(OJ)
