#!/usr/bin/env python3
"""临时：staging.openguji.com 切到免费站点的演练。等 Sheldon 在 Pages 解绑后立刻创建加速域名＋规则＋证书，再轮询到公网 HTTPS 通，记录时间线。"""
import json, os, subprocess, time, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
ZONE, DOM, RNAME = 'zone-3wfs8gj6odh7', 'staging.openguji.com', '演练 staging 缓存'
ORIGIN, HOST = 'staging.kaiyuanguji.com.pages.dnsoe8.com', 'staging.kaiyuanguji.com'
def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:
        return {'error': str(e)[:300]}
def now(): return datetime.datetime.utcnow().strftime('%H:%M:%S')
def log(*a): print(now(), *a, flush=True)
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


def curl():
    r = subprocess.run(['curl', '-sS', '-m', '15', '-o', '/dev/null', '-w', '%{http_code} %{time_starttransfer}s', 'https://staging.openguji.com/about'], capture_output=True, text=True)
    return (r.stdout or '').strip() + ' ' + (r.stderr or '').strip()[:80]
def cert_info():
    r = subprocess.run('echo | openssl s_client -connect staging.openguji.com:443 -servername staging.openguji.com 2>/dev/null | openssl x509 -noout -issuer -enddate', shell=True, capture_output=True, text=True, timeout=20)
    return r.stdout.strip().replace('\n', ' ')[:160]

log('（重跑）等待 Pages 侧域名释放 staging.openguji.com（最长 20 分钟），每 8 秒试一次创建')
created = False
t_end = time.time() + 20 * 60
while time.time() < t_end and not created:
    r = call('CreateAccelerationDomain', ZoneId=ZONE, DomainName=DOM, OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': ORIGIN, 'HostHeader': HOST}, OriginProtocol='HTTPS', HttpsOriginPort=443)
    if 'error' in r and ('DomainAlreadyExists' in r['error'] or 'DomainDeleting' in r['error']):
        log('等待释放:', r['error'][:90])
        time.sleep(8); continue
    log('创建加速域名:', json.dumps(r, ensure_ascii=False)[:300]); created = 'error' not in r
    if not created: break
if not created:
    raise SystemExit('没有创建成功')
log('创建规则:', json.dumps(call('CreateL7AccRules', ZoneId=ZONE, Rules=[rule_body(DOM, RNAME)]), ensure_ascii=False)[:300])
t0 = time.time(); cert_done = False; ok_since = None
while time.time() - t0 < 25 * 60:
    d = [x for x in call('DescribeAccelerationDomains', ZoneId=ZONE, Limit=100, Offset=0).get('AccelerationDomains', []) if x['DomainName'] == DOM]
    st = d[0] if d else {}
    if st and not cert_done:
        cr = call('ModifyHostsCertificate', ZoneId=ZONE, Hosts=[DOM], Mode='eofreecert')
        log('申请免费证书:', json.dumps(cr)[:160]); cert_done = 'error' not in cr
    log('域名', st.get('DomainStatus'), st.get('IdentificationStatus'), 'CNAME目标=', st.get('Cname'), '证书=', (st.get('Certificate') or {}).get('Mode'), '| 公网:', curl())
    out = curl()
    if out.startswith('200') and ok_since is None:
        ok_since = time.time(); log('★ HTTPS 通了 证书:', cert_info())
    if ok_since and time.time() - ok_since > 60: break
    time.sleep(15)
log('结束')
