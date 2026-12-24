#!/usr/bin/env python3
"""免费 zone（openguji.com）规则「疑似爬虫先点继续」：符合爬虫特征的条目页／阅读页请求，直接在边缘回一张提示页，读者点「继续阅读」就能进。

起因：12-22 起一只大陆分散爬虫，每小时约 80 万次、五千多个运营商 IP，按 IP 段拦不住。它的特征是（三条同时满足才算）：
  1. UA 恰好是「Windows 10 ＋ 纯 Chrome 120～154 整数版本」（12-24 时真 Chrome 已是 158～160；360 等浏览器也会用这种 UA，所以不能直接拒绝）；
  2. 不带 Referer（从搜索引擎或站内点进来的读者都带）；
  3. 直接打开 /item/… 或 /read/…。
提示页里的链接指向当前网址，点击后请求自带 Referer，不再符合第 2 条，直接放行：不用 cookie、不用 JS、不改网址、不回源。

环境变量：MODE=show|apply|disable|delete，HOSTS=逗号分隔（默认只有测试站；正式站开关要 Sheldon 点头），
TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。每个域名一条规则，免费套餐规则总数上限 20。
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hosts  # noqa: E402  域名唯一来源 config/hosts.json

PREFIX = '疑似爬虫先点继续: '
PAGE_NAME = '疑似爬虫提示页'
STATUS = 403
UA_RE = (r'^Mozilla/5[.]0 [(]Windows NT 10[.]0; Win64; x64[)] AppleWebKit/537[.]36 [(]KHTML, like Gecko[)] '
         r'Chrome/1([234][0-9]|5[0-4])[.]0[.]0[.]0 Safari/537[.]36$')
PATH_RE = '^/(item|read)/'
REFERER = "${http.request.headers['referer']}"
NO_REFERER = [f'not {REFERER} exists', f'not {REFERER} exist', f"not {REFERER} matches '.+'"]  # 依次试，接口收哪种用哪种
HTML = """<!DOCTYPE html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>请点一下继续 · 开源古籍</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf7f0;color:#2b2622;font:17px/1.8 serif}
main{max-width:26em;padding:2em;text-align:center}a.go{display:inline-block;margin:1em 0;padding:.6em 2em;background:#7a2e1f;color:#fff;border-radius:6px;text-decoration:none}
small{color:#6b625a}</style></head>
<body><main><h1 style="font-size:1.4em">开源古籍</h1>
<p>近来有程序大量自动抓取本站，您的浏览器标识恰好与它相同。点一下就可以继续阅读。</p>
<a class="go" href="">继续阅读</a>
<p><small>需要整批数据，请到 <a href="https://github.com/open-guji">GitHub</a> 下载，不必逐页抓取。</small></p></main></body></html>
"""


def is_gated(ua, referer, path):
    """和边缘规则同一套条件，给测试和核对用。"""
    return bool(re.search(UA_RE, ua or '') and not referer and re.search(PATH_RE, path))


def rule(host, page_id, no_referer, status='enable'):
    cond = (f"${{http.request.host}} in ['{host}'] and ${{http.request.uri.path}} matches '{PATH_RE}'"
            f" and ${{http.request.headers['user-agent']}} matches '{UA_RE}' and {no_referer}")
    return {'RuleName': PREFIX + host, 'Status': status, 'Branches': [{'Condition': cond, 'Actions': [
        {'Name': 'HTTPResponse', 'HTTPResponseParameters': {'StatusCode': STATUS, 'ResponsePage': page_id}}]}]}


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
    mine = {r['RuleName']: r for r in rules if r['RuleName'].startswith(PREFIX)}
    print(f'规则总数 {len(rules)}（上限 20），本类 {len(mine)}')
    for r in rules:
        print(f"  [{r.get('Status')}] {r['RuleName']}")
    if mode == 'show':
        return 0
    if mode == 'delete':
        for h in want:
            r = mine.get(PREFIX + h)
            if r:
                call('DeleteL7AccRules', ZoneId=zone, RuleIds=[r['RuleId']])
            print('已删' if r else '本来就没有', h)
        return 0
    if mode not in ('apply', 'disable'):
        sys.exit(f'不认识的 MODE：{mode}')

    pages = [p for p in call('DescribeCustomErrorPages', ZoneId=zone, Limit=100, Offset=0).get('ErrorPages') or [] if p.get('Name') == PAGE_NAME]
    if pages:
        page_id = pages[0]['PageId']
        call('ModifyCustomErrorPage', ZoneId=zone, PageId=page_id, ContentType='text/html', Content=HTML)
    else:
        page_id = call('CreateCustomizeErrorPage', ZoneId=zone, Name=PAGE_NAME, ContentType='text/html', Content=HTML)['PageId']
    print('提示页', page_id)
    for h in want:
        old, err = mine.get(PREFIX + h), None
        for nr in NO_REFERER:
            body = rule(h, page_id, nr, 'enable' if mode == 'apply' else 'disable')
            try:
                if old:
                    call('ModifyL7AccRule', ZoneId=zone, Rule=dict(body, RuleId=old['RuleId']))
                else:
                    call('CreateL7AccRules', ZoneId=zone, Rules=[body])
                print(mode, '✓', h, '条件：', body['Branches'][0]['Condition'])
                break
            except Exception as e:  # noqa: BLE001
                err = str(e)[:300]
                print('条件写法被拒：', nr, '→', err)
        else:
            sys.exit(f'{h} 没改成：{err}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
