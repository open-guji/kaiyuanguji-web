#!/usr/bin/env python3
"""镜像连通性分地区统计（只读）：前端探测镜像后，每个浏览器每 12 小时向数据站取一次 /_p/m-<ok|slow|fail>.json
（见 nextjs/src/lib/data-mirror.ts 的 reportReach）。本脚本用 EdgeOne 分析按「URL × 省份／国家」统计这三个文件的请求数，
得出各地区「能用镜像」的浏览器占比。第一个参数 = 回看小时数（默认 24）。需要 TENCENT_SECRET_ID／KEY、EDGEONE_DATA_ZONE_ID。"""
import json, os, sys, datetime
from tencentcloud.common import credential
from tencentcloud.teo.v20220901 import models, teo_client

hours = int(sys.argv[1]) if len(sys.argv) > 1 else 24
cred = credential.Credential(os.environ['TENCENT_SECRET_ID'], os.environ['TENCENT_SECRET_KEY'])
client = teo_client.TeoClient(cred, '')
end = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
start = end - datetime.timedelta(hours=hours)
fmt = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
zid = os.environ['EDGEONE_DATA_ZONE_ID']
KINDS = ('ok', 'slow', 'fail')
# EdgeOne 省份 ID → 名称（腾讯云日志服务文档「Chinese mainland provinces」表；0 其他、1 港澳台、-1 大陆以外）
PROVINCES = {
    '22': '北京', '1177': '天津', '1069': '河北', '146': '山西', '86': '内蒙古', '1464': '辽宁', '1445': '吉林', '145': '黑龙江',
    '1050': '上海', '120': '江苏', '1442': '浙江', '121': '安徽', '2': '福建', '1465': '江西', '122': '山东', '182': '河南',
    '1135': '湖北', '1466': '湖南', '4': '广东', '173': '广西', '1441': '海南', '1051': '重庆', '1068': '四川', '118': '贵州',
    '153': '云南', '1155': '西藏', '152': '陕西', '1208': '甘肃', '1467': '青海', '119': '宁夏', '1468': '新疆',
    '0': '其他', '1': '港澳台', '-1': '大陆以外',
}


def top(metric, kind, limit=60):
    req = models.DescribeTopL7AnalysisDataRequest()
    req.from_json_string(json.dumps(dict(
        StartTime=fmt(start), EndTime=fmt(end), MetricName=metric, Limit=limit, ZoneIds=[zid],
        Filters=[{'Key': 'url', 'Operator': 'equals', 'Value': [f'/_p/m-{kind}.json']}])))
    try:
        r = json.loads(client.DescribeTopL7AnalysisData(req).to_json_string())
    except Exception as e:
        print(f'  [{metric} {kind}] 取不到：{str(e)[:200]}')
        return {}
    out = {}
    for d in (r.get('Data') or [{}]):
        for it in (d.get('DetailData') or []):
            out[it.get('Key')] = out.get(it.get('Key'), 0) + (it.get('Value') or 0)
    return out


print(f'===== 镜像连通性（近 {hours} 小时，每浏览器每 12 小时最多一条）=====')
for metric, title in (('l7Flow_request_country', '按国家／地区'), ('l7Flow_request_province', '按省份（仅大陆）')):
    data = {k: top(metric, k) for k in KINDS}
    keys = sorted({x for k in KINDS for x in data[k]}, key=lambda x: -sum(data[k].get(x, 0) for k in KINDS))
    print(f'\n-- {title}\n  {"地区":<12}{"ok":>8}{"slow":>8}{"fail":>8}{"合计":>8}{"能用镜像":>10}')
    tot = {k: 0 for k in KINDS}
    for x in keys[:40]:
        v = [data[k].get(x, 0) for k in KINDS]
        for k, n in zip(KINDS, v):
            tot[k] += n
        s = sum(v)
        name = PROVINCES.get(str(x), str(x)) if metric.endswith('province') else str(x)
        print(f'  {name:<12}{v[0]:>8}{v[1]:>8}{v[2]:>8}{s:>8}{(v[0] / s * 100 if s else 0):>9.0f}%')
    s = sum(tot.values())
    print(f'  {"合计":<12}{tot["ok"]:>8}{tot["slow"]:>8}{tot["fail"]:>8}{s:>8}{(tot["ok"] / s * 100 if s else 0):>9.0f}%')
