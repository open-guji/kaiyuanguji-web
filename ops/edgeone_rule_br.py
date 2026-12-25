#!/usr/bin/env python3
"""免费 zone（openguji.com）规则「data 域名 br 回源」：支持 br 的请求，回源改取 COS 里的压缩版 `_br/<原路径>`。

为什么与怎么做见 docs/cos-precompress.md。压缩版由发布脚本写（nextjs/scripts/lib/cos-client.mjs），
**规则开着时开关 PRECOMPRESS 不能关**，否则支持 br 的客户端读到旧内容。停用或删掉这条规则即回到原状。
路径范围必须和 cos-client.mjs 的 VARIANT_SCOPE 一致（ops/tests/test_edgeone_rule_br.py 核对）。

环境变量：MODE=show|apply|disable|delete，TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hosts  # noqa: E402  域名唯一来源 config/hosts.json

NAME = 'data 域名 br 回源'
PATH_RE = r'^/(current/items|v)/.+[.]json$'
PREFIX = '/_br'


def rule(status='enable'):
    host = hosts.DATA_ORIGIN.split('://', 1)[1]
    cond = (f"${{http.request.host}} in ['{host}'] and ${{http.request.uri.path}} matches '{PATH_RE}'"
            f" and ${{http.request.headers['accept-encoding']}} matches 'br'")
    return {'RuleName': NAME, 'Status': status, 'Branches': [{'Condition': cond, 'Actions': [
        {'Name': 'UpstreamURLRewrite', 'UpstreamURLRewriteParameters': {
            'Type': 'Path', 'Action': 'regexReplace', 'Regex': '^/(.*)$', 'Value': PREFIX + '/$1'}}]}]}


def main():
    from tencentcloud.common import credential
    from tencentcloud.teo.v20220901 import models, teo_client
    client = teo_client.TeoClient(credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')
    zone = os.environ['EDGEONE_DATA_ZONE_ID']
    mode = os.environ.get('MODE', 'show')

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
    body = rule('enable' if mode == 'apply' else 'disable')
    if mine:
        call('ModifyL7AccRule', ZoneId=zone, Rule=dict(body, RuleId=mine[0]['RuleId']))
    else:
        call('CreateL7AccRules', ZoneId=zone, Rules=[body])
    print(mode, '✓ 约 2～3 分钟后各节点生效')
    return 0


if __name__ == '__main__':
    sys.exit(main())
