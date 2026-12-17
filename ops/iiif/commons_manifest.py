#!/usr/bin/env python3
"""给线上书影 manifest 补 `bim:commons`（读者默认读 Wikimedia Commons，连不上退回 COS），图片对象不动。

背景：用户 12-08 定书影一律默认读 Commons（参照四庫總目），国内读者也先探测 Commons，连不上再读 COS。
四庫總目的 manifest 由 siku_zongmu_iiif.py 写好了 bim:commons；别的书（pages_iiif.py 出的）原来只有本站图／bim:cos。
本脚本取线上 manifest，按它写的页表版本（metadata「頁表」rNNN）取 cv 页表与页面范围旁车，
逐页用 commons_warp.canvas_commons_generic 算出 Commons 缩略图地址与「缩略图 → 页图」矩阵，写进 canvas，只重传 manifest。

对位：canvas 宽高必须与页表这页的 w、h 相同，否则这页不挂（宁缺勿错）。页表来源不是 Commons 的书（北行日錄等）整册跳过。
幂等：同样的输入再跑一遍内容不变，不重传。旧 manifest 备份到 <out>/backup/。

用法：
  python3 ops/iiif/commons_manifest.py --book 995ejelvk0 --vols 001,014 --out /tmp/cm            # 只生成
  python3 ops/iiif/commons_manifest.py --book 995ejelvk0 --vols all --out /tmp/cm --upload      # 上传（要 COS secrets）
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import siku_zongmu_iiif as S  # noqa: E402
import commons_warp as CW  # noqa: E402
import pagemeta  # noqa: E402


def manifest_rev(man):
    """manifest metadata 里的「頁表」rNNN → NNN；没写返回 None（调用方取最新已发布版）。"""
    for md in man.get('metadata') or []:
        if (md.get('label') or {}).get('zh') == ['頁表']:
            m = re.fullmatch(r'r(\d+)', ((md.get('value') or {}).get('zh') or [''])[0])
            if m:
                return int(m.group(1))
    return None


def canvas_page_map(table, canvases):
    """canvas → 页表这一页。pages_iiif.py 把 seq 改成了页号（seq_by_page），史記等改过页序编号的带 `bim:leaf`；
    其余 canvas 尾段就是页表 seq。返回 [(canvas, 页表页或 None)]。"""
    by_seq = {p['seq']: p for p in table['pages']}
    by_page = {p['page']: p for p in table['pages'] if isinstance(p.get('page'), int)}
    renumbered = all(len(p['seq']) == 4 for p in table['pages']) and len(by_page) == len(table['pages'])
    out = []
    for c in canvases:
        tail = c['id'].rsplit('/', 1)[1]
        leaf = c.get('bim:leaf')
        if isinstance(leaf, dict) and isinstance(leaf.get('leaf'), int):
            p = by_seq.get(f'{leaf["leaf"]:04d}{leaf.get("part", "")}')
        elif renumbered and tail.isdigit():
            p = by_page.get(int(tail))
        else:
            p = by_seq.get(tail)
        out.append((c, p))
    return out


def cos_of(p, entry, ledger, book_id, vol_dir, cos_w, public_url):
    """页表一页 → bim:cos，与 pages_iiif.py --cos-tier 同一规矩：manager 的账优先，其次旁车（合扫页），否则单页整页图。"""
    led = pagemeta.bim_cos_from_ledger(ledger, p['seq'], public_url)
    if led:
        return led
    if entry is not None and not pagemeta._identity(entry['H']):
        return pagemeta.bim_cos(entry, public_url, book_id, vol_dir, cos_w)
    return pagemeta.bim_cos_page(p['seq'], p['w'], p['h'], public_url, book_id, vol_dir, cos_w)


def equiv_source(table, path=os.path.join(HERE, 'commons-equiv.json')):
    """这册页表的来源是原图件、Commons 上有同批扫描整册文件（commons-equiv.json）时，给出 Commons 来源项；否则 None。"""
    try:
        with open(path, encoding='utf-8') as f:
            e = json.load(f).get(table.get('book_id'))
    except FileNotFoundError:
        return None
    if not e or not str(table.get('vol', '')).isdigit():
        return None
    return {'key': 'equiv', 'kind': 'commons', 'commons_title': e['title'].format(n=int(table['vol']))}


def attach(man, table, sidecar, attribution=None, cos=None):
    """给 manifest 的每个 canvas 写 bim:commons（算得出且宽高对得上的页）。
    cos＝(ledger, book_id, vol_dir, 宽, public_url) 时同时写 bim:cos（整页黑白图要先传好）。返回 (新 manifest, 统计)。"""
    entries = (sidecar or {}).get('pages', {})
    stats = {'canvases': len(man.get('items', [])), 'commons': 0, 'no_page': 0, 'size_mismatch': 0, 'not_commons': 0, 'cos': 0}
    items = []
    equiv = equiv_source(table)
    for c, p in canvas_page_map(table, man.get('items', [])):
        nc = {k: v for k, v in c.items() if k != 'bim:commons'}
        if cos and p is not None and (int(p['w']), int(p['h'])) == (int(c['width']), int(c['height'])):
            nc['bim:cos'] = cos_of(p, entries.get(p['seq']), *cos)
            stats['cos'] += 1
        if p is None:
            stats['no_page'] += 1
        elif (int(p['w']), int(p['h'])) != (int(c['width']), int(c['height'])):
            stats['size_mismatch'] += 1
        else:
            cm = CW.canvas_commons_generic(table, p, entries.get(p['seq']), attribution, equiv)
            if cm:
                nc['bim:commons'] = cm
                stats['commons'] += 1
            else:
                stats['not_commons'] += 1
        items.append(nc)
    return {**man, 'items': items}, stats


def attribution_of(man):
    """canvas 的 alt 文字：manifest 的「影像來源」＋ Wikimedia Commons。"""
    for md in man.get('metadata') or []:
        if (md.get('label') or {}).get('zh') == ['影像來源']:
            v = ((md.get('value') or {}).get('zh') or [''])[0]
            if v:
                return f'{v}，Wikimedia Commons' if 'Commons' not in v else v
    return 'Wikimedia Commons'


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--book', required=True)
    ap.add_argument('--vols', required=True, help='册号，逗号分隔；all＝pages-books.json（及 book-text 自做书）里列的全部')
    ap.add_argument('--out', required=True)
    ap.add_argument('--cos', action='store_true', help='同时写 bim:cos（国内黑白整页图；必须先跑 bw_tier 传好，上传前逐册抽查图在）')
    ap.add_argument('--upload', action='store_true')
    ap.add_argument('--report')
    a = ap.parse_args(argv)
    if a.book == '96mid1ogzk':
        raise SystemExit('❌ 四庫總目的 bim:commons 由 siku_zongmu_iiif.py 写（版框透视摆正），不走这里')

    import pages_iiif as P
    books = P.load_books()
    if a.book not in books:
        raise SystemExit(f'❌ 书目里没有 {a.book}')
    meta = books[a.book]
    S.BOOK_ID = a.book
    all_vols = sorted(meta['vols'], key=int)
    want = None if a.vols == 'all' else {int(x) for x in a.vols.split(',') if x.strip()}
    vols = [v for v in all_vols if want is None or int(v) in want]
    if not vols:
        raise SystemExit(f'❌ {a.book} 没有这些册：{a.vols}')
    out = os.path.abspath(a.out)
    report = {'book': a.book, 'volumes': {}}
    changed, failed = [], []
    for v in vols:
        try:
            raw, _ = S.http_get(f'{S.public_url(S.manifest_key(v))}?t={os.getpid()}', tries=3)
        except Exception as e:  # noqa: BLE001
            code = getattr(e, 'code', None)
            if code in (403, 404):
                print(f'  · 第 {v} 册：线上没有 manifest（{code}），跳过', flush=True)
                report['volumes'][v] = {'skip': f'no manifest {code}'}
                continue
            failed.append((v, str(e)))
            continue
        try:
            man = json.loads(raw)
            rev = manifest_rev(man)
            table = S.load_page_table(v, rev=rev) if rev else S.load_page_table(v)
            if table is None:
                raise RuntimeError(f'页表 r{rev} 取不到')
            sidecar = pagemeta.load_pagemeta(table, S.PAGES_BASE, S.vol_dir(v), S.http_get)
            cos = None
            if a.cos:
                ledger = pagemeta.load_cos_ledger(table, S.PAGES_BASE, S.vol_dir(v), S.http_get)
                cos = (ledger, a.book, S.vol_dir(v), pagemeta.cos_width(meta), S.public_url)
            new, st = attach(man, table, sidecar, attribution_of(man), cos)
            if cos:
                # 黑白整页图必须已在：抽首、中、尾三页取一下，缺就整册不改
                urls = [c['bim:cos']['url'] for c in new['items'] if 'bim:cos' in c]
                for u in {urls[0], urls[len(urls) // 2], urls[-1]} if urls else ():
                    try:
                        S.http_get(u, timeout=60, tries=2, headers={'Range': 'bytes=0-0'})
                    except Exception as e:  # noqa: BLE001
                        raise RuntimeError(f'黑白整页图还没传：{u}（{e}）') from None
        except Exception as e:  # noqa: BLE001
            failed.append((v, str(e)))
            print(f'  ✗ 第 {v} 册：{e}', flush=True)
            continue
        st['rev'] = table['rev']
        body = json.dumps(new, ensure_ascii=False, separators=(',', ':')).encode()
        same = new == man
        st['changed'] = not same
        report['volumes'][v] = st
        print(f'  {"·" if same else "✓"} 第 {v} 册 r{table["rev"]:03d}：{json.dumps(st, ensure_ascii=False)}', flush=True)
        if same:
            continue
        for sub, b in (('backup', raw), ('', body)):
            p = os.path.join(out, sub, S.manifest_key(v))
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'wb') as f:
                f.write(b)
        changed.append(v)
    print(f'改写 {len(changed)} 册，失败 {len(failed)} 册', flush=True)
    for v, why in failed:
        print(f'  ✗ {v}：{why}')
    if a.report:
        os.makedirs(os.path.dirname(os.path.abspath(a.report)), exist_ok=True)   # 一册都没改时输出目录还没建
        with open(a.report, 'w', encoding='utf-8') as f:
            json.dump(report, f, ensure_ascii=False, indent=1)
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf-8') as f:
            f.write(f'### {meta["title"]}：补 bim:commons\n\n| 册 | 页表 | canvas | 挂 Commons | 宽高不符 | 对不上页 | 非 Commons |\n|---|---|---|---|---|---|---|\n')
            for v, st in report['volumes'].items():
                if 'canvases' in st:
                    f.write(f'| {v} | r{st["rev"]:03d} | {st["canvases"]} | {st["commons"]} | {st["cos"]} | {st["size_mismatch"]} | {st["no_page"]} | {st["not_commons"]} |\n')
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
