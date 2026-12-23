#!/usr/bin/env python3
"""把线上 manifest 的 IIIF 主图（painting 注释的 body）改指 COS 1600 黑白整页（用户 12-08 删了旧本站 1200／300／原宽档后，
外部 IIIF 查看器读主图会 404）。站内阅读器读 bim:commons／bim:cos，不读主图地址本身，只从它取页序（见 nextjs lib/facsimile.ts::leafOf）。

每个有 bim:cos 的 canvas：
  · 旧主图地址里的页序段 `/<四位>[a-z]/full/` 记进 `bim:leaf`（已有不动），站内页序不变；
  · 整页图就是这一页（矩阵＝等比缩放、无偏移，单页扫描书）：主图＝Image（COS 整页图，宽高照实写）；
  · 整页图含好几个半叶（合扫页，四庫總目、史記等）：主图＝SpecificResource，source＝COS 整页图，
    selector＝FragmentSelector `xywh=`（canvas 四角按矩阵逆映射到整页图后取外接框，取整、夹在图内）；
  · 去掉旧主图的 ImageService（info.json 已删）；
  · 去掉 canvas 的 `thumbnail`（指向旧 300 宽缩略档，同批已删，读出来是 404；站内不读它，外部查看器读到死链）。
    不换成 1600 宽整页——缩略图字段为的是小，指大图没意义，没有缩略图 IIIF 也合法。
幂等：主图已指 srcbw 的 canvas 不动。旧 manifest 备份到 <out>/backup/。

用法：
  python3 ops/iiif/cos_body.py --book 995ejelvk0 --vols all --out /tmp/cb            # 只生成
  python3 ops/iiif/cos_body.py --book 96mid1ogzk --vols 01,02 --out /tmp/cb --upload
"""
import argparse
import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import siku_zongmu_iiif as S  # noqa: E402
import pagemeta  # noqa: E402

LEAF = re.compile(r'/(\d{4})([a-z]?)/full/')


def _apply(m, x, y):
    w = m[6] * x + m[7] * y + m[8]
    return (m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w


def is_whole_page(cos, cw, ch, tol=2.0):
    """整页图就是这一页：矩阵等比、无剪切无透视、无偏移，且整页图×缩放≈canvas 宽高。"""
    m = cos['matrix']
    if any(abs(v) > 1e-9 for v in (m[1], m[2], m[3], m[5], m[6], m[7])) or abs(m[8] - 1) > 1e-9:
        return False
    return abs(m[0] - m[4]) < 1e-6 and abs(cos['width'] * m[0] - cw) <= tol and abs(cos['height'] * m[4] - ch) <= tol


def region(cos, cw, ch):
    """canvas（页图像素）四角 → 整页图像素的外接框 (x, y, w, h)，夹在整页图内。"""
    m = cos['matrix']
    inv = pagemeta._inv3([m[0:3], m[3:6], m[6:9]])
    if inv is None:
        raise ValueError('矩阵不可逆')
    flat = [v for r in inv for v in r]
    pts = [_apply(flat, x, y) for x, y in ((0, 0), (cw, 0), (0, ch), (cw, ch))]
    x0 = max(0, math.floor(min(p[0] for p in pts)))
    y0 = max(0, math.floor(min(p[1] for p in pts)))
    x1 = min(cos['width'], math.ceil(max(p[0] for p in pts)))
    y1 = min(cos['height'], math.ceil(max(p[1] for p in pts)))
    if x1 <= x0 or y1 <= y0:
        raise ValueError(f'区域为空：{(x0, y0, x1, y1)}')
    return x0, y0, x1 - x0, y1 - y0


def cos_image(cos):
    return {'id': cos['url'], 'type': 'Image', 'format': 'image/webp', 'width': cos['width'], 'height': cos['height']}


def body_item(cos, cw, ch):
    label = {'zh': ['本站（黑白）']}
    if is_whole_page(cos, cw, ch):
        return {**cos_image(cos), 'label': label}
    x, y, w, h = region(cos, cw, ch)
    return {'type': 'SpecificResource', 'source': cos_image(cos), 'label': label,
            'selector': {'type': 'FragmentSelector', 'conformsTo': 'http://www.w3.org/TR/media-frags/', 'value': f'xywh={x},{y},{w},{h}'}}


def rebody(man):
    """manifest → (新 manifest, 统计)。"""
    new = json.loads(json.dumps(man))
    st = {'canvases': 0, 'cos': 0, 'already': 0, 'image': 0, 'region': 0, 'no_leaf': 0, 'thumb': 0}
    for c in new.get('items') or []:
        st['canvases'] += 1
        cos = c.get('bim:cos')
        if not cos:
            continue
        st['cos'] += 1
        # 旧缩略档已删：缩略图不指向 srcbw（只有 1600 一档）的一律去掉
        if any('/srcbw/' not in (t.get('id') or '') for t in c.get('thumbnail') or []):
            del c['thumbnail']
            st['thumb'] += 1
        try:
            anno = c['items'][0]['items'][0]
            body = anno['body']
        except (KeyError, IndexError, TypeError):
            continue
        items = body.get('items') if body.get('type') == 'Choice' else [body]
        first = items[0] if items else {}
        old = first.get('id') or (first.get('source') or {}).get('id') or ''
        if '/srcbw/' in old:
            st['already'] += 1
            continue
        m = LEAF.search(old)
        if m and 'bim:leaf' not in c:
            c['bim:leaf'] = {'leaf': int(m.group(1)), 'part': m.group(2)}
        elif not m and 'bim:leaf' not in c:
            st['no_leaf'] += 1
        item = body_item(cos, c['width'], c['height'])
        st['image' if item['type'] == 'Image' else 'region'] += 1
        anno['body'] = {'type': 'Choice', 'items': [item]}
    return new, st


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--book', required=True)
    ap.add_argument('--vols', required=True)
    ap.add_argument('--out', required=True)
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
            new, st = rebody(json.loads(raw))
            if st['no_leaf']:
                raise ValueError(f'{st["no_leaf"]} 个 canvas 取不到页序，整册不改')
        except Exception as e:  # noqa: BLE001
            failed.append((v, str(e)))
            print(f'  ✗ 第 {v} 册：{e}', flush=True)
            continue
        rows.append((v, st))
        n = st['image'] + st['region'] + st['thumb']
        print(f'  {"✓" if n else "·"} 第 {v} 册：{json.dumps(st, ensure_ascii=False)}', flush=True)
        if not n:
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
            f.write(f'### {a.book}：主图改指 COS 黑白整页\n\n| 册 | canvas | 有 bim:cos | 已改过 | 整页 | 区域 | 去缩略图 |\n|---|---|---|---|---|---|---|\n')
            for v, st in rows:
                f.write(f'| {v} | {st["canvases"]} | {st["cos"]} | {st["already"]} | {st["image"]} | {st["region"]} | {st["thumb"]} |\n')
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
