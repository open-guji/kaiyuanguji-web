"""四庫總目（文淵閣本）海外书影：Commons DjVu 缩略图 → 本站页图的摆正矩阵。

页表（cv guji-pages/1，`encoding: wyg-frame-*`）每页有 `djvu_page`、`half`、`frame{pts,pad}`、`src`；
本站页图就是按这套版框从 600dpi DjVu 原图透视摆正裁出来的。海外读者改读 Commons 的 3840 宽缩略图时，
前端要把缩略图摆成同一张页图（逐字框、高亮都在页图坐标里）。这里算出「缩略图像素 → 页图像素」的 3×3 矩阵，写进 canvas，
前端只管套矩阵，不碰页表。算法按 A20 的参考实现（commons_warp.py::page_matrix，Commons 3840 摆正与本站图墨迹 IoU 0.91/0.94）。

Commons 缩略图只有 1920／3840 两档（2560 等非标准档报 400）；地址前端直接拼，不查 API（API 对我们限流 429）。
"""
import math
import re
import urllib.parse

THUMB_W = 3840
# DjVu 原图像素：冊 1–4 是 4296×6064，冊 5 是 4081×6048（A20 实测）
DJVU_SIZE = {1: (4296, 6064), 2: (4296, 6064), 3: (4296, 6064), 4: (4296, 6064), 5: (4081, 6048)}


def solve_homography(src, dst):
    """四点对应 → 3×3 单应矩阵（h33=1），纯 Python 高斯消元。"""
    a, b = [], []
    for (x, y), (u, v) in zip(src, dst):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.append(u)
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y]); b.append(v)
    n = 8
    m = [row + [bb] for row, bb in zip(a, b)]
    for i in range(n):
        p = max(range(i, n), key=lambda r: abs(m[r][i]))
        if abs(m[p][i]) < 1e-12:
            raise ValueError('四点退化，解不出单应矩阵')
        m[i], m[p] = m[p], m[i]
        for r in range(n):
            if r != i:
                f = m[r][i] / m[i][i]
                m[r] = [x - f * y for x, y in zip(m[r], m[i])]
    h = [m[i][n] / m[i][i] for i in range(n)]
    return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1.0]]


def _matmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def page_matrix(page, djvu_w, djvu_h):
    """页表一页 → 缩略图像素到页图像素的 3×3 矩阵（按 m[2][2] 归一）。

    四角：右半叶 [mt, t_R, b_R, mb]，左半叶 [t_L, mt, mb, b_L]（左上、右上、右下、左下），mt/mb 是版心两线中点。
    w0、h0 按原像素算；pts 按 k=缩略图宽/DjVu 原宽缩放后再求 Hm（→ 0..w0 × 0..h0）；
    T = 平移(l,t)·Hm，右半叶 l=0、r=o，左半叶 l=o、r=0；页图 W=w0+l+r、H=h0+t+b（应等于页表 w、h）。
    """
    fr = page['frame']
    p, pad = fr['pts'], fr['pad']
    mt = [(p['t_xl'][i] + p['t_xr'][i]) / 2 for i in (0, 1)]
    mb = [(p['b_xl'][i] + p['b_xr'][i]) / 2 for i in (0, 1)]
    if page['half'] == '右':
        quad, l, r = [mt, p['t_R'], p['b_R'], mb], 0, pad['o']
    elif page['half'] == '左':
        quad, l, r = [p['t_L'], mt, mb, p['b_L']], pad['o'], 0
    else:
        raise ValueError(f'half 只认 右／左：{page["half"]!r}')
    w0 = round(math.dist(quad[1], quad[0]))
    h0 = round(math.dist(quad[3], quad[0]))
    if page.get('w') and page.get('h'):
        # 取整正好落在 .5 附近时，float32／float64 会差 1px；页图已经按页表的 w、h 裁出来了，以页表为准反推 w0、h0
        w1, h1 = page['w'] - l - r, page['h'] - pad['t'] - pad['b']
        if abs(w1 - w0) <= 1 and abs(h1 - h0) <= 1:
            w0, h0 = w1, h1
    k = THUMB_W / djvu_w
    hm = solve_homography([[x * k, y * k] for x, y in quad], [(0, 0), (w0, 0), (w0, h0), (0, h0)])
    m = _matmul([[1, 0, l], [0, 1, pad['t']], [0, 0, 1]], hm)
    s = m[2][2]
    W, H = w0 + l + r, h0 + pad['t'] + pad['b']
    return [[v / s for v in row] for row in m], (W, H)


def djvu_volume(source):
    """Commons 来源项 → Commons 冊号（`…0005冊.djvu` → 5）；认不出返回 None。"""
    m = re.search(r'(\d{4})冊\.djvu', source.get('commons_title') or source.get('name') or '')
    return int(m.group(1)) if m else None


def thumb_url(source, djvu_page):
    """`…/commons/<a>/<ab>/<文件名>` → `…/commons/thumb/<a>/<ab>/<文件名>/page<N>-3840px-<文件名>.jpg`（md5 目录直接取原址）。"""
    url = source['commons_url']
    pre, _, rest = url.partition('/wikipedia/commons/')
    if not rest:
        raise ValueError(f'commons_url 不是 upload 原址：{url}')
    name = rest.rsplit('/', 1)[1]
    return f'{pre}/wikipedia/commons/thumb/{rest}/page{djvu_page}-{THUMB_W}px-{name}.jpg'


def canvas_commons(table, page):
    """页表一页 → canvas 的 `bim:commons` 字段；这页不带版框／来源不是 Commons 返回 None。"""
    if not page.get('frame') or not page.get('djvu_page'):
        return None
    src = next((s for s in table.get('sources', []) if s.get('key') == page.get('src')), None)
    if not src or src.get('kind') != 'commons' or not src.get('commons_url'):
        return None
    n = djvu_volume(src)
    if n not in DJVU_SIZE:
        return None
    dw, dh = DJVU_SIZE[n]
    m, (W, H) = page_matrix(page, dw, dh)
    if (W, H) != (page['w'], page['h']):
        # 页表宽高与按版框算出的差 1px 以内已在 page_matrix 里以页表为准；差更多说明页表不是这套版框，不挂
        return None
    return {
        'url': thumb_url(src, page['djvu_page']),
        'width': THUMB_W, 'height': round(dh * THUMB_W / dw),
        'matrix': [float(f'{v:.10g}') for row in m for v in row],   # 10 位有效数字（透视项只有 1e-6 量级，按小数位取整会丢精度）
        # 指纹：页表 rev＋本页图 sha256；换版时这两项变了矩阵才会跟着重算（A20 要求）
        'table_rev': table.get('rev'), 'page_sha256': page.get('sha256'),
        'attribution': '景印文淵閣四庫全書，Wikimedia Commons',
    }


# ─── 通用：任一部 Commons 来源的书（全唐文、史記、脉经、朱楓林集…）────────────────────────────
# 四庫總目（文淵閣本）按版框透视摆正，走上面的 canvas_commons；别的书页图是源件某页的原样或裁剪，
# 页面范围旁车（guji-pagemeta/1）给出「页图 → 源页」的 H，或页表 ops 只有 crop，就能直接算出「缩略图 → 页图」矩阵。
# Commons 的 DjVu／PDF 页缩略图（pageN-<宽>px-<文件名>.jpg）按该页原尺寸等比缩放，宽度可放大，所以矩阵就是 inv(k·H)。
# 档位一律 3840（Commons 页缩略图的最高档）。

PAGE_NO_RE = re.compile(r'[_/](\d{1,5})\.(?:tiff?|jpe?g|jp2|png|pbm|pgm|ppm)$', re.I)   # 哈佛 IIIF 的 s1:v03/0002.jpg 页号前是 /


def commons_file_url(source):
    """Commons 来源项 → upload.wikimedia.org 原址；`commons_url` 空时按 `commons_title` 的 md5 目录推出。认不出返回 None。"""
    url = source.get('commons_url')
    if url:
        return url if '/wikipedia/commons/' in url else None
    title = source.get('commons_title') or ''
    if not title.startswith('File:'):
        return None
    import hashlib
    name = title[len('File:'):].strip().replace(' ', '_')
    if not name:
        return None
    name = name[0].upper() + name[1:]
    h = hashlib.md5(name.encode('utf-8')).hexdigest()
    return f'https://upload.wikimedia.org/wikipedia/commons/{h[0]}/{h[:2]}/{urllib.parse.quote(name)}'


def thumb_url_w(file_url, page_no, width):
    pre, _, rest = file_url.partition('/wikipedia/commons/')
    name = rest.rsplit('/', 1)[1]
    return f'{pre}/wikipedia/commons/thumb/{rest}/page{page_no}-{width}px-{name}.jpg'


def source_page_no(page):
    """页表一页的 `src`（`s1:CADAL01022799_0002.tif`）→ 源件页号 2；页表已有 `djvu_page` 用它。认不出返回 None。"""
    if page.get('djvu_page'):
        return int(page['djvu_page'])
    ref = page.get('src') or ''
    _, _, comp = ref.partition(':')
    m = PAGE_NO_RE.search(comp)
    return int(m.group(1)) if m and int(m.group(1)) > 0 else None


def page_to_source(page, entry=None):
    """页图 → 源页的 (H 3×3, 源页宽, 源页高)；算不出返回 None。
    - 旁车有这页且 `src.id` 指向源件（`s1:…`）：H、源页宽高照旁车；
    - 否则页表 ops 只有 crop（或没有 ops）：H＝平移，源页宽高只有在没有 ops 时才知道（＝页图宽高）。"""
    if entry and not str(entry.get('src', {}).get('id', '')).startswith('sha256:'):
        H = [[float(v) for v in r] for r in entry['H']]
        return H, int(entry['src']['w']), int(entry['src']['h'])
    ops = page.get('ops') or []
    if ops:
        return None   # 裁过的页没有旁车就不知道源页尺寸，不挂
    if entry and any(abs(a - b) > 1e-9 for a, b in zip([v for r in entry['H'] for v in r], [1, 0, 0, 0, 1, 0, 0, 0, 1])):
        return None   # 旁车以页图本身为源图且不是单位阵：不是原样页，不挂
    return [[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], int(page['w']), int(page['h'])


def _inv3(m):
    (a, b, c), (d, e, f), (g, h, i) = m
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if abs(det) < 1e-12:
        return None
    return [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
            [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
            [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]]


def canvas_commons_generic(table, page, entry=None, attribution=None, equiv_src=None):
    """页表一页（＋旁车该页）→ canvas 的 `bim:commons`；来源不是 Commons、认不出源件页号或算不出矩阵返回 None。
    equiv_src：页表来源是原图件、但 Commons 有同批扫描整册文件时，调用方给出 {'commons_title': …}（见 commons-equiv.json），当作 Commons 来源用。"""
    src = equiv_src or next((s for s in table.get('sources', []) if s.get('key') == (page.get('src') or '').partition(':')[0]), None)
    if not src or (not equiv_src and src.get('kind') != 'commons'):
        return None
    file_url = commons_file_url(src)
    if file_url and not file_url.lower().endswith(('.djvu', '.pdf')):
        return None
    # PDF（脉经）：每页就是一整张内嵌图铺满、无边距，矩阵与 DjVu 同法（A20 12-08 对 pdfium 渲染核过 IoU 0.94–0.98、零偏移）。
    # Commons 按 150dpi 渲 PDF，页面尺寸小的 PDF 缩略图会是放大的糊图；要清楚得把 PDF 页面尺寸设成原图像素÷150×72 pt 再传。
    n = source_page_no(page)
    p2s = page_to_source(page, entry)
    if not file_url or not n or not p2s:
        return None
    H, sw, sh = p2s
    tw = THUMB_W   # 一律取 Commons 最高档 3840（4096 起报 400）：不走我们的流量，越清楚越好（用户 12-08）
    k = tw / sw
    inv = _inv3([[k * v for v in H[0]], [k * v for v in H[1]], list(H[2])])
    if inv is None or abs(inv[2][2]) < 1e-12:
        return None
    z = inv[2][2]
    return {
        'url': thumb_url_w(file_url, n, tw),
        'width': tw, 'height': round(sh * k),
        'matrix': [float(f'{v / z:.10g}') for r in inv for v in r],
        'table_rev': table.get('rev'), 'page_sha256': page.get('sha256'),
        'attribution': attribution or 'Wikimedia Commons',
    }
