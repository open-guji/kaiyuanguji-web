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

if mode == 'top-url':
    import datetime
    end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    start = end - datetime.timedelta(hours=6)
    f = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
    tot = call('DescribeTimingL7AnalysisData', StartTime=f(start), EndTime=f(end), MetricNames=['l7Flow_request'], ZoneIds=['zone-3l07bqnx3ems'], Interval='hour')
    print('总请求(6h):', sum(x['Value'] for d in tot.get('Data', []) for t in d.get('TypeValue', []) for x in t.get('Detail', [])) if 'error' not in tot else tot)
    r = call('DescribeTopL7AnalysisData', StartTime=f(start), EndTime=f(end), MetricName='l7Flow_request_url', Limit=300, ZoneIds=['zone-3l07bqnx3ems'])
    items = [(it['Key'], it['Value']) for d in r.get('Data', []) for it in d.get('DetailData', [])]
    print('前300 URL 合计:', sum(v for _, v in items))
    cats = {}
    for k, v in items:
        c = '_next/static' if '/_next/static/' in k else '_next/image' if '/_next/image' in k else '/api' if k.startswith('/api') else '/item' if k.startswith('/item') else '/read' if k.startswith('/read') else '/robots,sitemap' if k.startswith(('/robots', '/sitemap')) else '其他'
        cats[c] = cats.get(c, 0) + v
    print('分类:', cats)
    for k, v in items[:25]: print(' ', v, k[:100])
    for m in ('l7Flow_request_ua_device', 'l7Flow_request_country'):
        r = call('DescribeTopL7AnalysisData', StartTime=f(start), EndTime=f(end), MetricName=m, Limit=8, ZoneIds=['zone-3l07bqnx3ems'])
        print(m, [(it['Key'], it['Value']) for d in r.get('Data', []) for it in d.get('DetailData', [])])

if mode == 'top-bot':
    import datetime
    end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    f = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
    for hrs in (1, 6):
        start = end - datetime.timedelta(hours=hrs)
        for m in ('l7Flow_request_sip', 'l7Flow_request_ua', 'l7Flow_request_host', 'l7Flow_request_statusCode', 'l7Flow_request_referers'):
            r = call('DescribeTopL7AnalysisData', StartTime=f(start), EndTime=f(end), MetricName=m, Limit=8, ZoneIds=['zone-3l07bqnx3ems'])
            print(hrs, 'h', m, [(it['Key'][:90], it['Value']) for d in r.get('Data', []) for it in d.get('DetailData', [])] if 'error' not in r else r)
    r = call('DescribeTimingL7AnalysisData', StartTime=f(end - datetime.timedelta(hours=3)), EndTime=f(end), MetricNames=['l7Flow_request'], ZoneIds=['zone-3l07bqnx3ems'], Interval='5min')
    print('5min:', [(x['Time'][11:16], x['Value']) for d in r.get('Data', []) for t in d.get('TypeValue', []) for x in t.get('Detail', [])] if 'error' not in r else r)

if mode == 'top-bot2':
    import datetime
    end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    f = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
    start = end - datetime.timedelta(hours=1)
    r = call('DescribeTimingL7AnalysisData', StartTime=f(end - datetime.timedelta(hours=4)), EndTime=f(end), MetricNames=['l7Flow_request'], ZoneIds=['zone-3l07bqnx3ems'], Interval='5min')
    print('5min:', json.dumps(r)[:1500])
    for m, lim in (('l7Flow_request_ua', 3), ('l7Flow_request_country', 5), ('l7Flow_request_url', 12), ('l7Flow_request_sip', 25)):
        r = call('DescribeTopL7AnalysisData', StartTime=f(start), EndTime=f(end), MetricName=m, Limit=lim, ZoneIds=['zone-3l07bqnx3ems'])
        print('B', m, [(it['Key'][:200], it['Value']) for d in r.get('Data', []) for it in d.get('DetailData', [])] if 'error' not in r else r)

if mode == 'top-bot3':
    import datetime, collections
    end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    f = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
    start = end - datetime.timedelta(hours=1)
    def agg(filters, label):
        params = dict(StartTime=f(start), EndTime=f(end), MetricName='l7Flow_request_sip', Limit=1000, ZoneIds=['zone-3l07bqnx3ems'])
        if filters: params['Filters'] = filters
        r = call('DescribeTopL7AnalysisData', **params)
        if 'error' in r: print(label, r); return
        items = [(it['Key'], it['Value']) for d in r.get('Data', []) for it in d.get('DetailData', [])]
        print(label, 'IP数', len(items), '合计', sum(v for _, v in items))
        for n in (16, 24):
            c = collections.Counter()
            for k, v in items:
                c['.'.join(k.split('.')[:n // 8])] += v
            print('  /%d' % n, c.most_common(8))
    agg(None, '全部')
    for key in ('ua', 'userAgent'):
        agg([{'Key': key, 'Operator': 'include', 'Value': ['Chrome/158']}], 'UA含Chrome/158(%s)' % key)
    r = call('DescribeTopL7AnalysisData', StartTime=f(start), EndTime=f(end), MetricName='l7Flow_request_url', Limit=8, ZoneIds=['zone-3l07bqnx3ems'], Filters=[{'Key': 'country', 'Operator': 'equals', 'Value': ['SG']}])
    print('SG URL', [(it['Key'][:60], it['Value']) for d in r.get('Data', []) for it in d.get('DetailData', [])] if 'error' not in r else r)

if mode == 'static-share':
    import datetime
    Z = ['zone-3l07bqnx3ems']
    def T(x): return datetime.datetime.strptime(x, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc)
    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, minute=0, second=0)
    f = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
    wins = [('12-16 全天(爬虫前)', '2026-12-16T00:00:00Z', '2026-12-17T00:00:00Z'), ('12-17 全天(爬虫前)', '2026-12-17T00:00:00Z', '2026-12-18T00:00:00Z'),
            ('12-20 全天(Exa)', '2026-12-20T00:00:00Z', '2026-12-21T00:00:00Z'),
            ('12-21 22-24Z(拦后换IP)', '2026-12-21T22:00:00Z', '2026-12-22T00:00:00Z'), ('最近整点前3小时', f(now - datetime.timedelta(hours=3)), f(now))]
    def cat(k):
        if '/_next/static/' in k: return 'static'
        if k.startswith('/_next/image'): return 'nextimage'
        if k.startswith('/images/') or k.startswith('/fonts/') or k in ('/sw-nav-retry.js', '/favicon.ico') or k.endswith(('.webp', '.png', '.svg', '.ico', '.woff2', '.css')): return 'publicfile'
        if k.startswith('/api'): return 'api'
        return 'page'
    for label, a, b in wins:
        tot = call('DescribeTimingL7AnalysisData', StartTime=a, EndTime=b, MetricNames=['l7Flow_request', 'l7Flow_outFlux'], ZoneIds=Z, Interval='hour')
        if 'error' in tot: print(label, tot); continue
        sums = {}
        for d in tot.get('Data', []):
            for t in d.get('TypeValue', []):
                sums[t['MetricName']] = sums.get(t['MetricName'], 0) + sum(x['Value'] for x in t.get('Detail', []))
        print('==', label, '总请求', sums.get('l7Flow_request'), '总出流量GB', round((sums.get('l7Flow_outFlux') or 0) / 1e9, 2))
        for m, nm in (('l7Flow_request_url', '请求'), ('l7Flow_outFlux_url', '流量')):
            r = call('DescribeTopL7AnalysisData', StartTime=a, EndTime=b, MetricName=m, Limit=1000, ZoneIds=Z)
            if 'error' in r: print('  ', nm, r); continue
            c = {}
            for d in r.get('Data', []):
                for it in d.get('DetailData', []):
                    c[cat(it['Key'])] = c.get(cat(it['Key']), 0) + it['Value']
            print('  ', nm, '前1000 URL 分类:', c, '合计', sum(c.values()))

if mode == 'cpu-hour':
    Z = ['zone-3l07bqnx3ems']
    out = {}
    for m in ('edgefunction_request', 'edgefunction_cpu_time'):
        r = call('DescribeBillingData', StartTime='2026-12-21T12:00:00Z', EndTime='2026-12-22T02:00:00Z', ZoneIds=Z, MetricName=m, Interval='hour')
        for x in r.get('Data', []):
            out.setdefault(x['Time'][5:13], {})[m] = x['Value']
    for t, v in sorted(out.items()):
        rq, cp = v.get('edgefunction_request'), v.get('edgefunction_cpu_time')
        print('H', t, 'req', rq, 'cpu_ms', cp, 'ms/次', round(cp / rq, 1) if rq and cp else '-')

if mode == 'origin-stg-test':
    zone, dom, _ = OJ
    print('shield-test.openguji.com 回源改为 staging 项目侧:', json.dumps(call('ModifyAccelerationDomain', ZoneId=zone, DomainName=dom, OriginProtocol='HTTPS', HttpsOriginPort=443,
          OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': 'staging.kaiyuanguji.com.pages.dnsoe8.com', 'HostHeader': 'staging.kaiyuanguji.com'}))[:300])
    show(OJ)

if mode == 'origin-prod-oj':
    zone, dom, _ = OJ
    print('shield-test.openguji.com 回源改回正式站:', json.dumps(call('ModifyAccelerationDomain', ZoneId=zone, DomainName=dom, OriginProtocol='HTTPS', HttpsOriginPort=443,
          OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': ORIGIN, 'HostHeader': HOST}))[:300])
    show(OJ)

if mode == 'origin-stg-preset':
    for zone, dom in (('zone-3wfs8gj6odh7', 'shield-test.openguji.com'), ('zone-3wfs8gj6odh7', 'staging.openguji.com')):
        print(dom, '回源改为 kyg-staging.edgeone.dev:', json.dumps(call('ModifyAccelerationDomain', ZoneId=zone, DomainName=dom, OriginProtocol='HTTPS', HttpsOriginPort=443,
              OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': 'kyg-staging.edgeone.dev', 'HostHeader': 'kyg-staging.edgeone.dev'}))[:200])
    show(OJ); show(('zone-3wfs8gj6odh7', 'staging.openguji.com', '演练 staging 缓存'))

if mode == 'ratio':
    Z = ['zone-3l07bqnx3ems']
    out = {}
    for m in ('edgefunction_request', 'edgefunction_cpu_time'):
        r = call('DescribeBillingData', StartTime='2026-12-22T00:00:00Z', EndTime='2026-12-22T06:00:00Z', ZoneIds=Z, MetricName=m, Interval='hour')
        for x in r.get('Data', []):
            out.setdefault(x['Time'][5:13], {})[m] = x['Value']
    l7 = call('DescribeTimingL7AnalysisData', StartTime='2026-12-22T00:00:00Z', EndTime='2026-12-22T05:00:00Z', MetricNames=['l7Flow_request'], ZoneIds=Z, Interval='hour')
    for d in l7.get('Data', []):
        for t in d.get('TypeValue', []):
            for x in t.get('Detail', []):
                import datetime as _d
                k = _d.datetime.utcfromtimestamp(x['Timestamp']).strftime('%m-%dT%H')
                out.setdefault(k, {})['l7'] = x['Value']
    for t, v in sorted(out.items()):
        rq, cp, l = v.get('edgefunction_request'), v.get('edgefunction_cpu_time'), v.get('l7')
        print('R', t, 'L7请求', l, '函数次数', rq, '比值', round(rq / l, 2) if rq and l else '-', 'CPUms', cp, 'ms/次', round(cp / rq, 1) if rq and cp else '-')

if mode == 'origin-origin':
    zone, dom, _ = OJ
    print('shield-test 回源改为 origin.openguji.com:', json.dumps(call('ModifyAccelerationDomain', ZoneId=zone, DomainName=dom, OriginProtocol='HTTPS', HttpsOriginPort=443,
          OriginInfo={'OriginType': 'IP_DOMAIN', 'Origin': 'origin.openguji.com', 'HostHeader': 'origin.openguji.com'}))[:200])
    show(OJ)

if mode == 'waf-show':
    r = call('DescribeSecurityPolicy', ZoneId='zone-3wfs8gj6odh7', Entity='ZoneDefaultPolicy')
    sp = strip(r.get('SecurityPolicy', {}))
    print('WAF 顶层键:', list(sp.keys()), r.get('error', ''))
    for k in ('CustomRules', 'RateLimitingRules', 'HttpDDoSProtection', 'BotManagement', 'IPTableRules', 'ExceptionRules'):
        if k in sp: print('WAF', k, json.dumps(sp[k], ensure_ascii=False)[:1500])

if mode == 'waf-test':
    rule = {'Name': 'shield-test UA 拦截试验', 'Condition': "${http.request.host} in ['shield-test.openguji.com'] and ${http.request.headers['user-agent']} contains 'zzblocktest'",
            'Action': {'Name': 'Deny'}, 'Enabled': 'on', 'RuleType': 'PreciseMatchRule', 'Priority': 50}
    print('建自定义规则(新格式):', json.dumps(call('ModifySecurityPolicy', ZoneId='zone-3wfs8gj6odh7', Entity='ZoneDefaultPolicy', SecurityConfig={}, SecurityPolicy={'CustomRules': {'Rules': [rule]}}), ensure_ascii=False)[:500])
    r = call('DescribeSecurityPolicy', ZoneId='zone-3wfs8gj6odh7', Entity='ZoneDefaultPolicy')
    print('WAF 读回 CustomRules:', json.dumps(strip(r.get('SecurityPolicy', {}).get('CustomRules')), ensure_ascii=False)[:1500])

if mode == 'waf-test-delete':
    r = call('DescribeSecurityPolicy', ZoneId='zone-3wfs8gj6odh7', Entity='ZoneDefaultPolicy')
    print('现有:', json.dumps(strip(r.get('SecurityPolicy', {}).get('CustomRules')), ensure_ascii=False)[:800])
    print('清空自定义规则:', json.dumps(call('ModifySecurityPolicy', ZoneId='zone-3wfs8gj6odh7', Entity='ZoneDefaultPolicy', SecurityPolicy={'CustomRules': {'Rules': []}}))[:300])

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
# retry
# r2
# r3
# r4
# r5
# r6
# r7
# r8
# r9
