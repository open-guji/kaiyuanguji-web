#!/usr/bin/env python3
"""免费 zone（openguji.com）规则「疑似爬虫先点继续」：符合爬虫特征的条目页／阅读页请求，边缘 302 到静态提示页 /continue.html，读者点「继续阅读」就能进。

起因：12-22 起一只大陆分散爬虫，每小时约 80 万次、五千多个运营商 IP，按 IP 段拦不住。它的特征是（三条同时满足才算）：
  1. UA 恰好是「Windows 10 ＋ 纯 Chrome 120～154 整数版本」（12-24 时真 Chrome 已是 158～160；360 等浏览器也会用这种 UA，所以不能直接拒绝）；
     或者恰好是「Linux ＋ Chrome 156.0.0.0」：12-26 那只（一小时约 74 万次、2.6 万个 IP）；它不来的时段这个 UA 一次都没有；
     或者恰好是「Linux ＋ Chrome 159.0.0.0」：12-28 起那只（每小时约 1.2 万次，占正式站请求约六成，每页都是全新浏览器、不带 Referer）；
     159 是当前版本，真的 Linux 读者从书签直接打开会多点一次「继续」；
  2. 不带 Referer（从搜索引擎或站内点进来的读者都带）；
  3. 直接打开 /item/… 或 /read/…。
原网址放在提示页的 # 后面（不发给服务器，全部跳转共用一份边缘缓存；12-24 起初用 ?p=，每个网址都要回源到付费 Pages），点击后请求自带 Referer，不再符合第 2 条，直接放行，不用 cookie。
免费站点不支持「HTTP 应答」动作（实测 FailedOperation），所以用跳转。规则改动约 2～3 分钟才在各节点生效。

同一条规则还管第二件事（免费站点规则 20 条已满，动作又一样，所以合在一条里）：自报名字的爬虫请求 /api/、/oauth/ 时也跳到提示页，不让它们触发边缘函数。
Sheldon 12-27 定：AI 搜索、Meta 等爬虫可以抓普通页面，不许碰接口。名单和浏览器里的 nextjs/src/lib/crawler-api-guard.ts 对应，改一处要看另一处。
关掉或删掉这条规则，两件事会一起停。

环境变量：MODE=show|apply|disable|delete，HOSTS=逗号分隔（默认只有测试站；正式站开关要 Sheldon 点头），
TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。各域名合用一条规则（免费套餐规则总数上限 20，已快用满）；
HOSTS 写全要生效的域名，没写的就不再生效。API_HOSTS：挡爬虫请求接口的域名，空＝同 HOSTS。
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hosts  # noqa: E402  域名唯一来源 config/hosts.json

NAME = '疑似爬虫先点继续'
PAGE = '/continue.html'  # nextjs/public/continue.html
_KIT = r'[)] AppleWebKit/537[.]36 [(]KHTML, like Gecko[)] Chrome/'
UA_RE = (r'^Mozilla/5[.]0 [(](Windows NT 10[.]0; Win64; x64' + _KIT + r'1([234][0-9]|5[0-4])'
         r'|X11; Linux x86_64' + _KIT + r'15[69])[.]0[.]0[.]0 Safari/537[.]36$')
PATH_RE = '^/(item|read)/'
API_RE = '^/(api|oauth)/'
# 边缘正则不能写忽略大小写，所以逐个写明；末尾的 [^a-z] 是免得误中 robotics 之类的词
BOT_RE = ('([Bb]ot([^a-z]|$)|[Ss]pider|[Cc]rawl|[Ss]lurp|webindexer|externalagent|externalfetcher|facebookexternalhit'
          '|ChatGPT-User|Claude-User|Claude-Agent|Perplexity)')
REFERER = "${http.request.headers['referer']}"


def is_gated(ua, referer, path):
    """和边缘规则同一套条件，给测试和核对用。"""
    return bool(re.search(UA_RE, ua or '') and not referer and re.search(PATH_RE, path))


def is_api_blocked(ua, path):
    return bool(re.search(API_RE, path) and re.search(BOT_RE, ua or ''))


def rule(want, status='enable', api_hosts=None):
    """want：先点继续生效的域名；api_hosts：挡爬虫请求接口的域名（不给就和 want 一样），新改动可以先只给测试站。"""
    names = ', '.join(f"'{h}'" for h in want)
    # 接口不认括号（ConfigConditionSyntaxError，12-27 实测），靠 and 先于 or 结合；上线后要用 curl 核对两半都生效
    host = f"${{http.request.host}} in [{names}]"
    api_names = ', '.join(f"'{h}'" for h in (api_hosts or want))
    cond = (f"{host} and ${{http.request.method}} in ['GET'] and ${{http.request.uri.path}} matches '{PATH_RE}'"
            f" and ${{http.request.headers['user-agent']}} matches '{UA_RE}' and not {REFERER} exists"
            f" or ${{http.request.host}} in [{api_names}] and ${{http.request.uri.path}} matches '{API_RE}' and ${{http.request.headers['user-agent']}} matches '{BOT_RE}'")
    return {'RuleName': NAME, 'Status': status, 'Branches': [{'Condition': cond, 'Actions': [
        {'Name': 'AccessURLRedirect', 'AccessURLRedirectParameters': {
            'StatusCode': 302, 'Protocol': 'https', 'HostName': {'Action': 'follow'},
            'URLPath': {'Action': 'regex', 'Regex': '^/(.*)$', 'Value': PAGE + '#/$1'}, 'QueryString': {'Action': 'ignore'}}}]}]}


def main():
    from tencentcloud.common import credential
    from tencentcloud.teo.v20220901 import models, teo_client
    client = teo_client.TeoClient(credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')
    zone = os.environ['EDGEONE_DATA_ZONE_ID']
    mode = os.environ.get('MODE', 'show')
    want = [h.strip() for h in (os.environ.get('HOSTS') or hosts.STAGING_ORIGIN.split('://', 1)[1]).split(',') if h.strip()]
    allowed = {hosts.STAGING_ORIGIN.split('://', 1)[1], hosts.SITE_ORIGIN.split('://', 1)[1]}
    api_hosts = [h.strip() for h in (os.environ.get('API_HOSTS') or '').split(',') if h.strip()] or want
    if not set(want) | set(api_hosts) <= allowed:
        sys.exit(f'只收这些域名：{sorted(allowed)}')

    def call(name, **params):
        req = getattr(models, name + 'Request')()
        req.from_json_string(json.dumps(params))
        return json.loads(getattr(client, name)(req).to_json_string())

    rules = call('DescribeL7AccRules', ZoneId=zone, Limit=100, Offset=0).get('Rules') or []
    mine = [r for r in rules if r['RuleName'] == NAME]
    print(f'规则总数 {len(rules)}（上限 20）')
    for r in mine:
        print(f"  [{r.get('Status')}] {r['RuleName']}  {r['Branches'][0]['Condition']}")
    if not mine:
        print(f'  没有「{NAME}」')
    if mode == 'show':
        return 0
    if mode == 'delete':
        if mine:
            call('DeleteL7AccRules', ZoneId=zone, RuleIds=[r['RuleId'] for r in mine])
        print('已删' if mine else '本来就没有')
        return 0
    if mode not in ('apply', 'disable'):
        sys.exit(f'不认识的 MODE：{mode}')
    body = rule(want, 'enable' if mode == 'apply' else 'disable', api_hosts)
    if mine:
        call('ModifyL7AccRule', ZoneId=zone, Rule=dict(body, RuleId=mine[0]['RuleId']))
    else:
        call('CreateL7AccRules', ZoneId=zone, Rules=[body])
    print(mode, '✓', ','.join(want), '约 2～3 分钟后各节点生效')
    return 0


if __name__ == '__main__':
    sys.exit(main())
