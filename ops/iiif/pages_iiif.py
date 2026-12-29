#!/usr/bin/env python3
"""任一部书的书影：读 cv 页表与页图 → 切三档 WebP → IIIF Presentation 3 manifest → 上传 COS `iiif/` 前缀。

四庫總目（96mid1ogzk）有 IA／Commons 回退源，仍用 siku_zongmu_iiif.py；别的书（北行日錄、全唐文…）没有 IA 条目，
页图只在 cv 页表里（R2 `pack/source/pages/<书id>/<册>/r<NNN>.json`，设计见 open-guji-cv
`doc/design/古籍图片全流程-源件页图管线与IIIF.md`），用本脚本。切法、路径、上传、核对全部借 siku_zongmu_iiif.py，
只是 manifest 里只有本站一个图源。

书的名字、各册卷次、影像来源：book-text 里 is_original 的自做书自动推出（original_books.py，工作流设 BOOK_TEXT_DIR），
pages-books.json 只写自动推不出的（扫描册比文本册多的册目录、人工定的题名与影像来源、homepage、rights），手写优先。
新书在 cv 里 `guji source register／ia` 登记页表即可，不必先加条目。

用法：
  python3 ops/iiif/pages_iiif.py --book 988g7gsqhd --vols 01 --out /tmp/iiif
  python3 ops/iiif/pages_iiif.py --book 995ejelvk0 --vols all --out /tmp/iiif --upload --verify
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import siku_zongmu_iiif as S  # noqa: E402

PD_MARK = 'http://creativecommons.org/publicdomain/mark/1.0/'


def load_books(path=os.path.join(HERE, 'pages-books.json'), book_text=None):
    """书目：手写的 pages-books.json ＋ 从 book-text 自动推出的自做书（is_original，见 original_books.py）。
    book_text 缺省取环境变量 BOOK_TEXT_DIR（ops/fetch-book-text-manifests.sh 取下来的目录）；都没有就只用手写的。
    手写的优先：同一本书的题名、来源、homepage、各册的字段以手写为准；自动推出的只补手写里没有的书和册
    （扫描册比文本册多的书，册目录仍靠手写）。册号位数照手写（全唐文 3 位），新书 2 位。四庫總目不走这里。"""
    with open(path, encoding='utf-8') as f:
        books = json.load(f)
    root = book_text or os.environ.get('BOOK_TEXT_DIR')
    if not root:
        return books
    import original_books as OB
    width = {b: len(next(iter(m['vols']))) for b, m in books.items() if m.get('vols')}
    for bid, auto in OB.derive_pages_books(OB.scan(root), width).items():
        if bid == '96mid1ogzk':
            continue
        if bid not in books:
            books[bid] = auto
            continue
        vols = books[bid].setdefault('vols', {})
        for v, vm in auto['vols'].items():
            vols.setdefault(v, vm)
    return books


def vol_source(meta, v):
    return meta['vols'][v].get('source') or meta['source']


def vol_label(meta, v):
    juan = meta['vols'][v].get('juan', '')
    return f'{meta["title"]} 第 {int(v)} 冊' + (f' {juan}' if juan else '')


def seq_by_page(table):
    """canvas 页序按 page（cord 的 page，从 1 起连续）编，不按页表的扫描序号 seq：网站约定 cord page＝canvas seq，
    阅读页、精校页都按这个数到 manifest 里对位。去了封面或跳过空叶的页表（全唐文 seq 从 0002 起、中间有跳号）两者不同；
    北行日錄两者相同，换了也不变。有拆页后缀（a–d）的页表不动（只有四庫總目有，走 siku_zongmu_iiif.py）。"""
    pages = table['pages']
    if any(len(p['seq']) != 4 or not isinstance(p.get('page'), int) for p in pages):
        return table
    return {**table, 'pages': [{**p, 'seq': f'{p["page"]:04d}'} for p in pages]}


def build_canvas(vol, c):
    """只有本站一个图源（没有 IA／Commons 可回退）；结构与四庫總目的 canvas 相同，网站按同一套规则取页序。"""
    cid = S.canvas_id(vol, c['seq'])
    by = {n: (tw, th) for n, tw, th, _ in c['tiers']}
    rw, rh = by['read']
    tw, th = by['thumb']
    item = {
        'id': S.public_url(S.tier_key(vol, c['seq'], rw)), 'type': 'Image', 'format': 'image/webp',
        'width': rw, 'height': rh, 'label': {'zh': ['本站']},
        'service': [{'id': S.public_url(S.image_base_key(vol, c['seq'])), 'type': 'ImageService3', 'profile': 'level0'}],
    }
    label = f'第 {c["leaf"]} 頁' + (c['seq'][4:] if len(c['seq']) > 4 else '')
    canvas = {
        'id': cid, 'type': 'Canvas', 'label': {'zh': [label]}, 'width': c['width'], 'height': c['height'],
        'thumbnail': [{'id': S.public_url(S.tier_key(vol, c['seq'], tw)), 'type': 'Image',
                       'format': 'image/webp', 'width': tw, 'height': th}],
        'items': [{
            'id': f'{cid}/page', 'type': 'AnnotationPage',
            'items': [{
                'id': f'{cid}/page/image', 'type': 'Annotation', 'motivation': 'painting',
                'target': cid, 'body': {'type': 'Choice', 'items': [item]},
            }],
        }],
    }
    if c.get('bim_page'):
        canvas['bim:page'] = c['bim_page']    # 页面范围（书影页面范围统一规范）；字框坐标仍是页图
    if c.get('bim_cos'):
        canvas['bim:cos'] = c['bim_cos']      # 国内单版整页（1-bit 无损 WebP）与「整页图→页图」矩阵，见 pagemeta.bim_cos
    if c.get('bim_commons'):
        canvas['bim:commons'] = c['bim_commons']   # Commons 页缩略图与「缩略图→页图」矩阵（读者默认读它，连不上退 COS），见 commons_warp.canvas_commons_generic
    return canvas


def build_manifest(meta, vol, canvases, table):
    vm = meta['vols'][vol]
    md = [{'label': {'zh': ['冊']}, 'value': {'zh': [f'{int(vol)}']}}]
    if vm.get('juan'):
        md.insert(0, {'label': {'zh': ['卷次']}, 'value': {'zh': [vm['juan']]}})
    md.append({'label': {'zh': ['影像來源']}, 'value': {'zh': [vm.get('source') or meta['source']]}})
    md.append({'label': {'zh': ['頁表']}, 'value': {'zh': [f'r{table["rev"]:03d}']}})
    man = {
        '@context': 'http://iiif.io/api/presentation/3/context.json',
        'id': S.public_url(S.manifest_key(vol)), 'type': 'Manifest',
        'label': {'zh': [vol_label(meta, vol)]},
        'metadata': md,
        'rights': meta.get('rights', PD_MARK),
        'requiredStatement': {'label': {'zh': ['影像來源']}, 'value': {'zh': [meta['source'] + '；開源古籍切片']}},
        'viewingDirection': 'right-to-left',
        'partOf': [{'id': S.public_url(S.collection_key()), 'type': 'Collection'}],
        'items': [build_canvas(vol, c) for c in canvases],
    }
    home = vm.get('homepage') or meta.get('homepage')
    if home:
        man['homepage'] = [{'id': home, 'type': 'Text', 'label': {'zh': ['影像原條目']}, 'format': 'text/html'}]
    return man


def build_collection(meta, vols_present):
    return {
        '@context': 'http://iiif.io/api/presentation/3/context.json',
        'id': S.public_url(S.collection_key()), 'type': 'Collection',
        'label': {'zh': [meta['title']]},
        'rights': meta.get('rights', PD_MARK),
        'viewingDirection': 'right-to-left',
        'items': [{'id': S.public_url(S.manifest_key(v)), 'type': 'Manifest',
                   'label': {'zh': [vol_label(meta, v)]}} for v in sorted(vols_present)],
    }


def match_cord_revs(book, vol, base, S):
    """书文（线上 cord）每页的图 sha 对各版页表：与底版不同的页，取与书文同图的最高一版。
    返回 {'pick': {页: rev}, 'none': [页]}（none＝没有任何版与书文同图）。"""
    idx = json.loads(S.http_get(f'{S.PUBLIC_BASE}/current/items/{book}/default/index.json?t={os.getpid()}')[0])
    ch = next(c for c in idx['chapters'] if int(c['n']) == int(vol))
    cord = json.loads(S.http_get(f'{S.PUBLIC_BASE}/current/items/{book}/default/{ch["cord_file"]}?t={os.getpid()}')[0])
    want = {p['page']: p['image']['sha256'] for p in cord['pages']}
    tabs = {}
    n = 1
    while True:
        t = S.load_page_table(vol, rev=n)
        if t is None:
            break
        n += 1
        if t.get('status') == 'staged':
            continue   # 暂存版不算
        tabs[t['rev']] = {p['page']: p['sha256'] for p in t['pages'] if isinstance(p.get('page'), int)}
    base_sha = {p['page']: p['sha256'] for p in base['pages'] if isinstance(p.get('page'), int)}
    pick, none = {}, []
    for pg, sha in sorted(want.items()):
        if base_sha.get(pg) == sha:
            continue
        ok = [r for r, t in tabs.items() if t.get(pg) == sha]
        if ok:
            pick[pg] = max(ok)
        else:
            none.append(pg)
    return {'pick': pick, 'none': none}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--book', required=True, help='book-index 书 id（pages-books.json 里要有）')
    ap.add_argument('--vols', required=True, help='册号，逗号分隔；all＝pages-books.json 里列的全部')
    ap.add_argument('--out', required=True, help='输出目录（其下按 COS key 布局）')
    ap.add_argument('--cache', default=None, help='页图缓存目录（默认 <out>/../cache）')
    ap.add_argument('--jobs', type=int, default=None)
    ap.add_argument('--no-pagemeta', action='store_true', help='不在 canvas 里写页面范围（bim:page）；缺省有旁车就写')
    ap.add_argument('--cos-tier', action='store_true', help='canvas 写 bim:cos（国内单版整页图，需先传好）')
    ap.add_argument('--src-tier', action='store_true', help='bim:page 里写源图档地址（只在源图档已上传后加）')
    ap.add_argument('--no-commons', action='store_true', help='不在 canvas 里写 bim:commons（缺省：页表来源是 Commons 的页都写）')
    ap.add_argument('--upload', action='store_true')
    ap.add_argument('--verify', action='store_true')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--cos-width', type=int, help='bim:cos 整页图宽，须与 pages_bw_tier／src_bw_tier 上传时一致（缺省取书配置 src_w，再缺省 1600）')
    ap.add_argument('--report')
    ap.add_argument('--match-cord', action='store_true', help='按书文（线上 cord）每页的图 sha 选页表版：与底版不同的页换用与书文同图的最新一版（书文有的页换了图、有的没换的册）')
    ap.add_argument('--rev', type=int, default=None, help='钉页表版本（缺省＝最新已发布版）。线上书文还在旧页表（换图页未落书文）的册，用与 cord 同一版出 manifest，免得框与图错位')
    a = ap.parse_args(argv)

    books = load_books()
    if a.book == '96mid1ogzk':
        raise SystemExit('❌ 四庫總目用 siku_zongmu_iiif.py --source pages（有 IA／Commons 回退源）')
    if a.book not in books:
        raise SystemExit(f'❌ pages-books.json 里没有 {a.book}，book-text 里该书 manifest 没有 is_original 或还没有 default/index.json 的章时，才要先在这里加一条（书名、各册卷次、影像来源）')
    meta = books[a.book]
    S.BOOK_ID = a.book
    cos_w = S.pagemeta.cos_width(meta, a.cos_width)
    # 册号一律是 pages-books.json 里的写法（北行日錄 2 位 '01'，全唐文 3 位 '005'）：书影目录、canvas id 都用它，与 cord 的 canvas.id 一致
    all_vols = sorted(meta['vols'], key=int)
    by_num = {int(v): v for v in all_vols}
    vols = []
    for v in (all_vols if a.vols == 'all' else [x.strip() for x in a.vols.split(',') if x.strip()]):
        if not v.isdigit() or int(v) not in by_num:
            raise SystemExit(f'❌ pages-books.json 里 {a.book} 没有第 {v} 册')
        vols.append(by_num[int(v)])
    out = os.path.abspath(a.out)
    cache = os.path.abspath(a.cache or os.path.join(os.path.dirname(out), 'cache'))
    os.makedirs(out, exist_ok=True)
    os.makedirs(cache, exist_ok=True)

    report = {'book': a.book, 'volumes': {}}
    for v in vols:
        t0 = time.perf_counter()
        table = S.load_page_table(v, rev=a.rev)
        if table is None:
            raise SystemExit(f'❌ {a.book}/{v} 还没有 cv 页表（guji source register／ia 先登记）')
        if table.get('book_id') != a.book:
            raise SystemExit(f'❌ 页表的书 id {table.get("book_id")} ≠ {a.book}')
        print(f'{a.book}/{v} 页表 r{table["rev"]:03d}：{len(table["pages"])} 页', flush=True)
        if any(len(p['seq']) != 4 for p in table['pages']):
            print(f'  ⚠ {a.book}/{v} 页表带半叶后缀，本脚本出的 manifest 会是半叶编号，与 cord 页序对不上；'
                  '上传后请用「renumber」开关（ops/iiif/renumber_manifest.py）改成页序编号，见 docs/iiif-canvas-seq-unify.md', file=sys.stderr)
        def build(table):
            r = S.slice_volume(v, {'ia': None}, {}, out, cache, None, a.jobs, table=seq_by_page(table))
            if not a.no_pagemeta:
                # canvas 的 seq 是页号（seq_by_page），旁车按页表原 seq 存：先建对照
                orig = {f'{p["page"]:04d}': p['seq'] for p in table['pages'] if isinstance(p.get('page'), int)}
                r['stats']['pagemeta'] = S.attach_pagemeta(table, v, r['canvases'], by_seq=orig, with_src_tier=a.src_tier)
            if a.cos_tier:
                # 单页扫描书：源图＝页图，整页图路径段按页表 seq（pages_bw_tier.py 同一规矩）；不依赖旁车
                tp = {p['seq']: p for p in table['pages']}
                back = {f'{p["page"]:04d}': p['seq'] for p in table['pages'] if isinstance(p.get('page'), int)}
                sc = S.pagemeta.load_pagemeta(table, S.PAGES_BASE, v, S.http_get)   # 合扫页的书（史記、脉经）按旁车的源图出；单位阵页按页图
                ledger = S.pagemeta.load_cos_ledger(table, S.PAGES_BASE, v, S.http_get)   # manager 的账优先；没账（或没这页）照旧按旁车算
                if sc is None and ledger is None and any(len(p['seq']) != 4 for p in table['pages']):
                    # 拆页（半叶后缀）的页表没有旁车也没有 COS 账：整页图的键只能猜成逐页 p<seq>，桶里没有，读者会全 404
                    raise SystemExit(f'❌ {a.book}/{v} 页表 r{table["rev"]:03d} 没有页面范围旁车和 COS 账（guji source cos-tier 还没给这一版出），cos_tier 会写出 404 的图地址，不发')
                for c in r['canvases']:
                    tseq = back.get(c['seq'], c['seq'])
                    led = S.pagemeta.bim_cos_from_ledger(ledger, tseq, S.public_url)
                    if led:
                        c['bim_cos'] = led
                        continue
                    e = (sc or {}).get('pages', {}).get(tseq)
                    if e is not None and not S.pagemeta._identity(e['H']):
                        c['bim_cos'] = S.pagemeta.bim_cos(e, S.public_url, a.book, v, cos_w)
                    else:
                        c['bim_cos'] = S.pagemeta.bim_cos_page(tseq, tp[tseq]['w'], tp[tseq]['h'], S.public_url, a.book, v, cos_w)
            n_commons = 0
            if not a.no_commons:
                import commons_warp as CW
                import commons_manifest as CM
                sc_all = S.pagemeta.load_pagemeta(table, S.PAGES_BASE, v, S.http_get)
                fake = [{'id': f'x/{c["seq"]}', 'width': c['width'], 'height': c['height']} for c in r['canvases']]
                attribution = vol_source(meta, v) + '，Wikimedia Commons' if 'Commons' not in vol_source(meta, v) else vol_source(meta, v)
                for c, (_, p) in zip(r['canvases'], CM.canvas_page_map(table, fake)):
                    if p is not None and (int(p['w']), int(p['h'])) == (int(c['width']), int(c['height'])):
                        cm = CW.canvas_commons_generic(table, p, ((sc_all or {}).get('pages') or {}).get(p['seq']), attribution)
                        if cm:
                            c['bim_commons'] = cm
                            n_commons += 1
            return r, n_commons

        r, n_commons = build(table)
        if a.match_cord:
            # 书文（cord）里有的页是换图后的新页表版、有的还是旧版：按每页图 sha 在各版页表里找与书文同图的最新一版，
            # 与底版不同的页用那一版的页表单独出 canvas（旁车、COS 账、Commons 都按那一版）换进去
            over = match_cord_revs(a.book, v, table, S)
            by_rev = {}
            for pg, rv in over['pick'].items():
                by_rev.setdefault(rv, []).append(pg)
            pos = {p['page']: i for i, p in enumerate(table['pages']) if isinstance(p.get('page'), int)}
            for rv, pgs in sorted(by_rev.items()):
                t2 = S.load_page_table(v, rev=rv)
                if [p['page'] for p in t2['pages']] != [p['page'] for p in table['pages']]:
                    raise SystemExit(f'❌ {a.book}/{v} 页表 r{rv:03d} 与 r{table["rev"]:03d} 的页序不同，不能按页换版')
                r2, _ = build(t2)
                for pg in pgs:
                    r['canvases'][pos[pg]] = r2['canvases'][pos[pg]]
                print(f'  ↪ 按书文换用页表 r{rv:03d} 的页：{sorted(pgs)}', flush=True)
            if over['none']:
                print(f'  ⚠ 这些页的书文图不在任何已发布页表里，保持底版 r{table["rev"]:03d}：{over["none"]}', file=sys.stderr)
            r['stats']['match_cord'] = {'换版页': {str(k): sorted(v_) for k, v_ in by_rev.items()}, '无匹配页': over['none']}
        r['stats'].update(page_table=f'r{table["rev"]:03d}', wall_s=round(time.perf_counter() - t0, 1), commons=n_commons)
        with open(os.path.join(out, S.manifest_key(v)), 'w', encoding='utf-8') as f:
            man = build_manifest(meta, v, r['canvases'], table)
            if a.cos_tier:
                man = S.cos_main_image(man)   # 主图缺省指 COS 1600 黑白整页（旧本站档 12-08 已删）
            json.dump(man, f, ensure_ascii=False, separators=(',', ':'))
        report['volumes'][v] = r
        print('  ' + json.dumps(r['stats'], ensure_ascii=False), flush=True)

    present = set(vols)
    try:
        present |= S.existing_volumes(all_vols)
    except RuntimeError as e:
        if a.upload:
            raise SystemExit(f'❌ {e}；不更新 Collection，免得漏掉已上线的册') from None
        print(f'  ⚠ {e}；本地 Collection 只列本次的册', file=sys.stderr)
    with open(os.path.join(out, S.collection_key()), 'w', encoding='utf-8') as f:
        json.dump(build_collection(meta, present), f, ensure_ascii=False, separators=(',', ':'))

    report['samples'] = S.sample_sheet(out, report)
    up_keys = None
    if a.upload:
        if a.cos_tier:
            report['dropped_old_tiers'] = S.drop_old_tiers(out)   # 主图已指黑白整页：旧 1200／300／原宽档不再上传
        report['upload'] = S.upload_tree(out, force=a.force)
        up_keys = report['upload'].pop('uploaded_keys')
        print('上传：' + json.dumps(report['upload'], ensure_ascii=False), flush=True)
    if a.verify:
        report['verify'] = S.verify_online(out, uploaded_keys=None if (a.force or not a.upload) else up_keys)
        vr = report['verify']
        print(f'核对：{vr["checked"]} 个文件，{len(vr["bad"])} 个不对', flush=True)
        for key, why in vr['bad'][:50]:
            print(f'  ✗ {key}：{why}')
    if a.report:
        slim = {**report, 'volumes': {k: {'stats': r['stats'], 'canvases': [c['seq'] for c in r['canvases']]}
                                      for k, r in report['volumes'].items()}}
        with open(a.report, 'w', encoding='utf-8') as f:
            json.dump(slim, f, ensure_ascii=False, indent=1)
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf-8') as f:
            f.write(S.markdown_summary(report).replace('四庫總目 IIIF 切片', f'{meta["title"]} IIIF 切片'))
    if a.verify and report['verify']['bad']:
        sys.exit(1)


if __name__ == '__main__':
    main()
