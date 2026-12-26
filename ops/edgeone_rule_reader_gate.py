#!/usr/bin/env python3
"""免费 zone（openguji.com）规则「疑似爬虫先点继续」：符合爬虫特征的条目页／阅读页请求，边缘 302 到静态提示页 /continue.html，读者点「继续阅读」就能进。

起因：12-22 起一只大陆分散爬虫，每小时约 80 万次、五千多个运营商 IP，按 IP 段拦不住。它的特征是（三条同时满足才算）：
  1. UA 恰好是「Windows 10 ＋ 纯 Chrome 120～154 整数版本」（12-24 时真 Chrome 已是 158～160；360 等浏览器也会用这种 UA，所以不能直接拒绝）；
     或者恰好是「Linux ＋ Chrome 156.0.0.0」：12-26 那只（一小时约 74 万次、2.6 万个 IP）；它不来的时段这个 UA 一次都没有；
  2. 不带 Referer（从搜索引擎或站内点进来的读者都带）；
  3. 直接打开 /item/… 或 /read/…。
原网址放在提示页的 # 后面（不发给服务器，全部跳转共用一份边缘缓存；12-24 起初用 ?p=，每个网址都要回源到付费 Pages），点击后请求自带 Referer，不再符合第 2 条，直接放行，不用 cookie。
免费站点不支持「HTTP 应答」动作（实测 FailedOperation），所以用跳转。规则改动约 2～3 分钟才在各节点生效。

环境变量：MODE=show|apply|disable|delete，HOSTS=逗号分隔（默认只有测试站；正式站开关要 Sheldon 点头），
TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。各域名合用一条规则（免费套餐规则总数上限 20，已快用满）；
HOSTS 写全要生效的域名，没写的就不再生效。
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
         r'|X11; Linux x86_64' + _KIT + r'156)[.]0[.]0[.]0 Safari/537[.]36$')
PATH_RE = '^/(item|read)/'
REFERER = "${http.request.headers['referer']}"


def is_gated(ua, referer, path):
    """和边缘规则同一套条件，给测试和核对用。"""
    return bool(re.search(UA_RE, ua or '') and not referer and re.search(PATH_RE, path))


def rule(want, status='enable'):
    names = ', '.join(f"'{h}'" for h in want)
    cond = (f"${{http.request.host}} in [{names}] and ${{http.request.method}} in ['GET'] and ${{http.request.uri.path}} matches '{PATH_RE}'"
            f" and ${{http.request.headers['user-agent']}} matches '{UA_RE}' and not {REFERER} exists")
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
    if not set(want) <= allowed:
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
    body = rule(want, 'enable' if mode == 'apply' else 'disable')
    if mine:
        call('ModifyL7AccRule', ZoneId=zone, Rule=dict(body, RuleId=mine[0]['RuleId']))
    else:
        call('CreateL7AccRules', ZoneId=zone, Rules=[body])
    print(mode, '✓', ','.join(want), '约 2～3 分钟后各节点生效')
    return 0


if __name__ == '__main__':
    sys.exit(main())
