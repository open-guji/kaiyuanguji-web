#!/usr/bin/env python3
"""免费 EdgeOne 站点（EDGEONE_DATA_ZONE_ID，openguji.com：www／data／staging）按 IP 段拦爬虫：站点级「基础访问管控」规则，动作 Deny。

用法（MODE=show／plan／add／remove，NAME=规则名，CIDRS=逗号分隔的 IP 段）：
    MODE=show                                   列出现有自定义规则
    MODE=plan   NAME=… CIDRS=…                  只看会改成什么，不改
    MODE=add    NAME=… CIDRS=…                  加一条（同名已存在则拒绝）
    MODE=remove NAME=…                          删掉这一条（回滚）

ModifySecurityPolicy 的 CustomRules 是整表覆盖：列表里没带上的旧规则会被删。所以先读全部旧规则、原样带 Id 写回，写完再读一遍核对。
免费站点自定义规则最多 5 条，每条只能有一个条件。拦谁要先给证据、由 Sheldon 点头。
需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。"""
import ipaddress
import json
import os
import sys

MAX_RULES = 5
MIN_PREFIX = 16   # 比 /16 还大的段不许整段拦


def parse_cidrs(text):
    nets = [ipaddress.ip_network(x.strip()) for x in (text or '').split(',') if x.strip()]
    if not nets:
        raise ValueError('CIDRS 为空')
    for n in nets:
        if n.version != 4 or n.prefixlen < MIN_PREFIX:
            raise ValueError(f'{n} 不接受：只收 IPv4，且前缀不短于 /{MIN_PREFIX}')
    return [str(n) for n in nets]


def strip(o):
    """去掉读回结果里的空值，写回时不带。"""
    if isinstance(o, dict):
        d = {k: strip(v) for k, v in o.items()}
        return {k: v for k, v in d.items() if v not in (None, '', {}, [])}
    if isinstance(o, list):
        return [strip(v) for v in o]
    return o


def new_rule(name, cidrs):
    ips = ','.join(f"'{c}'" for c in cidrs)
    return {'Name': name, 'Condition': '${http.request.ip} in [' + ips + ']', 'Action': {'Name': 'Deny'},
            'Enabled': 'on', 'RuleType': 'BasicAccessRule'}


def with_added(rules, name, cidrs):
    if not name:
        raise ValueError('NAME 为空')
    if any(r.get('Name') == name for r in rules):
        raise ValueError(f'已有同名规则：{name}')
    if len(rules) >= MAX_RULES:
        raise ValueError(f'已有 {len(rules)} 条，免费站点最多 {MAX_RULES} 条')
    return [strip(r) for r in rules] + [new_rule(name, cidrs)]


def with_removed(rules, name):
    hit = [r for r in rules if r.get('Name') == name]
    if len(hit) != 1:
        raise ValueError(f'规则「{name}」匹配到 {len(hit)} 条')
    return [strip(r) for r in rules if r.get('Name') != name]


def same_rules(before, after):
    """旧规则（按 Id）是否一条不少、内容没变。返回有出入的 Id。"""
    now = {r.get('Id'): strip(r) for r in after}
    return [r.get('Id') for r in before if now.get(r.get('Id')) != strip(r)]


def unordered(o):
    """列表按内容排序：接口每次返回托管规则明细的顺序都不同，不排序会误报「变了」。"""
    if isinstance(o, dict):
        return {k: unordered(v) for k, v in o.items()}
    if isinstance(o, list):
        return sorted((unordered(v) for v in o), key=lambda v: json.dumps(v, sort_keys=True))
    return o


def other_changes(before, after):
    """自定义规则以外的防护配置（托管规则、HTTP DDoS、Bot 等）改前改后不一样的键。"""
    a, b = unordered(strip(before)), unordered(strip(after))
    return sorted(k for k in set(a) | set(b) if k != 'CustomRules' and a.get(k) != b.get(k))


def show(rules):
    for r in rules:
        print(f"  [{r.get('Enabled')}] {r.get('Name')}  {r.get('Condition')}  → {(r.get('Action') or {}).get('Name')}  {r.get('RuleType')}")
    print(f'  共 {len(rules)} 条（上限 {MAX_RULES}）')


def main():
    from tencentcloud.common import credential
    from tencentcloud.teo.v20220901 import models, teo_client
    client = teo_client.TeoClient(credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')
    zone = os.environ['EDGEONE_DATA_ZONE_ID']
    mode, name = os.environ.get('MODE') or 'show', (os.environ.get('NAME') or '').strip()

    def call(api, **params):
        req = getattr(models, api + 'Request')()
        req.from_json_string(json.dumps(params))
        return json.loads(getattr(client, api)(req).to_json_string())

    def read():
        policy = call('DescribeSecurityPolicy', ZoneId=zone, Entity='ZoneDefaultPolicy').get('SecurityPolicy')
        if not policy:
            sys.exit('读不到安全策略，不动')
        rules = (policy.get('CustomRules') or {}).get('Rules') or []
        return policy, [r for r in rules if r.get('RuleType') != 'ManagedAccessRule']   # 专家定制规则仅出参支持，不能写回

    policy_before, before = read()
    print('现有规则：')
    show(before)
    if mode == 'show':
        return
    if mode in ('plan', 'add'):
        want = with_added(before, name, parse_cidrs(os.environ.get('CIDRS')))
    elif mode == 'remove':
        want = with_removed(before, name)
    else:
        sys.exit(f'不认识的 MODE：{mode}')
    print('改成：')
    show(want)
    if mode == 'plan':
        return
    # SecurityConfig 是旧版参数，接口仍要求必传；给空对象，各子项「为空则沿用现有配置」。
    call('ModifySecurityPolicy', ZoneId=zone, Entity='ZoneDefaultPolicy', SecurityConfig={},
         SecurityPolicy={'CustomRules': {'Rules': want}})
    policy_after, after = read()
    print('改后读回：')
    show(after)
    bad = same_rules([r for r in before if not (mode == 'remove' and r.get('Name') == name)], after)
    if bad or len(after) != len(want) or any(r.get('Name') == name for r in after) != (mode == 'add'):
        sys.exit(f'✗ 读回与预期不符，旧规则有出入的 Id：{bad}')
    changed = other_changes(policy_before, policy_after)
    if changed:
        sys.exit(f'✗ 其余防护配置也变了：{changed}')
    print('✓ 完成，其余规则与防护配置未变')


if __name__ == '__main__':
    main()
