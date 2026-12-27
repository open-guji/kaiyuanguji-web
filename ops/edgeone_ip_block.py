#!/usr/bin/env python3
"""免费 EdgeOne 站点（EDGEONE_DATA_ZONE_ID，openguji.com：www／data／staging）找出并按 IP 段拦爬虫：站点级「基础访问管控」规则，动作 Deny。

用法（MODE=scan／show／plan／add／append／remove，NAME=规则名，CIDRS=逗号分隔的 IP 段）：
    MODE=scan                                   只读：最近 3 个整点小时按网段统计，标出够拦截标准的
    MODE=show                                   列出现有自定义规则
    MODE=plan   NAME=… CIDRS=…                  只看会改成什么，不改（同名规则已在就当 append）
    MODE=add    NAME=… CIDRS=…                  加一条（同名已存在则拒绝）
    MODE=append NAME=… CIDRS=…                  往已有的一条里加 IP 段（规则最多 5 条，新爬虫优先用这个）
    MODE=remove NAME=…                          删掉这一条（回滚）
    MODE=ai-allow／ai-deny                        免费站点自带的「AI 爬虫控制」关／开（开＝一刀切，连 AI 搜索和读者让 AI 打开网页也拒；Sheldon 12-27 定：放开）
    MODE=ua-plan／ua-add NAME=… UA=…            按 UA 整串相等拦（Deny），多个 UA 用「 || 」隔开：只给「UA 固定、不是真人浏览器」的脚本用，例如 Playwright 默认 UA；
                                                IP 段规则优先，UA 规则占同一个 5 条上限

拦截标准（Sheldon 2026-12-22 定：同类机房爬虫直接拦、事后报告）：同一机房网段一小时超过 5 万次，并且不是搜索引擎、不是自己的机器或函数（含跑部署验收的 GitHub 机器）。
够不上标准的、归属查不清的，先拿数据问他。PROTECTED 里的网段脚本一律拒收。

ModifySecurityPolicy 的 CustomRules 是整表覆盖：列表里没带上的旧规则会被删。所以先读全部旧规则、原样带 Id 写回，写完再读一遍核对。
免费站点自定义规则最多 5 条，每条只能有一个条件（一个条件里可以列多个 IP 段）。
SITE=free（默认）是上面的免费站点；SITE=pages 是付费 Pages（裸域、旧域名、origin 等不经免费站点的入口）。
需要 TENCENT_SECRET_ID／TENCENT_SECRET_KEY、EDGEONE_DATA_ZONE_ID。"""
import collections
import datetime as dt
import ipaddress
import json
import os
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

MAX_RULES = 5
PAGES_ZONE = 'zone-3l07bqnx3ems'   # 付费 Pages 所在站点
MIN_PREFIX = 16   # 比 /16 还大的段不许整段拦
HOURLY_LIMIT = 50_000   # 拦截标准：同一网段一小时的请求数
# 不许拦的网段：与其中任何一个有重叠就拒绝
PROTECTED = {
    '170.106.66.156/32': '美国服务器', '124.223.58.113/32': '上海搜索机',
    '43.128.0.0/10': '腾讯云海外，自己的渲染函数和 EdgeOne 节点都在里面', '101.32.0.0/15': '腾讯云海外，自己的渲染函数和 EdgeOne 节点都在里面',
    '66.249.64.0/19': 'Googlebot', '17.0.0.0/8': 'Applebot', '40.77.0.0/16': 'Bingbot', '157.55.39.0/24': 'Bingbot', '207.46.13.0/24': 'Bingbot',
    '220.181.108.0/24': '百度蜘蛛', '116.179.32.0/24': '百度蜘蛛', '180.76.15.0/24': '百度蜘蛛',
}


def protected(net):
    return next((f'{who}（{c}）' for c, who in PROTECTED.items() if net.overlaps(ipaddress.ip_network(c))), None)


def parse_cidrs(text):
    nets = [ipaddress.ip_network(x.strip()) for x in (text or '').split(',') if x.strip()]
    if not nets:
        raise ValueError('CIDRS 为空')
    for n in nets:
        if n.version != 4 or n.prefixlen < MIN_PREFIX:
            raise ValueError(f'{n} 不接受：只收 IPv4，且前缀不短于 /{MIN_PREFIX}')
        why = protected(n)
        if why:
            raise ValueError(f'{n} 不许拦：{why}')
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


def ua_rule(name, text):
    """按 UA 整串相等拦（基础访问管控不认 matches，实测 12-25 InvalidParameter；用 in ['…']）。多个 UA 用「 || 」隔开，合成一条规则。"""
    uas = (text or '').split(' || ')
    for ua in uas:
        if len(ua) < 40 or ua != ua.strip():
            raise ValueError('UA 必须是完整的一整串（≥40 字符），免得误伤真人浏览器')
        if "'" in ua or '\\' in ua:
            raise ValueError("UA 不能含单引号或反斜杠")
    names = ','.join(f"'{ua}'" for ua in uas)
    return {'Name': name, 'Condition': "${http.request.headers['user-agent']} in [" + names + "]", 'Action': {'Name': 'Deny'},
            'Enabled': 'on', 'RuleType': 'BasicAccessRule'}


def with_ua_added(rules, name, ua):
    if not name:
        raise ValueError('NAME 为空')
    if any(r.get('Name') == name for r in rules):
        raise ValueError(f'已有同名规则：{name}')
    if len(rules) >= MAX_RULES:
        raise ValueError(f'已有 {len(rules)} 条，免费站点最多 {MAX_RULES} 条')
    return [strip(r) for r in rules] + [ua_rule(name, ua)]


def with_added(rules, name, cidrs):
    if not name:
        raise ValueError('NAME 为空')
    if any(r.get('Name') == name for r in rules):
        raise ValueError(f'已有同名规则：{name}')
    if len(rules) >= MAX_RULES:
        raise ValueError(f'已有 {len(rules)} 条，免费站点最多 {MAX_RULES} 条')
    return [strip(r) for r in rules] + [new_rule(name, cidrs)]


def rule_cidrs(rule):
    """规则条件里的 IP 段；不是「客户端 IP in [...]」这种条件就返回 None。"""
    m = re.fullmatch(r"\$\{http\.request\.ip\} in \[([^\]]*)\]", (rule.get('Condition') or '').strip())
    return re.findall(r"'([^']+)'", m[1]) if m else None


def with_appended(rules, name, cidrs):
    hit = [r for r in rules if r.get('Name') == name]
    if len(hit) != 1:
        raise ValueError(f'规则「{name}」匹配到 {len(hit)} 条')
    old = rule_cidrs(hit[0])
    if old is None:
        raise ValueError(f'规则「{name}」不是 IP 段规则，不能追加')
    new = [c for c in cidrs if c not in old]
    if not new:
        raise ValueError('这些 IP 段都已在规则里')
    return [strip(dict(r, Condition=new_rule(name, old + new)['Condition'])) if r is hit[0] else strip(r) for r in rules]


def segments(ips):
    """{IP: 次数} 按 /16 归堆，每堆收成能包住其中全部 IP 的最小网段。返回 [(网段, 次数, IP 数)]，次数多的在前。"""
    groups = collections.defaultdict(dict)
    for ip, n in ips.items():
        a = ipaddress.ip_address(ip)
        if a.version == 4:
            groups[int(a) >> 16][int(a)] = n
    out = []
    for g in groups.values():
        lo, hi = min(g), max(g)
        prefix = 32 - (lo ^ hi).bit_length()
        out.append((ipaddress.ip_network((lo, prefix), strict=False), sum(g.values()), len(g)))
    return sorted(out, key=lambda x: -x[1])


def merge_max(parts):
    """合并各地区的 {IP: 次数}。省份排行里也有外国的省州，同一个 IP 会在国家和省份两边各出现一次，所以取大、不相加。"""
    out = {}
    for part in parts:
        for ip, n in part.items():
            out[ip] = max(n, out.get(ip, 0))
    return out


def owner(net):
    """网段归属（RDAP，公开登记信息，ARIN 会转到管这一段的机构；rdap.org 作备用）；查不到写明原因。"""
    err = ''
    for base in ('https://rdap.arin.net/registry/ip/', 'https://rdap.org/ip/'):
        try:
            req = urllib.request.Request(base + str(net.network_address), headers={'User-Agent': 'curl/8'})
            d = json.load(urllib.request.urlopen(req, timeout=12))
            desc = ((d.get('remarks') or [{}])[0].get('description') or [''])[0]
            return ' '.join(x for x in (d.get('name'), d.get('country'), desc) if x)[:90]
        except Exception as e:  # noqa: BLE001 — 只是给人看的附注
            err = f'查不到（{type(e).__name__} {str(e)[:60]}）'
    return err


def scan(call, zone, rules):
    """最近 3 个整点小时，按国家（大陆再按省）取客户端 IP 前 1000 名，归成网段。接口只给前 1000 名，所以次数只会少算、不会多算。"""
    end = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    top_hour = end.replace(minute=0, second=0)
    windows = [(top_hour - dt.timedelta(hours=i), top_hour - dt.timedelta(hours=i - 1)) for i in (3, 2, 1)]
    if end - top_hour >= dt.timedelta(minutes=20):
        windows.append((top_hour, end))
    fmt = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')  # noqa: E731

    def top(window, metric, limit, **flt):
        r = call('DescribeTopL7AnalysisData', StartTime=fmt(window[0]), EndTime=fmt(window[1]), MetricName=metric, Limit=limit, ZoneIds=[zone],
                 Filters=[{'Key': k, 'Operator': 'equals', 'Value': v} for k, v in flt.items()])
        return {x['Key']: x['Value'] for d in r.get('Data') or [] for x in d.get('DetailData') or []}

    blocked = [ipaddress.ip_network(c) for r in rules if r.get('Enabled') == 'on' for c in rule_cidrs(r) or []]
    found = {}
    for w in windows:
        parts = [('country', c) for c, n in top(w, 'l7Flow_request_country', 30).items() if n >= HOURLY_LIMIT / 5 and c != 'CN']
        parts += [('province', p) for p, n in top(w, 'l7Flow_request_province', 40).items() if n >= HOURLY_LIMIT / 5]
        with ThreadPoolExecutor(4) as ex:
            ips = merge_max(ex.map(lambda kv: top(w, 'l7Flow_request_sip', 1000, **{kv[0]: [kv[1]]}), parts))
        rate = 3600 / (w[1] - w[0]).total_seconds()
        print(f'\n{fmt(w[0])[5:16]} 起（UTC），总请求约 {sum(top(w, "l7Flow_request_country", 200).values()):,}；网段前 8 名：')
        for net, n, k in segments(ips)[:8]:
            per_hour = int(n * rate)
            hit = per_hour > HOURLY_LIMIT
            state = '已拦' if any(net.subnet_of(b) for b in blocked) else (protected(net) or '')
            print(f'  {str(net):20} {n:>9,} 次  {k:>4} 个 IP  折合每小时 {per_hour:,}  {state}{"  ← 够标准" if hit and not state else ""}')
            if hit and not state:
                if per_hour > found.get(net, (0,))[0]:
                    found[net] = (per_hour, w, sorted((i for i in ips if ipaddress.ip_address(i) in net), key=lambda i: -ips[i])[:20])
    print('\n最近一段前 5 名的归属：')
    for net, _, _ in segments(ips)[:5]:
        print(f'  {str(net):20} {owner(net)}')
    print('\n够标准的网段（拦之前核对归属：是机房、不是搜索引擎）：' if found else '\n没有够标准的网段。')
    for net, (n, w, busiest) in found.items():
        print(f'  {net}  每小时约 {n:,}  归属：{owner(net)}')
        hosts = top(w, 'l7Flow_request_domain', 5, clientIp=busiest)
        print('    访问的域名：' + '，'.join(f'{k} {v:,}' for k, v in hosts.items()))
        for ua, v in top(w, 'l7Flow_request_ua', 4, clientIp=busiest).items():
            print(f'    UA {v:>9,}  {ua[:150]}')
        if any(h.startswith('staging.') for h in hosts):
            print('    ⚠ 访问了测试站，多半是自己的部署验收（GitHub 的机器），先对照当时的 Deploy to EdgeOne，不要直接拦')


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


def ai_deny(policy):
    ai = ((policy.get('BotManagementLite') or {}).get('AICrawlerDetection')) or {}
    return ai.get('Enabled') == 'on' and (ai.get('Action') or {}).get('Name') == 'Deny'


def show(rules):
    for r in rules:
        print(f"  [{r.get('Enabled')}] {r.get('Name')}  {r.get('Condition')}  → {(r.get('Action') or {}).get('Name')}  {r.get('RuleType')}")
    print(f'  共 {len(rules)} 条（上限 {MAX_RULES}）')


def main():
    from tencentcloud.common import credential
    from tencentcloud.teo.v20220901 import models, teo_client
    client = teo_client.TeoClient(credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY']), '')
    zone = {'free': os.environ['EDGEONE_DATA_ZONE_ID'], 'pages': PAGES_ZONE}[os.environ.get('SITE') or 'free']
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
    print('AI 爬虫控制：', '拒绝' if ai_deny(policy_before) else '放行')
    if mode == 'show':
        return
    if mode in ('ai-allow', 'ai-deny'):
        lite = strip(policy_before.get('BotManagementLite') or {})
        lite['AICrawlerDetection'] = {'Enabled': 'on', 'Action': {'Name': 'Deny'}} if mode == 'ai-deny' else {'Enabled': 'off'}
        call('ModifySecurityPolicy', ZoneId=zone, Entity='ZoneDefaultPolicy', SecurityConfig={}, SecurityPolicy={'BotManagementLite': lite})
        policy_after, after = read()
        changed = [k for k in other_changes(policy_before, policy_after) if k != 'BotManagementLite']
        if ai_deny(policy_after) != (mode == 'ai-deny') or same_rules(before, after) or len(before) != len(after) or changed:
            sys.exit(f'✗ 读回与预期不符，变了的配置：{changed}')
        print('✓ 完成，AI 爬虫控制：', '拒绝' if ai_deny(policy_after) else '放行', '；其余规则与防护配置未变')
        return
    if mode == 'scan':
        return scan(call, zone, before)
    exists = any(r.get('Name') == name for r in before)
    if mode == 'append' or (mode == 'plan' and exists):
        want = with_appended(before, name, parse_cidrs(os.environ.get('CIDRS')))
    elif mode in ('ua-plan', 'ua-add'):
        want = with_ua_added(before, name, os.environ.get('UA') or '')
    elif mode in ('plan', 'add'):
        want = with_added(before, name, parse_cidrs(os.environ.get('CIDRS')))
    elif mode == 'remove':
        want = with_removed(before, name)
    else:
        sys.exit(f'不认识的 MODE：{mode}')
    print('改成：')
    show(want)
    if mode in ('plan', 'ua-plan'):
        return
    # SecurityConfig 是旧版参数，接口仍要求必传；给空对象，各子项「为空则沿用现有配置」。
    call('ModifySecurityPolicy', ZoneId=zone, Entity='ZoneDefaultPolicy', SecurityConfig={},
         SecurityPolicy={'CustomRules': {'Rules': want}})
    policy_after, after = read()
    print('改后读回：')
    show(after)
    bad = same_rules([r for r in before if not (mode in ('remove', 'append') and r.get('Name') == name)], after)
    got = {r.get('Name'): r.get('Condition') for r in after}
    if bad or got != {r.get('Name'): r.get('Condition') for r in want}:
        sys.exit(f'✗ 读回与预期不符，旧规则有出入的 Id：{bad}')
    changed = other_changes(policy_before, policy_after)
    if changed:
        sys.exit(f'✗ 其余防护配置也变了：{changed}')
    print('✓ 完成，其余规则与防护配置未变')


if __name__ == '__main__':
    main()
