#!/usr/bin/env python3
"""首页「文本化」进度数字：只数 is_original 的书（本项目从书影自做的文本），default 版本的字格数。
用法：python3 ops/home_text_stats.py <book-text 根，要有 Book/*/*/*/*/manifest.json 与 default/*.char.json> > nextjs/src/data/home-text-stats.json
输出 {"text_book": 自做书数, "text_char": 字数}；只数有字的格（char.json 的 cells[].c）。自做书很少、变得慢，手动重跑即可。
"""
import glob
import json
import os
import sys

root = sys.argv[1]
books = chars = 0
for mp in sorted(glob.glob(os.path.join(root, 'Book', '*', '*', '*', '*', 'manifest.json'))):
    with open(mp, encoding='utf-8') as f:
        man = json.load(f)
    if not any(v.get('is_original') and v.get('key') == 'default' for v in man.get('versions', [])):
        continue
    books += 1
    for cp in glob.glob(os.path.join(os.path.dirname(mp), 'default', '*.char.json')):
        with open(cp, encoding='utf-8') as f:
            for page in json.load(f).get('pages', []):
                for col in page.get('columns', []):
                    chars += sum(1 for c in col.get('cells', []) if c.get('c'))
print(json.dumps({'text_book': books, 'text_char': chars}, ensure_ascii=False))
