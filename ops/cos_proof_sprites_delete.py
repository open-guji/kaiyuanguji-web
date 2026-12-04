#!/usr/bin/env python3
"""COS `proof/<书>/<章>/` 下旧图清理：单格图、同字例、相似字字形图（2026-12-04 起网站不再用）。

默认 dry-run：只列、分类、数数，并把完整键清单写到 --manifest（备份用）。加 --delete 才删，且只删
下面四种文件名之一的键（正好四段：proof/<书>/<章>/<名>）：
  c<16位hex>.webp   单格图      a<16位hex>.webp   相似字字形图
  ex-<章>[-x].webp  同字例      alt-<章>[-x].webp 相似字字形图（旧雪碧图）
  p<4位数>.webp     整页雪碧图（旧）
`index.json`、`assets.json` 等其他键一概不碰；不匹配的键只在报告里按名字形态计数。

用法（需 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET）：
    python3 ops/cos_proof_sprites_delete.py --manifest keys.tsv            # dry-run
    python3 ops/cos_proof_sprites_delete.py --manifest keys.tsv --delete   # 真删
"""
import argparse, concurrent.futures as cf, os, re, sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cos_usage  # noqa: E402
from cos_prefix_delete import delete_key  # noqa: E402

PREFIX = 'proof/'
KINDS = [
    ('单格图 c<hex>', re.compile(r'c[0-9a-f]{16}\.webp')),
    ('字形图 a<hex>', re.compile(r'a[0-9a-f]{16}\.webp')),
    ('同字例 ex-', re.compile(r'ex-[^/]+\.webp')),
    ('字形雪碧图 alt-', re.compile(r'alt-[^/]+\.webp')),
    ('整页雪碧图 pNNNN', re.compile(r'p\d{4}\.webp')),
]


def classify(key):
    """返回类别名；不在清理范围返回 None。"""
    parts = key.split('/')
    if len(parts) != 4 or parts[0] != 'proof':
        return None
    for name, rx in KINDS:
        if rx.fullmatch(parts[3]):
            return name
    return None


def shape(key):
    parts = key.split('/')
    name = parts[-1]
    return re.sub(r'[0-9a-f]{16}', '<hex>', re.sub(r'\d+', 'N', name)) if len(parts) == 4 else f'({len(parts)} 段)'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', required=True, help='待删键清单（key\\tsize）写到这里，备份用')
    ap.add_argument('--delete', action='store_true')
    a = ap.parse_args()
    sid, skey, bucket = os.environ['COS_SECRET_ID'], os.environ['COS_SECRET_KEY'], os.environ['COS_BUCKET']
    region = os.environ.get('COS_REGION', 'ap-shanghai')
    _, books = cos_usage.list_prefix(sid, skey, bucket, region, PREFIX, delimiter='/')
    keys = []
    with cf.ThreadPoolExecutor(32) as ex:
        for objs, _ in ex.map(lambda b: (cos_usage.list_prefix(sid, skey, bucket, region, b)[0], 0), books):
            keys += objs
        print(f'· 已列 {len(keys)} 个对象（{len(books)} 本）', file=sys.stderr, flush=True)
    if any(not k.startswith(PREFIX) for k, _ in keys):
        raise SystemExit('❌ 列出了 proof/ 之外的键，停止')
    todo, other = [], Counter()
    by_kind = {}
    for k, s in keys:
        c = classify(k)
        if c:
            todo.append((k, s))
            n, b = by_kind.get(c, (0, 0))
            by_kind[c] = (n + 1, b + s)
        else:
            other[shape(k)] += 1
    with open(a.manifest, 'w', encoding='utf-8') as f:
        f.writelines(f'{k}\t{s}\n' for k, s in sorted(todo))
    total = sum(s for _, s in todo)
    lines = [f'## proof/ 旧图 {"删除" if a.delete else "dry-run（未删）"}', '',
             f'proof/ 共 {len(keys)} 个对象；待删 {len(todo)} 个，{total / 1e9:.3f} GB（清单已写入 {a.manifest}）', '',
             '| 类别 | 对象数 | GB |', '|---|---|---|']
    lines += [f'| {c} | {n} | {b / 1e9:.3f} |' for c, (n, b) in sorted(by_kind.items())]
    lines += ['', '不碰的键（按名字形态计数）：', ''] + [f'- `{s}` × {n}' for s, n in other.most_common(30)]
    if a.delete:
        done = 0
        with cf.ThreadPoolExecutor(64) as ex:
            for ok in ex.map(lambda kv: delete_key(sid, skey, bucket, region, kv[0]), todo):
                done += 1 if ok else 0
                if done % 20000 == 0:
                    print(f'· 已删 {done}', file=sys.stderr, flush=True)
        left = sum(1 for b in books for k, _ in cos_usage.list_prefix(sid, skey, bucket, region, b)[0] if classify(k))
        lines += ['', f'实删 {done} 个对象；复查仍有 {left} 个待清类键']
    text = '\n'.join(lines)
    print(text)
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf-8') as f:
            f.write(text + '\n')


if __name__ == '__main__':
    main()
