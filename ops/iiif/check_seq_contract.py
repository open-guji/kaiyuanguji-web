#!/usr/bin/env python3
"""全站书影页序契约检查：线上每册 IIIF manifest 的 canvas seq 必须等于对读数据（cord）的 canvas.seq。

规范见 docs/iiif-canvas-seq-unify.md §2：canvas seq ＝ cord page 四位补零（0001…），manifest canvas id 尾段、
图片 URL 页序段、cord canvas.seq 三处同一个数。半叶／叶号只进 label 与 `bim:leaf`，不进编号。

为什么要查：前端 alignFacsToCord 对不上会退回「按顺序对位」兜底，但兜底只是过渡；manifest 一旦又带半叶后缀
（0002a、0002b…）就等于违反契约（康熙字典 12-21：校对页书影整册加载不出）。生成端出了半叶编号的 manifest，这里要红。

对象：线上总表 proof/index.json 里每本书的每一册。cord 取 data 域名上的 <册>.cord.reader.json（线上读的就是它）。
对不上的分三类：
  half     manifest 用半叶编号、页数与 cord 相同——可用 renumber_manifest.py 整册迁成页序编号
  count    页数不同——生成端或 cord 有问题，不能自动迁
  nomanifest / nocord  取不到（只报告，不算红）

用法：python3 ops/iiif/check_seq_contract.py [--book 988mhdsvsz] [--json out.json] [--known '']
退出码：清单（seq-contract-known.json）之外出现 half 或 count 就是 1；清单里的册只提示，迁好后要从清单删掉。
"""
import argparse
import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import hosts  # noqa: E402

DATA = hosts.DATA_ORIGIN
KNOWN = os.path.join(HERE, 'seq-contract-known.json')


def fetch(url, tries=4):
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'openguji-seq-contract/1'})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            err = e
            if getattr(e, 'code', None) == 404:
                return None
    print(f'  ! 取不到 {url}: {err}', file=sys.stderr)
    return None


def vol_variants(vol):
    if not vol.isdigit():
        return [vol]
    bare = vol.lstrip('0') or '0'
    seen = []
    for v in (vol, bare.zfill(2), bare):
        if v not in seen:
            seen.append(v)
    return seen


def compare(manifest, cord):
    """返回 (状态, 说明)。状态 ok / half / count"""
    have = [c['id'].rsplit('/', 1)[1] for c in manifest.get('items', [])]
    want = [p['canvas']['seq'] for p in sorted(cord.get('pages', []), key=lambda p: p['page']) if p.get('canvas')]
    if have == want:
        return 'ok', ''
    if len(have) != len(want):
        return 'count', f'manifest {len(have)} 页 ≠ cord {len(want)} 页'
    bad = sum(1 for a, b in zip(have, want) if a != b)
    return 'half', f'{bad}/{len(have)} 页编号不同（如 {next(a for a, b in zip(have, want) if a != b)} ≠ {next(b for a, b in zip(have, want) if a != b)}）'


def check_vol(book, vol):
    manifest = None
    for v in vol_variants(vol):
        manifest = fetch(f'{DATA}/iiif/{book}/{v}/manifest.json')
        if manifest:
            break
    if not manifest:
        return book, vol, 'nomanifest', ''
    cord = None
    for v in vol_variants(vol):
        cord = fetch(f'{DATA}/current/items/{book}/default/{v}.cord.reader.json')
        if cord:
            break
    if not cord:
        return book, vol, 'nocord', ''
    return (book, vol, *compare(manifest, cord))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--book')
    ap.add_argument('--json')
    ap.add_argument('--known', default=KNOWN, help='已知违反清单；清单外的新违反才算红（默认 ops/iiif/seq-contract-known.json，传空串＝不豁免）')
    a = ap.parse_args()
    known = set(json.load(open(a.known))['known']) if a.known else set()
    index = fetch(f'{DATA}/proof/index.json')['books']
    jobs = [(b, v) for b, vols in index.items() for v in vols if not a.book or b == a.book]
    with ThreadPoolExecutor(8) as ex:
        rows = list(ex.map(lambda j: check_vol(*j), jobs))
    by = {}
    for b, v, st, msg in rows:
        by.setdefault(st, []).append((b, v, msg))
    bad = [(st, b, v, msg) for st in ('half', 'count') for b, v, msg in by.get(st, [])]
    new = [x for x in bad if f'{x[1]}/{x[2]}' not in known]
    fixed = sorted(k for k in known if any(f'{b}/{v}' == k and st == 'ok' for b, v, st, _ in rows))
    for st, b, v, msg in new:
        print(f'❌ 新违反 {st:5s} {b} 册{v} {msg}')
    for st, b, v, msg in bad:
        if (st, b, v, msg) not in new:
            print(f'· 已知  {st:5s} {b} 册{v} {msg}')
    for k in fixed:
        print(f'✅ 已迁好，可以从 seq-contract-known.json 删掉：{k}')
    for st in ('nomanifest', 'nocord'):
        for b, v, _ in by.get(st, []):
            print(f'· {st} {b} 册{v}（取不到，不算红）')
    print(f'共 {len(rows)} 册：' + '，'.join(f'{k} {len(v)}' for k, v in sorted(by.items())) + f'；新违反 {len(new)}，已知 {len(bad) - len(new)}')
    if a.json:
        json.dump(rows, open(a.json, 'w'), ensure_ascii=False)
    return 1 if new else 0


if __name__ == '__main__':
    sys.exit(main())
