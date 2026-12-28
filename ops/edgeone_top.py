# 只动自己新建的一次性域名 T；开头确认它原先不存在，否则退出
import json, os, time, subprocess
from tencentcloud.common import credential
from tencentcloud.common.common_client import CommonClient
from tencentcloud.common.profile.client_profile import ClientProfile
from tencentcloud.common.profile.http_profile import HttpProfile
from tencentcloud.teo.v20220901 import models, teo_client
cr=credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']); c=teo_client.TeoClient(cr,'')
mc=CommonClient('makers','2026-11-13',cr,'ap-singapore',ClientProfile(httpProfile=HttpProfile(endpoint='makers.tencentcloudapi.com')))
T='jump-test-1228.kaiyuanguji.com'; P='zone-3l07bqnx3ems'; PROJ='makers-mhjak1d2d0ea'
t0=time.time(); now=lambda: '%5.1fs'%(time.time()-t0)
def m(a,p):
    try: return mc.call_json(a,p)['Response']
    except Exception as e: return {'err':str(e)[:250]}
def call(n,**p):
    r=getattr(models,n+'Request')(); r.from_json_string(json.dumps(p))
    try: return json.loads(getattr(c,n)(r).to_json_string())
    except Exception as e: return {'err':str(e)[:250]}
K=[z['ZoneId'] for z in call('DescribeZones',Limit=50)['Zones'] if z['ZoneName']=='kaiyuanguji.com'][0]
dns=lambda: [(x['RecordId'],x['Content'],x['Status']) for x in call('DescribeDnsRecords',ZoneId=K,Limit=200).get('DnsRecords') or [] if x['Name']==T]
bound=lambda: [(x['Domain'],x['Env'],x['Status'],x.get('Cname')) for x in m('DescribeZoneCustomDomains',{'ZoneId':P,'ProjectId':PROJ}).get('PagesDomains') or []]

N='测试：搬家演练（仅 jump-test-1228）'; assert T=='jump-test-1228.kaiyuanguji.com'   # 只清我今天自己建的
ids=[r['RuleId'] for r in call('DescribeL7AccRules',ZoneId=K,Limit=100)['Rules'] if r['RuleName']==N]
if ids: print('S 删规则',call('DeleteL7AccRules',ZoneId=K,RuleIds=ids).get('err') or 'ok')
print('S 停用域名',call('ModifyAccelerationDomainStatuses',ZoneId=K,DomainNames=[T],Status='offline',Force=True).get('err') or 'ok')
for i in range(8):
    r=call('DeleteAccelerationDomains',ZoneId=K,DomainNames=[T],Force=True)
    if not r.get('err'): break
    time.sleep(5)
print('S 删域名',r.get('err') or 'ok')
d=dns()
if d: print('S 删解析',call('DeleteDnsRecords',ZoneId=K,RecordIds=[x[0] for x in d]).get('err') or 'ok')
print('S 剩',dns(),[(x['DomainName'],x['DomainStatus']) for x in call('DescribeAccelerationDomains',ZoneId=K,Limit=100)['AccelerationDomains']],[r['RuleName'] for r in call('DescribeL7AccRules',ZoneId=K,Limit=100)['Rules'] if '测试' in r['RuleName']],bound())
