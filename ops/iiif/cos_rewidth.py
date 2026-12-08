#!/usr/bin/env python3
"""把线上 manifest 的 `bim:cos` 换到统一宽度（用户 12-08 定：COS 整页黑白图一律 1600 宽，保持一致、省空间）。

整页图要先用工作流 bw_tier 按新宽度传好（路径段 /full/<宽>,/ 不同，旧图不覆盖）。本脚本只改 manifest：
  url    换成新宽度的路径；
  宽高   从新图的 WebP 头读（Range 取前 30 字节，顺带核图已在、是无损 VP8L）；
  matrix 旧矩阵右乘缩放：新图像素 x_new＝x_old·r，r＝新缩放/旧缩放（源图比旧宽宽时 r＝新宽/旧宽，
         否则旧图没缩、r＝min(1, 新宽/旧图宽)），所以 M_new＝M_old·diag(1/r, 1/r, 1)。
读出的宽高与旧宽高×r 差超过 1.5 像素就整册不改（宁缺勿错）。适用所有书（四庫總目也走这里，矩阵与页表无关）。
幂等：已经是新宽度的 canvas 不动；整册不变不重传。旧 manifest 备份到 <out>/backup/。

用法：
  python3 ops/iiif/cos_rewidth.py --book 995ejelvk0 --vols all --out /tmp/rw            # 只生成
  python3 ops/iiif/cos_rewidth.py --book 96mid1ogzk --vols 01,02 --out /tmp/rw --upload
"""
import argparse
import json
import os
import re
import struct
import sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import siku_zongmu_iiif as S  # noqa: E402
import pagemeta  # noqa: E402

WIDTH_SEG = re.compile(r'/full/(\d+),/')


def webp_size(head):
    """无损 WebP（VP8L）前 25 字节 → (宽, 高)；不是 VP8L 抛错。"""
    if len(head) < 25 or head[:4] != b'RIFF' or head[8:12] != b'WEBP' or head[12:16] != b'VP8L' or head[20] != 0x2f:
        raise ValueError('不是无损 WebP（VP8L）')
    bits = struct.unpack('<I', head[21:25])[0]
    return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1


def ratio(old_seg_w, old_w, new_seg_w):
    """新图像素 / 旧图像素。old_seg_w＝旧路径里的宽，old_w＝旧图实际宽。"""
    if old_w >= old_seg_w:            # 源图比旧档宽：旧图按 old_seg_w 缩过
        return new_seg_w / old_seg_w
    return min(1.0, new_seg_w / old_w)   # 源图本来就窄：旧图没缩，宽＝源图宽


def rescale_matrix(m, r):
    out = [m[0] / r, m[1] / r, m[2], m[3] / r, m[4] / r, m[5], m[6] / r, m[7] / r, m[8]]
    z = out[8]
    return [float(f'{v / z:.10g}') for v in out]


def rewidth(man, width, size_of):
    """manifest → (新 manifest, 统计)。size_of(url) → (宽, 高)，取不到抛错。"""
    new = json.loads(json.dumps(man))
    st = {'cos': 0, 'already': 0, 'rewidth': 0}
    jobs = []
    for c in new.get('items') or []:
        b = c.get('bim:cos')
        if not b:
            continue
        st['cos'] += 1
        m = WIDTH_SEG.search(b['url'])
        if not m:
            raise ValueError(f'认不出宽度段：{b["url"]}')
        seg = int(m.group(1))
        if seg == width:
            st['already'] += 1
            continue
        url = b['url'][:m.start()] + f'/full/{width},/' + b['url'][m.end():]
        jobs.append((b, seg, url))
    with ThreadPoolExecutor(16) as ex:
        sizes = list(ex.map(lambda j: size_of(j[2]), jobs))
    for (b, seg, url), (w, h) in zip(jobs, sizes):
        r = ratio(seg, int(b['width']), width)
        if abs(w - b['width'] * r) > 1.5 or abs(h - b['height'] * r) > 1.5:
            raise ValueError(f'{url} 实际 {w}×{h}，按旧 {b["width"]}×{b["height"]}×{r:.4f} 应约 '
                             f'{b["width"] * r:.1f}×{b["height"] * r:.1f}')
        b.update(url=url, width=w, height=h, matrix=rescale_matrix(b['matrix'], r))
        st['rewidth'] += 1
    return new, st


def remote_size(url):
    body, _ = S.http_get(url, timeout=60, tries=3, headers={'Range': 'bytes=0-29'})
    return webp_size(body)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--book', required=True)
    ap.add_argument('--vols', required=True, help='册号，逗号分隔；all＝全部（四庫總目 01–99；别的书＝pages-books.json 里列的）')
    ap.add_argument('--out', required=True)
    ap.add_argument('--width', type=int, default=pagemeta.COS_TIER_W)
    ap.add_argument('--upload', action='store_true')
    a = ap.parse_args(argv)
    S.BOOK_ID = a.book
    if a.book == '96mid1ogzk':
        all_vols = [f'{i:02d}' for i in range(1, 100)]
    else:
        import pages_iiif as P
        books = P.load_books()
        if a.book not in books:
            raise SystemExit(f'❌ 书目里没有 {a.book}')
        all_vols = sorted(books[a.book]['vols'], key=int)
    want = None if a.vols == 'all' else {int(x) for x in a.vols.split(',') if x.strip()}
    vols = [v for v in all_vols if want is None or int(v) in want]
    out = os.path.abspath(a.out)
    os.makedirs(out, exist_ok=True)
    changed, failed, rows = [], [], []
    for v in vols:
        try:
            raw, _ = S.http_get(f'{S.public_url(S.manifest_key(v))}?t={os.getpid()}', tries=3)
        except Exception as e:  # noqa: BLE001
            if getattr(e, 'code', None) in (403, 404):
                print(f'  · 第 {v} 册：线上没有 manifest，跳过', flush=True)
                continue
            failed.append((v, str(e)))
            continue
        try:
            man = json.loads(raw)
            new, st = rewidth(man, a.width, remote_size)
        except Exception as e:  # noqa: BLE001
            failed.append((v, str(e)))
            print(f'  ✗ 第 {v} 册：{e}', flush=True)
            continue
        rows.append((v, st))
        print(f'  {"✓" if st["rewidth"] else "·"} 第 {v} 册：{json.dumps(st, ensure_ascii=False)}', flush=True)
        if not st['rewidth']:
            continue
        body = json.dumps(new, ensure_ascii=False, separators=(',', ':')).encode()
        for sub, b in (('backup', raw), ('', body)):
            p = os.path.join(out, sub, S.manifest_key(v))
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'wb') as f:
                f.write(b)
        changed.append(v)
    print(f'改写 {len(changed)} 册，失败 {len(failed)} 册', flush=True)
    for v, why in failed:
        print(f'  ✗ {v}：{why}')
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf-8') as f:
            f.write(f'### {a.book}：bim:cos 换 {a.width} 宽\n\n| 册 | 有 bim:cos | 已是新宽 | 改写 |\n|---|---|---|---|\n')
            for v, st in rows:
                f.write(f'| {v} | {st["cos"]} | {st["already"]} | {st["rewidth"]} |\n')
    if a.upload and changed:
        cos = S.Cos()
        for v in changed:
            with open(os.path.join(out, S.manifest_key(v)), 'rb') as f:
                cos.put(S.manifest_key(v), f.read(), 'application/json', S.JSON_CACHE)
            print(f'  ↑ {S.manifest_key(v)}', flush=True)
    if failed:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
