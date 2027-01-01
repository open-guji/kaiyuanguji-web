#!/usr/bin/env python3
"""免费 zone（openguji.com）上「不走边缘函数」的缓存层规则：幂等地建／改／删。

环境变量：MODE=show|apply|delete，HOSTS=逗号分隔（默认只有测试站；域名取自 config/hosts.json），
TENCENT_SECRET_ID／TENCENT_SECRET_KEY。sitemap 回源的数据站域名也取自 hosts.json。
规则名一律以「退函数:」开头，delete 只删这一类，别的规则不碰。

规则（取代原 Next 中间件里的改写，见 docs/edge-functions-exit.md；两个域名共用，一共 2 条——免费套餐规则总数上限 20）：
  · index：/index、/index/ → 回源路径换成 /index-home
  · sitemap：/sitemap-index.xml 与 /sitemaps/<名>.xml → 回源改到数据站（HTTPS 443、Host 同数据站），
    索引路径换成 /sitemaps/sitemap-index.xml，缓存 6 小时
  · search（只在设了 SEARCH_ORIGIN 时才建；12-24 起）：/api/search、/api/fulltext → 回源到上海搜索机的小服务
    （HTTPS 自签、端口 SEARCH_ORIGIN_PORT，默认 7700），并加专用密钥头 X-Kyg-Edge（值取环境变量 EDGE_PROXY_SECRET，
    来自 Actions secret，不进仓、不进日志）；小服务头不对就 403。这样搜索、全文不再经过边缘函数。
条件语法只能：host/path 用 `in [...]`、`matches '<正则>'`；没有 `like`，也没有 query 条件（实测）。
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import hosts  # noqa: E402  域名唯一来源 config/hosts.json

from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

ZONE = 'zone-3wfs8gj6odh7'
PREFIX = '退函数: '
DATA_HOST = hosts.DATA_ORIGIN.split('://', 1)[1]
HOSTS = [h for h in os.environ.get('HOSTS', hosts.STAGING_ORIGIN.split('://', 1)[1]).split(',') if h]
# 搜索回源规则的域名单独给（先只开测试站，验过再加 www）；不给就跟 HOSTS 一样
SEARCH_HOSTS = [h for h in os.environ.get('SEARCH_HOSTS', '').split(',') if h] or HOSTS
# 搜索回源只对这些国家／地区的访客生效（ISO 两位码，逗号分隔；空＝所有访客）。
# 12-31 实测：海外节点回源上海约一半 522，大陆节点首字节 75–200ms，所以先只给大陆（CN）
SEARCH_COUNTRIES = [c for c in os.environ.get('SEARCH_COUNTRIES', '').split(',') if c]
MODE = os.environ.get('MODE', 'show')
SEARCH_ORIGIN = os.environ.get('SEARCH_ORIGIN', '').strip()
SEARCH_PORT = int(os.environ.get('SEARCH_ORIGIN_PORT', '7700') or 7700)
EDGE_SECRET = os.environ.get('EDGE_PROXY_SECRET', '')
SEARCH_PATHS = ['/api/search', '/api/fulltext']

client = teo_client.TeoClient(
    credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')


def call(name, **params):
    req = getattr(models, name + 'Request')()
    req.from_json_string(json.dumps(params))
    try:
        return json.loads(getattr(client, name)(req).to_json_string())
    except Exception as e:  # noqa: BLE001
        return {'error': str(e)[:500]}


def to_data_origin():
    return [
        {'Name': 'ModifyOrigin', 'ModifyOriginParameters': {
            'OriginType': 'IPDomain', 'Origin': DATA_HOST, 'OriginProtocol': 'https', 'HTTPSOriginPort': 443}},
        {'Name': 'HostHeader', 'HostHeaderParameters': {'Action': 'custom', 'ServerName': DATA_HOST}},
    ]


def cache_6h():
    return {'Name': 'Cache', 'CacheParameters': {
        'CustomTime': {'Switch': 'on', 'IgnoreCacheControl': 'on', 'CacheTime': 21600}}}


def desired(hosts):
    """两条规则，两个域名共用（免费套餐规则总数上限 20，每条规则只能一个分支）"""
    h = "${http.request.host} in [%s]" % ', '.join("'%s'" % x for x in hosts)
    name = PREFIX + ','.join(hosts)
    return [
        {'RuleName': name + ' index', 'Status': 'enable', 'Branches': [{
            'Condition': h + " and ${http.request.uri.path} in ['/index', '/index/']",
            'Actions': [{'Name': 'UpstreamURLRewrite', 'UpstreamURLRewriteParameters': {
                'Type': 'Path', 'Action': 'replace', 'Value': '/index-home'}}]}]},
        {'RuleName': name + ' sitemap', 'Status': 'enable', 'Branches': [{
            'Condition': h + " and ${http.request.uri.path} matches '^/(sitemap-index[.]xml|sitemaps/[a-z0-9-]+[.]xml)$'",
            'Actions': to_data_origin() + [
                {'Name': 'UpstreamURLRewrite', 'UpstreamURLRewriteParameters': {
                    'Type': 'Path', 'Action': 'regexReplace', 'Regex': '^/sitemap-index[.]xml$',
                    'Value': '/sitemaps/sitemap-index.xml'}},
                cache_6h()]}]},
    ] + search_rules()


def search_rules():
    if not SEARCH_ORIGIN:
        return []
    h = "${http.request.host} in [%s]" % ', '.join("'%s'" % x for x in SEARCH_HOSTS)
    name = PREFIX + ','.join(SEARCH_HOSTS)
    if not EDGE_SECRET:
        sys.exit('设了 SEARCH_ORIGIN 就必须带 EDGE_PROXY_SECRET')
    print('::add-mask::' + EDGE_SECRET)
    paths = ', '.join("'%s'" % p for p in SEARCH_PATHS)
    if SEARCH_COUNTRIES:
        h += " and ${http.request.ip.country} in [%s]" % ', '.join("'%s'" % c for c in SEARCH_COUNTRIES)
    return [{'RuleName': name + ' search', 'Status': 'enable', 'Branches': [{
        'Condition': h + ' and ${http.request.uri.path} in [%s]' % paths,
        'Actions': [
            {'Name': 'ModifyOrigin', 'ModifyOriginParameters': {
                'OriginType': 'IPDomain', 'Origin': SEARCH_ORIGIN, 'OriginProtocol': 'https',
                'HTTPSOriginPort': SEARCH_PORT}},
            {'Name': 'HostHeader', 'HostHeaderParameters': {'Action': 'custom', 'ServerName': hosts.API_ORIGIN.split('://', 1)[1]}},
            {'Name': 'ModifyRequestHeader', 'ModifyRequestHeaderParameters': {'HeaderActions': [
                {'Action': 'set', 'Name': 'X-Kyg-Edge', 'Value': EDGE_SECRET}]}},
        ]}]}]


def main():
    rules = call('DescribeL7AccRules', ZoneId=ZONE, Limit=100, Offset=0).get('Rules', [])
    mine = {r['RuleName']: r['RuleId'] for r in rules if r['RuleName'].startswith(PREFIX)}
    print('规则总数', len(rules), '其中本类', len(mine))
    want = desired(HOSTS)
    if MODE == 'show':
        for r in rules:
            print(r['RuleId'], r['RuleName'], r.get('Status'))
        return 0
    if MODE == 'delete':
        names = {r['RuleName'] for r in want} | {PREFIX + ','.join(SEARCH_HOSTS) + ' search'}
        for n, rid in mine.items():
            if n in names:
                print('删除', n, json.dumps(call('DeleteL7AccRules', ZoneId=ZONE, RuleIds=[rid]), ensure_ascii=False)[:200])
        return 0
    bad = 0
    for r in want:
        # 搜索规则换域名组合时原地改名（规则槽已满 20，不能先建后删）
        same = mine.get(r['RuleName']) or next(
            (rid for n, rid in mine.items() if r['RuleName'].endswith(' search') and n.endswith(' search')), None)
        if same:
            res = call('ModifyL7AccRule', ZoneId=ZONE, Rule=dict(r, RuleId=same))
        else:
            res = call('CreateL7AccRules', ZoneId=ZONE, Rules=[r])
        print('应用', r['RuleName'], json.dumps(res, ensure_ascii=False)[:300])
        bad += 'error' in res
    if not bad:  # 规则名变了（改了域名组合）的旧规则：新规则建好以后再清，中间不留空窗
        keep = {r['RuleName'] for r in want}
        for n, rid in mine.items():
            if n.endswith(' search') and not SEARCH_ORIGIN:
                continue  # 没带搜索回源参数的 apply 不碰已有的搜索规则
            if n not in keep and not n.endswith(' search'):  # 搜索规则已原地改名，不在这里清
                print('清理旧版', n, json.dumps(call('DeleteL7AccRules', ZoneId=ZONE, RuleIds=[rid]), ensure_ascii=False)[:120])
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
