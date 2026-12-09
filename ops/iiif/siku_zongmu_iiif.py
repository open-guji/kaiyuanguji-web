#!/usr/bin/env python3
"""四庫總目（武英殿本）书影：切三档 WebP → 生成 IIIF Presentation 3 manifest → 上传 COS `iiif/` 前缀（overview#388）。

方案：overview `项目进展/古籍索引网站/进度/四库总目影像存储方案.md`（#355）；IIIF 约定见 #357。

- 源：IA 上浙大 CADAL 扫描的武英殿本，每册一个 identifier（siku-zongmu-volumes.tsv，第 N 行＝第 N 册），
  下整册 `_tif.zip`（每册 5–20 MB）。
- 三档（方案 §1.3「黑白专用」，按源图模式分流）：
    1-bit：缩略 300 px WebP q75 有损；阅读 1200 px 先量化成 4 级灰再 WebP 无损；放大＝原图 1-bit WebP 无损（与原图逐像素一致）
    其它：缩略 300 px、阅读 1200 px、放大 ≤2400 px，一律 WebP q75（29 卡的做法）
- 路径（#357）：canvas id  <数据域名>/iiif/<bookId>/canvas/<册2位>/<页序>
                图        iiif/<bookId>/<册>/<页序>/full/<宽>,/0/default.webp（level 0 静态，另有 info.json）
                册 manifest iiif/<bookId>/<册>/manifest.json；书级 Collection iiif/<bookId>/manifest.json
  页序＝IA leaf 号补零 4 位；合扫拆页按整理总管的裁剪框表（siku-zongmu-splits.json，overview 73d3b4be）
  拆成 a–d 四个 canvas，原合扫叶本身不出 canvas。
- canvas body 用 Choice：本站 → Commons thumb（1280 px）→ IA IIIF（1200 px）。拆页 canvas 没有 Commons
  （thumb 不能裁），Commons 当前版本页数与 IA 叶数不等时（#125 换了拆页版）整册不挂 Commons。

- 源图两种取法（`--source`）：
    ia    （缺省，旧法）本脚本自己下 IA `_tif.zip`、按裁剪框表拆合扫页；
    pages （2026-10-23 起推荐）读 cv 的页表：R2 `pack/source/pages/<bookId>/<册>/r<NNN>.json`（公开地址，取最新版），
          页图按 sha 取 `blob.open-guji.com/sha256/<2>/<sha>.png`。拆页、转正、人工换页都已在页表里做好，管线与书影同一份图；
          本脚本不再拆页。设计见 open-guji-cv `doc/design/古籍图片全流程-源件页图管线与IIIF.md`。
    页图是 RGB PNG；内容只有纯黑纯白时还原成 1-bit 再切，三档与从 tif 直切逐字节相同。

用法：
  python3 ops/iiif/siku_zongmu_iiif.py --vols 02,03 --out /tmp/iiif               # 只切片＋生成 manifest
  python3 ops/iiif/siku_zongmu_iiif.py --vols 21 --source pages --out /tmp/iiif   # 从 cv 页表出图
  python3 ops/iiif/siku_zongmu_iiif.py --vols 03 --leaves 10,105 --out /tmp/iiif  # 本地试几页
  … --upload    上传（要 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET，COS_REGION 默认 ap-shanghai）
  … --verify    上传后从数据域名取回核对（新写的全核，跳过的抽样 2%，至少 20 个）
  … --force     桶里已有同内容的图也重传，核对核全部（改了压法、裁剪框时用）
只依赖 Pillow；COS 签名用标准库实现（cos-python-sdk 的 crcmod 在部分环境装不上）。
"""
import argparse
import concurrent.futures as cf
import hashlib
import hmac
import http.client
import io
import json
import os
import random
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

from PIL import Image, ImageChops

HERE = os.path.dirname(os.path.abspath(__file__))
BOOK_ID = '96mid1ogzk'  # 欽定四庫全書總目 武英殿刻本（guji-workspace 同名目录、F1 样张同一个 id）
sys.path.insert(0, os.path.dirname(HERE))
import hosts  # noqa: E402
import commons_warp  # noqa: E402
import pagemeta  # noqa: E402

# manifest／canvas 的 id 是 IIIF 标识符，book-text 的 cord 里存着同一批 canvas id，换数据域名时两边一起换
# （2026-10-21 起用新数据域名，旧域名跳转；网站只按路径取页序，与主机无关；见 docs/data-domain-migration.md 第 4 步）
PUBLIC_BASE = hosts.DATA_ORIGIN
KEY_PREFIX = 'iiif'
UA = f'kaiyuanguji-iiif/0.1 ({hosts.SITE_ORIGIN}; open-guji)'

# cv 页表与页图（R2 正式桶，公开地址按键取、不能列目录）
PAGES_BASE = os.environ.get('GUJI_PAGES_BASE', 'https://blob.open-guji.com')

THUMB_W, READ_W, ZOOM_MAX_W_GRAY = 300, 1200, 2400
COMMONS_W, IA_W = 1280, 1200

# 图按内容不常变（编码是确定的，重跑字节不变），缓存 30 天；改了压法或裁剪框重切时，
# 要用 edgeone-purge-urls.yml 清掉变了的图。manifest 会随回退源调整，5 分钟
IMAGE_CACHE = 'public, max-age=2592000'
JSON_CACHE = 'public, max-age=300'


# ─── 册与页序 ───

def load_volumes(path=os.path.join(HERE, 'siku-zongmu-volumes.tsv')):
    """{册号(int): {'ia': '06061301.cn', 'leaves': 188, 'juan': '卷一~卷三'}}；第 N 行数据＝第 N 册。"""
    vols = {}
    with open(path, encoding='utf-8') as f:
        rows = [l.rstrip('\n').split('\t') for l in f if l.strip()]
    for i, r in enumerate(rows[1:], start=1):
        vols[i] = {'ia': r[0], 'leaves': int(r[1]), 'juan': r[3]}
    return vols


def load_splits(path=os.path.join(HERE, 'siku-zongmu-splits.json')):
    """{册号: {leaf: [ {seq, xywh, orig_size, pos}, … 按 a–d ]}}"""
    out = {}
    with open(path, encoding='utf-8') as f:
        for r in json.load(f):
            vol = int(r['vol'].replace('vol', ''))
            out.setdefault(vol, {}).setdefault(r['ia_leaf'], []).append(
                {'seq': r['canvas_seq'], 'xywh': r['xywh'], 'orig_size': r['orig_size'], 'pos': r['pos']})
    for leaves in out.values():
        for parts in leaves.values():
            parts.sort(key=lambda p: p['seq'])
    return out


def plan_canvases(vol, leaf_count, splits):
    """该册按阅读顺序的 canvas 表：[{seq, leaf, xywh|None, pos|None}]。合扫叶只出拆开的块。"""
    vs = splits.get(vol, {})
    out = []
    for leaf in range(1, leaf_count + 1):
        if leaf in vs:
            out += [{'seq': p['seq'], 'leaf': leaf, 'xywh': p['xywh'], 'orig_size': p['orig_size'], 'pos': p['pos']}
                    for p in vs[leaf]]
        else:
            out.append({'seq': f'{leaf:04d}', 'leaf': leaf, 'xywh': None, 'orig_size': None, 'pos': None})
    return out


def vol_dir(vol):
    """册目录。四庫總目等传 int，按 2 位零填；别的书（pages_iiif.py）可直接传册号字符串（全唐文 3 位 '005'），原样用。"""
    return vol if isinstance(vol, str) else f'{vol:02d}'


# 换图源册的图放在册目录下的版本段里（如 qiefen2），与旧图路径分开：同路径换图有 30 天缓存，不用清；
# canvas id、manifest 路径不变（cord 里的 canvas.id 照旧），图地址由 manifest 带出，前端按 `/<seq>/full/` 取页序
IMAGE_SEG = ''


def image_base_key(vol, seq):
    seg = f'{IMAGE_SEG}/' if IMAGE_SEG else ''
    return f'{KEY_PREFIX}/{BOOK_ID}/{vol_dir(vol)}/{seg}{seq}'


def tier_key(vol, seq, width):
    return f'{image_base_key(vol, seq)}/full/{width},/0/default.webp'


def canvas_id(vol, seq):
    return f'{PUBLIC_BASE}/{KEY_PREFIX}/{BOOK_ID}/canvas/{vol_dir(vol)}/{seq}'


def manifest_key(vol):
    return f'{KEY_PREFIX}/{BOOK_ID}/{vol_dir(vol)}/manifest.json'


def collection_key():
    return f'{KEY_PREFIX}/{BOOK_ID}/manifest.json'


def public_url(key):
    return f'{PUBLIC_BASE}/{key}'


# ─── 取源图 ───

def http_get(url, timeout=120, tries=4, headers=None):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, **(headers or {})})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read(), dict(r.headers)
        except urllib.error.HTTPError as e:
            last = e
            if e.code != 429 and e.code < 500:      # EdgeOne 限流／回源失败会回 555 等自定义 5xx，一并重试
                raise
        except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ConnectionError) as e:
            last = e
        time.sleep(min(60, 5 * 2 ** i))
    raise last


def fetch_tif_zip(ia_id, cache_dir):
    path = os.path.join(cache_dir, f'{ia_id}_tif.zip')
    if not os.path.exists(path):
        body, _ = http_get(f'https://archive.org/download/{ia_id}/{ia_id}_tif.zip', timeout=600)
        tmp = path + '.part'
        with open(tmp, 'wb') as f:
            f.write(body)
        os.replace(tmp, path)
    return path


SPLIT4_POS = {'a': '右上', 'b': '左上', 'c': '右下', 'd': '左下'}


def page_table_url(vol, rev):
    return f'{PAGES_BASE}/pack/source/pages/{BOOK_ID}/{vol_dir(vol)}/r{rev:03d}.json'


def load_page_table(vol, get=None, rev=None):
    """该册页表。缺省取最新一版已发布的（公开地址不能列目录，从 r001 往上探到 404 为止；
    `status=staged`（暂存、未发布，如换图源试点）的版跳过，与 cv 的 read_table 一致）。
    rev 给了就只取这一版（暂存版也取，换源试切时显式钉版用）。没有页表返回 None。"""
    get = get or http_get

    def fetch(n):
        try:
            body, _ = get(page_table_url(vol, n), timeout=60, tries=3)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise
        t = json.loads(body)
        if t.get('schema') != 'guji-pages/1' or t.get('rev') != n:
            raise RuntimeError(f'vol{vol_dir(vol)} 页表 r{n:03d} 格式不对')
        return t

    if rev is not None:
        return fetch(rev)
    table = None
    n = 1
    while True:
        t = fetch(n)
        if t is None:
            return table
        if t.get('status') != 'staged':
            table = t
        n += 1


def plan_from_pages(table):
    """页表 → canvas 表。页序就是 canvas 的 seq；拆页（ops 里有 crop）记 xywh，只用来判断挂不挂 Commons。"""
    parts = {}
    for p in table['pages']:
        parts.setdefault(p['seq'][:4], []).append(p['seq'])
    out = []
    for p in table['pages']:
        crop = next((op['crop'] for op in p.get('ops', []) if 'crop' in op), None)
        pos = p.get('pos')
        if pos is None and crop and len(parts[p['seq'][:4]]) == 4:
            pos = SPLIT4_POS.get(p['seq'][4:])          # 一叶拆四：a–d 依次右上、左上、右下、左下（同裁剪框表）
        out.append({'seq': p['seq'], 'leaf': int(p['seq'][:4]), 'xywh': crop, 'orig_size': None, 'pos': pos,
                    'sha256': p['sha256']})
    return out


def page_path(cache_dir, sha):
    return os.path.join(cache_dir, 'pages', sha[:2], f'{sha}.png')


def fetch_pages(canvases, cache_dir, workers=16, get=None):
    """页图按 sha 下进缓存（已有跳过），核 sha。"""
    get = get or http_get

    def one(c):
        sha = c['sha256']
        p = page_path(cache_dir, sha)
        if os.path.exists(p):
            return
        body, _ = get(f'{PAGES_BASE}/sha256/{sha[:2]}/{sha}.png', timeout=120)
        if hashlib.sha256(body).hexdigest() != sha:
            raise RuntimeError(f'页图 {sha} 下载内容 sha 不符')
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p + '.part', 'wb') as f:
            f.write(body)
        os.replace(p + '.part', p)

    with cf.ThreadPoolExecutor(workers) as ex:
        list(ex.map(one, canvases))


def restore_bilevel(im):
    """页图是 RGB PNG（cv 管线的口径）。三通道相同、只有 0 和 255 时还原成 1-bit，按黑白专用分档切；
    别的（彩图、灰阶）原样返回，切法与从源图直切相同。"""
    if im.mode == '1':
        return im
    gray = im
    if im.mode == 'RGB':
        r, g, b = im.split()
        if ImageChops.difference(r, g).getbbox() or ImageChops.difference(g, b).getbbox():
            return im
        gray = r
    if gray.mode == 'L':
        colors = gray.getcolors(256) or []
        if colors and all(v in (0, 255) for _, v in colors):
            return gray.convert('1', dither=Image.Dither.NONE)
    return im


def leaf_name(ia_id, leaf):
    return f'{ia_id}_tif/{ia_id}_{leaf:04d}.tif'


# ─── 切三档 ───

def _webp(im, **kw):
    b = io.BytesIO()
    im.save(b, 'WEBP', method=6, **kw)
    return b.getvalue()


def _resize_w(im, w):
    W, H = im.size
    if w >= W:
        return im
    return im.resize((w, max(1, round(H * w / W))), Image.LANCZOS)


def quantize_levels(g, levels=4):
    step = 255 / (levels - 1)
    lut = [round(round(x / step) * step) for x in range(256)]
    return g.point(lut)


def encode_tiers(im):
    """返回 [(档名, 宽, 高, webp bytes)]，按 缩略、阅读、放大。"""
    W, H = im.size
    out = []
    if im.mode == '1':
        g = im.convert('L')
        t = _resize_w(g, THUMB_W)
        out.append(('thumb', *t.size, _webp(t, quality=75)))
        r = quantize_levels(_resize_w(g, READ_W), 4)
        out.append(('read', *r.size, _webp(r, lossless=True)))
        out.append(('zoom', W, H, _webp(im.convert('L'), lossless=True)))
    else:
        base = im.convert('RGB') if im.mode not in ('L', 'RGB') else im
        for name, w in (('thumb', THUMB_W), ('read', READ_W), ('zoom', ZOOM_MAX_W_GRAY)):
            t = _resize_w(base, w)
            out.append((name, *t.size, _webp(t, quality=75)))
    return out


def info_json(vol, seq, w, h, tiers):
    return {
        '@context': 'http://iiif.io/api/image/3/context.json',
        'id': public_url(image_base_key(vol, seq)),
        'type': 'ImageService3',
        'protocol': 'http://iiif.io/api/image',
        'profile': 'level0',
        'width': w, 'height': h,
        'sizes': [{'width': tw, 'height': th} for _, tw, th, _ in tiers],
        'preferredFormats': ['webp'],
        'extraFormats': ['webp'],
    }


def _slice_one(args):
    """进程池里跑：切一个 canvas 的三档并写盘，返回该 canvas 的记录。第 6 项给了就是书 id（别的书借本脚本切，见 pages_iiif.py）。"""
    global BOOK_ID
    vol, ia, zpath, c, out_dir, *book = args
    if book:
        BOOK_ID = book[0]
    if c.get('sha256'):                       # --source pages：页图已拆好、处理好，直接切
        src = restore_bilevel(Image.open(page_path(zpath, c['sha256'])))
        im = src
    else:
        with zipfile.ZipFile(zpath) as z:
            src = Image.open(io.BytesIO(z.read(leaf_name(ia, c['leaf']))))
            src.load()
        if c['xywh']:
            x, y, w, h = c['xywh']
            if list(src.size) != list(c['orig_size']):
                raise RuntimeError(f'vol{vol_dir(vol)} {c["seq"]} 原图 {src.size} ≠ 裁剪框表记的 {c["orig_size"]}（IA 换过图？）')
            if x + w > src.size[0] or y + h > src.size[1]:
                raise RuntimeError(f'vol{vol_dir(vol)} {c["seq"]} 裁剪框 {c["xywh"]} 超出原图 {src.size}')
            im = src.crop((x, y, x + w, y + h))
        else:
            im = src
    t0 = time.perf_counter()
    tiers = encode_tiers(im)
    dt = time.perf_counter() - t0
    W, H = im.size
    for _, tw, _, data in tiers:
        p = os.path.join(out_dir, tier_key(vol, c['seq'], tw))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, 'wb') as f:
            f.write(data)
    with open(os.path.join(out_dir, image_base_key(vol, c['seq']), 'info.json'), 'w', encoding='utf-8') as f:
        json.dump(info_json(vol, c['seq'], W, H, tiers), f, ensure_ascii=False)
    return {**c, 'width': W, 'height': H, 'mode': src.mode, 'encode_s': dt,
            'tiers': [(n, tw, th, len(d)) for n, tw, th, d in tiers]}


def slice_volume(vol, meta, splits, out_dir, cache_dir, leaves=None, jobs=None, table=None):
    """切一册，写到 out_dir/<key>；返回 {canvases:[…], stats:{…}}。给了 `table`（cv 页表）就从页图切，书 id 取页表的。"""
    ia = meta['ia']
    if table is not None:
        plan = plan_from_pages(table)
        if leaves:
            plan = [c for c in plan if c['leaf'] in leaves]
        fetch_pages(plan, cache_dir)
        zpath = cache_dir                     # _slice_one 用它找页图缓存
    else:
        zpath = fetch_tif_zip(ia, cache_dir)
        plan = plan_canvases(vol, meta['leaves'], splits)
        if leaves:
            plan = [c for c in plan if c['leaf'] in leaves]
        with zipfile.ZipFile(zpath) as z:
            names = set(z.namelist())
        missing = [leaf_name(ia, c['leaf']) for c in plan if leaf_name(ia, c['leaf']) not in names]
        if missing:
            raise SystemExit(f'❌ {ia} 缺 {len(missing)} 张：{missing[:3]}（zip 里 {len(names)} 项）')
    with cf.ProcessPoolExecutor(jobs or os.cpu_count()) as ex:
        canvases = list(ex.map(_slice_one, [(vol, ia, zpath, c, out_dir, BOOK_ID) for c in plan], chunksize=4))
    sizes = {name: [t[3] for c in canvases for t in c['tiers'] if t[0] == name] for name in ('thumb', 'read', 'zoom')}
    t_enc = [c.pop('encode_s') for c in canvases]
    n = len(canvases)
    per_page = [sum(t[3] for t in c['tiers']) for c in canvases]
    stats = {
        'canvases': n,
        'modes': sorted({c['mode'] for c in canvases}),
        'bytes_total': sum(per_page),
        'mean_kb': {k: round(statistics.mean(v) / 1000, 1) for k, v in sizes.items() if v},
        'mean_page_kb': round(statistics.mean(per_page) / 1000, 1) if n else 0,
        'encode_s_total': round(sum(t_enc), 1),
        'encode_s_per_page': round(statistics.mean(t_enc), 2) if n else 0,
    }
    return {'canvases': canvases, 'stats': stats}


# ─── Commons ───

def commons_file(ia_id):
    """Commons 上该册 DjVu：{'name', 'url', 'pagecount'}；查不到／限流返回 None（manifest 照出，只是不挂 Commons）。"""
    prefix = 'CADAL' + ia_id.split('.')[0]
    q = urllib.parse.urlencode({
        'action': 'query', 'format': 'json', 'formatversion': 2,
        'generator': 'allimages', 'gaiprefix': prefix, 'gailimit': 20,
        'prop': 'imageinfo', 'iiprop': 'size|url',
    })
    try:
        body, _ = http_get(f'https://commons.wikimedia.org/w/api.php?{q}', timeout=60, tries=4)
    except Exception as e:  # noqa: BLE001
        print(f'  ⚠ Commons 查询失败（{e}），本册不挂 Commons', file=sys.stderr)
        return None
    pages = json.loads(body).get('query', {}).get('pages', [])
    hits = [p for p in pages if '總目' in p['title'] and p['title'].lower().endswith('.djvu')]
    if len(hits) != 1:
        print(f'  ⚠ Commons 前缀 {prefix} 找到 {len(hits)} 个 DjVu，本册不挂 Commons', file=sys.stderr)
        return None
    ii = hits[0]['imageinfo'][0]
    return {'name': hits[0]['title'].split(':', 1)[1], 'url': ii['url'], 'pagecount': ii.get('pagecount')}


def commons_thumb(cf_, page):
    # imageinfo 的 url 现在带 ?utm_source=… 跟踪参数，拼缩略图前去掉
    base = cf_['url'].split('?', 1)[0]
    fname = base.rsplit('/', 1)[1]
    return base.replace('/wikipedia/commons/', '/wikipedia/commons/thumb/', 1) + f'/page{page}-{COMMONS_W}px-{fname}.jpg'


# ─── manifest ───

def ia_image_id(ia_id, leaf):
    path = urllib.parse.quote(f'{ia_id}/{ia_id}_tif.zip/{leaf_name(ia_id, leaf)}', safe='')
    return f'https://iiif.archive.org/image/iiif/3/{path}'


def build_canvas(vol, meta, c, commons, ia=True):
    cid = canvas_id(vol, c['seq'])
    W, H = c['width'], c['height']
    by = {n: (tw, th) for n, tw, th, _ in c['tiers']}
    rw, rh = by['read']
    svc = [{'id': public_url(image_base_key(vol, c['seq'])), 'type': 'ImageService3', 'profile': 'level0'}]
    items = [{
        'id': public_url(tier_key(vol, c['seq'], rw)), 'type': 'Image', 'format': 'image/webp',
        'width': rw, 'height': rh, 'label': {'zh': ['本站']}, 'service': svc,
    }]
    if commons and not c['xywh']:
        items.append({
            'id': commons_thumb(commons, c['leaf']), 'type': 'Image', 'format': 'image/jpeg',
            'width': COMMONS_W, 'height': round(COMMONS_W * H / W), 'label': {'zh': ['维基共享资源']},
        })
    region = 'full' if not c['xywh'] else ','.join(map(str, c['xywh']))
    ia_img = ia_image_id(meta['ia'], c['leaf'])
    if ia:      # 换图源册（页号已重编）leaf 不再是 IA 叶号，不挂 IA 回退
        items.append({
            'id': f'{ia_img}/{region}/{IA_W},/0/default.jpg', 'type': 'Image', 'format': 'image/jpeg',
            'width': IA_W, 'height': round(IA_W * H / W), 'label': {'zh': ['Internet Archive']},
            'service': [{'id': ia_img, 'type': 'ImageService3', 'profile': 'level2'}],
        })
    tw, th = by['thumb']
    label = f'第 {c["leaf"]} 葉' + (f'（{c["pos"]}）' if c['pos'] else '')
    canvas = {
        'id': cid, 'type': 'Canvas', 'label': {'zh': [label]}, 'width': W, 'height': H,
        'thumbnail': [{'id': public_url(tier_key(vol, c['seq'], tw)), 'type': 'Image',
                       'format': 'image/webp', 'width': tw, 'height': th}],
        'items': [{
            'id': f'{cid}/page', 'type': 'AnnotationPage',
            'items': [{
                'id': f'{cid}/page/image', 'type': 'Annotation', 'motivation': 'painting',
                'target': cid, 'body': {'type': 'Choice', 'items': items},
            }],
        }],
    }
    if c.get('bim_page'):
        # 页面范围（书影页面范围统一规范）：源图、页图→源图矩阵、版框内容区；字框坐标仍是页图
        canvas['bim:page'] = c['bim_page']
    if c.get('bim_cos'):
        # 国内读者的单版整页（1-bit 无损 WebP）：matrix＝整页图→页图，用法同 bim:commons，见 pagemeta.bim_cos
        canvas['bim:cos'] = c['bim_cos']
    if c.get('commons_warp'):
        # 海外读者改读 Commons 3840 缩略图：matrix 把缩略图摆成本页图（逐字框同坐标系），见 commons_warp.py
        canvas['bim:commons'] = c['commons_warp']
    if c['xywh'] and ia:
        # #357：拆开的块记原图与裁剪框，坐标原点＝裁剪区左上角
        canvas['source'] = {'id': ia_img, 'type': 'Image',
                            'selector': {'type': 'FragmentSelector', 'value': 'xywh=' + ','.join(map(str, c['xywh']))}}
    return canvas


def attach_pagemeta(table, vol, canvases, by_seq=None, with_src_tier=False, with_cos=False):
    """把 cv 页面范围旁车并进各 canvas（c['bim_page']）。没有旁车返回 0（该册不带 bim:page，阅读器走兜底）。
    by_seq：canvas seq → 页表 seq（pages_iiif.py 把 seq 改成页号，需给对照）；缺省两者相同。"""
    meta = pagemeta.load_pagemeta(table, PAGES_BASE, vol_dir(vol), http_get)
    if meta is None:
        print(f'  （页表 r{table["rev"]:03d} 还没有页面范围旁车，本册不写 bim:page）', file=sys.stderr)
        return 0
    n = 0
    tpages = {p['seq']: p for p in table['pages']}
    ledger = pagemeta.load_cos_ledger(table, PAGES_BASE, vol_dir(vol), http_get) if with_cos else None
    for c in canvases:
        key = (by_seq or {}).get(c['seq'], c['seq'])
        e = meta['pages'].get(key)
        if e is None:
            continue
        c['bim_page'] = pagemeta.bim_page(e, public_url, BOOK_ID, vol_dir(vol), with_src_tier=with_src_tier,
                                          tpage=tpages.get(key))
        if with_cos:
            c['bim_cos'] = pagemeta.bim_cos_from_ledger(ledger, key, public_url) or pagemeta.bim_cos(e, public_url, BOOK_ID, vol_dir(vol))
        n += 1
    return n


def usable_commons(vol, meta, commons):
    if commons and commons.get('pagecount') != meta['leaves']:
        print(f'  ⚠ vol{vol:02d} Commons 页数 {commons.get("pagecount")} ≠ IA 叶数 {meta["leaves"]}（已换拆页版？），本册不挂 Commons',
              file=sys.stderr)
        return None
    return commons


def build_manifest(vol, meta, canvases, commons, ia=True):
    mid = public_url(manifest_key(vol))
    return {
        '@context': 'http://iiif.io/api/presentation/3/context.json',
        'id': mid, 'type': 'Manifest',
        'label': {'zh': [f'欽定四庫全書總目（武英殿本）第 {vol} 冊 {meta["juan"]}']},
        'metadata': [
            {'label': {'zh': ['卷次']}, 'value': {'zh': [meta['juan']]}},
            {'label': {'zh': ['冊']}, 'value': {'zh': [f'{vol} / 99']}},
            {'label': {'zh': ['影像來源']}, 'value': {'zh': [f'浙江大學圖書館藏、CADAL 掃描，Internet Archive {meta["ia"]}']}},
        ],
        'rights': 'http://creativecommons.org/publicdomain/mark/1.0/',
        'requiredStatement': {'label': {'zh': ['影像來源']},
                              'value': {'zh': ['CADAL（浙江大學）掃描，經 Internet Archive 公開；開源古籍切片']}},
        'viewingDirection': 'right-to-left',
        'homepage': [{'id': f'https://archive.org/details/{meta["ia"]}', 'type': 'Text',
                      'label': {'zh': ['Internet Archive 原條目']}, 'format': 'text/html'}],
        'partOf': [{'id': public_url(collection_key()), 'type': 'Collection'}],
        'items': [build_canvas(vol, meta, c, commons, ia) for c in canvases],
    }


def build_collection(vols_meta, vols_present):
    return {
        '@context': 'http://iiif.io/api/presentation/3/context.json',
        'id': public_url(collection_key()), 'type': 'Collection',
        'label': {'zh': ['欽定四庫全書總目（武英殿本）']},
        'rights': 'http://creativecommons.org/publicdomain/mark/1.0/',
        'viewingDirection': 'right-to-left',
        'items': [{'id': public_url(manifest_key(v)), 'type': 'Manifest',
                   'label': {'zh': [f'第 {v} 冊 {vols_meta[v]["juan"]}']}} for v in sorted(vols_present)],
    }


def existing_volumes(vols_meta):
    """线上已有 manifest 的册（书级 Collection 要列全，不只列本次跑的）。
    只有 404／403（对象不存在时 COS 经 EdgeOne 回 403/404）才算没有；其它错误抛出，免得已上线的册从 Collection 里掉出去。"""
    def probe(v):
        try:
            http_get(public_url(manifest_key(v)) + f'?t={int(time.time())}', timeout=30, tries=3)
            return v
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            raise RuntimeError(f'探测第 {v} 册 manifest 失败：HTTP {e.code}') from None
    with cf.ThreadPoolExecutor(16) as ex:
        return {v for v in ex.map(probe, vols_meta) if v}


# ─── COS 上传（XML API，签名按腾讯云「请求签名」文档，标准库实现）───

def cos_authorization(secret_id, secret_key, method, path, headers, now=None, ttl=900):
    start = int(now if now is not None else time.time()) - 60
    key_time = f'{start};{start + ttl + 60}'
    sign_key = hmac.new(secret_key.encode(), key_time.encode(), hashlib.sha1).hexdigest()
    hs = sorted((urllib.parse.quote(k.lower(), safe='-_.~'), urllib.parse.quote(str(v), safe='-_.~'))
                for k, v in headers.items())
    http_string = f'{method.lower()}\n{path}\n\n' + '&'.join(f'{k}={v}' for k, v in hs) + '\n'
    sts = f'sha1\n{key_time}\n{hashlib.sha1(http_string.encode()).hexdigest()}\n'
    sig = hmac.new(sign_key.encode(), sts.encode(), hashlib.sha1).hexdigest()
    return (f'q-sign-algorithm=sha1&q-ak={secret_id}&q-sign-time={key_time}&q-key-time={key_time}'
            f'&q-header-list={";".join(k for k, _ in hs)}&q-url-param-list=&q-signature={sig}')


class Cos:
    def __init__(self):
        self.sid = os.environ['COS_SECRET_ID']
        self.skey = os.environ['COS_SECRET_KEY']
        self.bucket = os.environ['COS_BUCKET']
        self.region = os.environ.get('COS_REGION', 'ap-shanghai')
        self.host = f'{self.bucket}.cos.{self.region}.myqcloud.com'

    def put(self, key, body, content_type, cache_control, tries=5):
        path, last = '/' + key, None
        for i in range(tries):
            headers = {'Host': self.host, 'Content-Type': content_type, 'Cache-Control': cache_control,
                       'Content-Length': str(len(body))}
            # 与 cos-nodejs-sdk-v5 一样只签 Host
            headers['Authorization'] = cos_authorization(self.sid, self.skey, 'PUT', path, {'Host': self.host})
            req = urllib.request.Request(f'https://{self.host}{urllib.parse.quote(path, safe="/,")}',
                                         data=body, method='PUT', headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    r.read()
                    return
            except urllib.error.HTTPError as e:
                try:
                    msg = e.read()[:300].decode('utf-8', 'replace')
                except (http.client.HTTPException, OSError):  # 错误响应体读到一半断了，按 5xx 一样重试
                    msg = '(响应体读取中断)'
                last = RuntimeError(f'PUT {key} → {e.code} {msg}')
                # 5xx、限流、签名过期（deploy.yml 10-05 遇到过）重试，其它 4xx 直接报
                if not (e.code >= 500 or e.code in (408, 429) or 'Signature' in msg or 'RequestTimeTooSkewed' in msg):
                    raise last from None
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ConnectionError) as e:
                last = e
            time.sleep(0.5 * 2 ** i)
        raise last


    def etag(self, key, tries=3):
        """HEAD 取对象 ETag（单段上传时就是内容 MD5）；对象不存在返回 None。"""
        path, last = '/' + key, None
        for i in range(tries):
            headers = {'Host': self.host}
            headers['Authorization'] = cos_authorization(self.sid, self.skey, 'HEAD', path, {'Host': self.host})
            req = urllib.request.Request(f'https://{self.host}{urllib.parse.quote(path, safe="/,")}',
                                         method='HEAD', headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    return r.headers.get('ETag', '').strip('"').lower() or None
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return None
                last = e
                if not (e.code >= 500 or e.code in (408, 429)):
                    raise
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ConnectionError) as e:
                last = e
            time.sleep(0.5 * 2 ** i)
        raise last


def walk_files(root):
    for d, _, fs in os.walk(root):
        for f in fs:
            full = os.path.join(d, f)
            yield full, os.path.relpath(full, root).replace(os.sep, '/')


def cos_main_image(man):
    """有 bim:cos 的 canvas 主图改指 COS 黑白整页（单页书 Image，合扫页 SpecificResource＋xywh），页序记进 bim:leaf；见 cos_body.py。"""
    import cos_body
    new, st = cos_body.rebody(man)
    if st['no_leaf']:
        raise SystemExit(f'❌ {st["no_leaf"]} 个 canvas 取不到页序，不能改主图')
    return new


OLD_TIER = re.compile(r'^iiif/[^/]+/[^/]+/(?:[A-Za-z][A-Za-z0-9]*/)?\d{4}[a-z]?/(?:full/[^/]+/0/default\.(?:webp|jpg)|info\.json)$')


def drop_old_tiers(root):
    """删掉本地输出里的旧本站档（<册>/[段/]<页序>/full/…、info.json），只留 manifest、Collection、srcbw。返回删了几个。"""
    n = 0
    for full, key in list(walk_files(root)):
        if OLD_TIER.match(key):
            os.remove(full)
            n += 1
    return n


def upload_tree(root, workers=16, force=False):
    """分三批传：图和 info.json → 各册 manifest → 书级 Collection。前一批有失败就抛出，后一批不传，
    线上不会出现指向缺图的 manifest、指向缺 manifest 的 Collection。

    图和 info.json 先 HEAD 一下，桶里 ETag（＝内容 MD5）与本地一致就跳过：重跑某册不再把几千个文件重传。
    manifest 和 Collection 小而且会变，每次都传。force=True 不看 ETag，全部重传。
    返回里的 uploaded 是真正写过的 key，供 verify_online 只核对这些。"""
    files = list(walk_files(root))
    # 内容闸：srcbw 下只收 1-bit 无损 WebP、宽 ≤1600；一个不合格就整批拒传（什么都不写）。其它新书不再传旧的 1200／300／原宽档。
    bad = []
    for full, key in files:
        if '/srcbw/' in key:
            with open(full, 'rb') as fh:
                why = pagemeta.check_cos_webp(fh.read()) if key.endswith('.webp') else '不是 .webp'
            if why:
                bad.append(f'{key}：{why}')
    if bad:
        raise SystemExit(f'❌ srcbw 内容闸拒传 {len(bad)} 个文件（规格：1-bit 无损 WebP、宽≤1600）：\n  ' + '\n  '.join(bad[:20]))
    cos = Cos()
    coll = [f for f in files if f[1] == collection_key()]
    mans = [f for f in files if f[1].endswith('/manifest.json') and f not in coll]
    early = [f for f in files if f not in coll and f not in mans]
    early_keys = {k for _, k in early}
    uploaded, skipped = [], []

    def put(item):
        full, key = item
        with open(full, 'rb') as fh:
            body = fh.read()
        if not force and key in early_keys and cos.etag(key) == hashlib.md5(body).hexdigest():
            skipped.append(key)
            return 0
        if key.endswith('.webp'):
            cos.put(key, body, 'image/webp', IMAGE_CACHE)
        else:
            cos.put(key, body, 'application/json; charset=utf-8', JSON_CACHE)
        uploaded.append(key)
        return len(body)

    t0, total = time.perf_counter(), 0
    for batch in (early, mans, coll):
        with cf.ThreadPoolExecutor(workers) as ex:
            for n in ex.map(put, batch):
                total += n
    return {'files': len(files), 'uploaded': len(uploaded), 'skipped': len(skipped), 'bytes': total,
            'seconds': round(time.perf_counter() - t0, 1), 'uploaded_keys': sorted(uploaded)}


# ─── 线上核对 ───

SKIP_SAMPLE_RATE = 0.02  # 跳过的文件（上次已核对过）再随机抽这么多重新核对，抽不到 20 个就取 20 个


def pick_verify_files(files, uploaded_keys, rnd=None):
    """要核对的文件：本次真正写过的全部，加上 manifest／Collection，再从跳过的里面抽样。
    uploaded_keys 为 None（没做上传，或 --force）时核对全部。"""
    if uploaded_keys is None:
        return list(files)
    rnd = rnd or random.Random()  # 每次运行抽不一样的，多跑几次就把跳过的文件轮流核对到
    up = set(uploaded_keys)
    must = [f for f in files if f[1] in up or f[1].endswith('manifest.json')]
    rest = [f for f in files if f not in must]
    n = min(len(rest), max(20, int(len(rest) * SKIP_SAMPLE_RATE)))
    return must + rnd.sample(rest, n)


def verify_online(root, workers=16, uploaded_keys=None):
    """从数据域名取回本次生成的文件，比对字节。
    给了 uploaded_keys 就只核对新写的加抽样（经 EdgeOne 把全册约 2.8 GB 拉一遍不划算）。"""
    files = pick_verify_files(list(walk_files(root)), uploaded_keys)
    bad = []

    def check(item):
        full, key = item
        with open(full, 'rb') as fh:
            want = fh.read()
        try:
            # 带查询串绕开 EdgeOne 里可能残留的旧缓存（缓存键含查询串，current/ 的 ?v= 也靠这个）
            got, hdr = http_get(public_url(key) + f'?verify={int(time.time())}', timeout=60, tries=3)
        except Exception as e:  # noqa: BLE001
            return key, f'取不到：{e}'
        if got != want:
            return key, f'内容不一致（线上 {len(got)} B，本地 {len(want)} B）'
        ct = hdr.get('Content-Type', '')
        if key.endswith('.webp') and ct != 'image/webp':
            return key, f'Content-Type={ct}'
        return None

    t0 = time.perf_counter()
    with cf.ThreadPoolExecutor(workers) as ex:
        for r in ex.map(check, files):
            if r:
                bad.append(r)
    return {'checked': len(files), 'bad': bad, 'seconds': round(time.perf_counter() - t0, 1)}


def sample_sheet(out_dir, report, n=20, seed=388):
    """抽 n 页阅读档复制到 out_dir/../samples，供人眼看（workflow 作为工件上传）。"""
    rnd = random.Random(seed)
    pool = [(v, c['seq'], dict((t[0], t[1]) for t in c['tiers'])['read'])
            for v, r in report['volumes'].items() for c in r['canvases']]
    pick = sorted(rnd.sample(pool, min(n, len(pool))))
    dest = os.path.join(os.path.dirname(os.path.abspath(out_dir)), 'samples')
    os.makedirs(dest, exist_ok=True)
    for v, seq, w in pick:
        src = os.path.join(out_dir, tier_key(v, seq, w))   # v 是 report 的册键（字符串，与册目录同写法）
        with open(src, 'rb') as a, open(os.path.join(dest, f'vol{v}-{seq}-read.webp'), 'wb') as b:
            b.write(a.read())
    return [f'vol{v}/{seq}' for v, seq, _ in pick]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--vols', required=True, help='册号，逗号分隔，如 02,03；all＝全部 99 册')
    ap.add_argument('--leaves', help='只切这些 IA leaf（本地试跑用，逗号分隔）；给了就不传 Collection')
    ap.add_argument('--out', required=True, help='输出目录（其下按 COS key 布局）')
    ap.add_argument('--cache', default=None, help='tif zip 缓存目录（默认 <out>/../cache）')
    ap.add_argument('--jobs', type=int, default=None, help='切片进程数（默认 CPU 核数）')
    ap.add_argument('--no-commons', action='store_true', help='不查 Commons、不挂 Commons 回退')
    ap.add_argument('--no-commons-warp', action='store_true',
                    help='--source pages：不在 canvas 里写 Commons 摆正矩阵（bim:commons，海外读者改读 Commons 缩略图用）')
    ap.add_argument('--no-pagemeta', action='store_true',
                    help='--source pages：不在 canvas 里写页面范围（bim:page，cv 页面范围旁车）；缺省有旁车就写')
    ap.add_argument('--src-tier', action='store_true',
                    help='bim:page 里写源图档地址（iiif/<书>/<册>/src/…，合扫整幅图）；只在源图档已上传后加')
    ap.add_argument('--upload', action='store_true')
    ap.add_argument('--verify', action='store_true')
    ap.add_argument('--force', action='store_true', help='不看桶里已有的 ETag，图全部重传、核对也核全部')
    ap.add_argument('--report', help='把报告 JSON 写到这里')
    ap.add_argument('--images-only', action='store_true',
                    help='只传图和 info.json，不传（也不核对）册 manifest 与书级 Collection：换图源册先把新图铺好，'
                         '再不带本参数重跑一次（图 ETag 跳过）发 manifest，线上书影与 book-text 坐标可同时切换')
    ap.add_argument('--image-seg', default='', help='图路径的版本段，如 qiefen2（换图源册用，图放 <册>/<段>/<页序>/…）；缺省不加')
    ap.add_argument('--cos-tier', action='store_true',
                    help='canvas 写 bim:cos（国内单版整页 1-bit WebP；必须先用 wyg_src_tier.py --bw 传好整页图）')
    ap.add_argument('--no-ia', action='store_true', help='canvas 不挂 Internet Archive 回退（换图源册：页号已重编，不再对应 IA 叶号；同时要 --no-commons）')
    ap.add_argument('--rev', type=int, help='--source pages：钉页表版本（暂存版也取）；缺省取最新已发布版，跳过 staged')
    ap.add_argument('--source', choices=['ia', 'pages'], default='ia',
                    help='源图：ia＝自己下 IA tif 并按裁剪框表拆页（旧法）；pages＝读 cv 页表与页图（推荐）')
    a = ap.parse_args(argv)

    vols_meta = load_volumes()
    global IMAGE_SEG
    IMAGE_SEG = a.image_seg
    splits = load_splits()
    vols = sorted(vols_meta) if a.vols == 'all' else [int(v) for v in a.vols.split(',') if v.strip()]
    for v in vols:
        if v not in vols_meta:
            raise SystemExit(f'❌ 没有第 {v} 册（共 {len(vols_meta)} 册）')
    leaves = {int(x) for x in a.leaves.split(',')} if a.leaves else None
    if leaves and a.upload:
        raise SystemExit('❌ --leaves 只用于本地试跑：带着它上传会用残缺的 manifest 盖掉线上整册的')
    out = os.path.abspath(a.out)
    cache = os.path.abspath(a.cache or os.path.join(os.path.dirname(out), 'cache'))
    os.makedirs(out, exist_ok=True)
    os.makedirs(cache, exist_ok=True)

    report = {'book': BOOK_ID, 'volumes': {}}
    for v in vols:
        meta = vols_meta[v]
        t0 = time.perf_counter()
        print(f'vol{v:02d} {meta["ia"]}（{meta["leaves"]} 叶，{meta["juan"]}）…', flush=True)
        table = None
        if a.source == 'pages':
            table = load_page_table(v, rev=a.rev)
            if table is None:
                raise SystemExit(f'❌ vol{v:02d} 还没有 cv 页表' + (f' r{a.rev:03d}' if a.rev else '（guji source ia／register 先登记）'))
            print(f'  页表 r{table["rev"]:03d}：{len(table["pages"])} 页', flush=True)
        r = slice_volume(v, meta, splits, out, cache, leaves, a.jobs, table=table)
        if table is not None:
            r['stats']['page_table'] = f'r{table["rev"]:03d}'
        if not a.no_commons_warp:
            by_seq = {p['seq']: p for p in table['pages']}
            n_warp = 0
            for c in r['canvases']:
                try:
                    c['commons_warp'] = commons_warp.canvas_commons(table, by_seq[c['seq']])
                except (ValueError, KeyError) as e:
                    print(f'  ⚠ {c["seq"]} Commons 摆正矩阵算不出（{e}），本页不挂', file=sys.stderr)
                    c['commons_warp'] = None
                n_warp += bool(c['commons_warp'])
            r['stats']['commons_warp'] = n_warp
        if table is not None and not a.no_pagemeta:
            r['stats']['pagemeta'] = attach_pagemeta(table, v, r['canvases'], with_src_tier=a.src_tier, with_cos=a.cos_tier)
        r['stats']['wall_s'] = round(time.perf_counter() - t0, 1)
        commons = None if a.no_commons else usable_commons(v, meta, commons_file(meta['ia']))
        man = build_manifest(v, meta, r['canvases'], commons, ia=not a.no_ia)
        if a.cos_tier:
            man = cos_main_image(man)   # 主图缺省指 COS 1600 黑白整页（旧本站档 12-08 已删）
        r['stats']['commons'] = commons['name'] if commons else None
        p = os.path.join(out, manifest_key(v))
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(man, f, ensure_ascii=False, separators=(',', ':'))
        report['volumes'][f'{v:02d}'] = r
        print('  ' + json.dumps(r['stats'], ensure_ascii=False), flush=True)

    if not leaves:
        present = set(vols)
        try:
            present |= existing_volumes(vols_meta)
        except RuntimeError as e:
            if a.upload:
                raise SystemExit(f'❌ {e}；不更新 Collection，免得漏掉已上线的册') from None
            print(f'  ⚠ {e}；本地 Collection 只列本次的册', file=sys.stderr)
        with open(os.path.join(out, collection_key()), 'w', encoding='utf-8') as f:
            json.dump(build_collection(vols_meta, present), f, ensure_ascii=False, separators=(',', ':'))

    report['samples'] = sample_sheet(out, report)
    if a.images_only:
        for root, _, names in os.walk(out):
            for n in names:
                if n == 'manifest.json':
                    os.remove(os.path.join(root, n))
    if a.upload:
        if a.cos_tier:
            report['dropped_old_tiers'] = drop_old_tiers(out)   # 主图已指黑白整页：旧 1200／300／原宽档不再上传
        report['upload'] = upload_tree(out, force=a.force)
        up_keys = report['upload'].pop('uploaded_keys')
        print('上传：' + json.dumps(report['upload'], ensure_ascii=False), flush=True)
    if a.verify:
        report['verify'] = verify_online(out, uploaded_keys=None if (a.force or not a.upload) else up_keys)
        v = report['verify']
        print(f'核对：{v["checked"]} 个文件，{len(v["bad"])} 个不对', flush=True)
        for key, why in v['bad'][:50]:
            print(f'  ✗ {key}：{why}')
    if a.report:
        slim = {**report, 'volumes': {k: {'stats': r['stats'], 'canvases': [c['seq'] for c in r['canvases']]}
                                      for k, r in report['volumes'].items()}}
        with open(a.report, 'w', encoding='utf-8') as f:
            json.dump(slim, f, ensure_ascii=False, indent=1)
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf-8') as f:
            f.write(markdown_summary(report))
    if a.verify and report['verify']['bad']:
        sys.exit(1)


def markdown_summary(report):
    lines = ['## 四庫總目 IIIF 切片', '',
             '| 册 | canvas | 缩略 KB | 阅读 KB | 放大 KB | 三档均值 KB | 合计 MB | 编码 s/页 | 本册用时 s | Commons |',
             '|---|---|---|---|---|---|---|---|---|---|']
    for v, r in report['volumes'].items():
        st = r['stats']
        mk = st['mean_kb']
        lines.append(f"| {v} | {st['canvases']} | {mk.get('thumb')} | {mk.get('read')} | {mk.get('zoom')} | "
                     f"{st['mean_page_kb']} | {st['bytes_total'] / 1e6:.1f} | {st['encode_s_per_page']} | "
                     f"{st['wall_s']} | {st['commons'] or '—'} |")
    if 'upload' in report:
        u = report['upload']
        lines += ['', f"上传：{u['files']} 个文件，新写 {u['uploaded']}、跳过已存在 {u['skipped']}，{u['bytes'] / 1e6:.1f} MB，{u['seconds']} s"]
    if 'verify' in report:
        v = report['verify']
        lines += ['', f"线上核对：{v['checked']} 个文件（新写的全核，跳过的抽样），{len(v['bad'])} 个不对（{v['seconds']} s）"]
        lines += [f'- ✗ `{k}`：{why}' for k, why in v['bad'][:30]]
    lines += ['', '抽看 20 页（阅读档在工件 samples/）：' + '、'.join(report.get('samples', [])), '']
    return '\n'.join(lines)


if __name__ == '__main__':
    main()
