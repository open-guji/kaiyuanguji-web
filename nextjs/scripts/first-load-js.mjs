#!/usr/bin/env node
// 各页首屏 JS 体积（gzip）：抓页面 HTML 里引用的全部 <script src>，逐个下载、gzip、求和。
// 用途：拆包／升级依赖前后对比；超预算（first-load-budget.json）退出码 1。
//
//   node scripts/first-load-js.mjs [基址，默认 http://localhost:3000]
//   TARGET=https://staging.openguji.com node scripts/first-load-js.mjs
//   本地：KYG_RENDER_MODE=fullstack next build && KYG_RENDER_MODE=fullstack next start -p 3000
//
// 度量的是 HTML 直接引用的脚本，不含按需加载的 chunk（版本源流图、繁简大表等）。
// 预算值＝当前实测上浮约 10%；有意变大（新功能）时改预算并在 PR 里说明，别悄悄调。
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = (process.argv[2] || process.env.TARGET || 'http://localhost:3000').replace(/\/$/, '');
const budgets = JSON.parse(readFileSync(fileURLToPath(new URL('./first-load-budget.json', import.meta.url)), 'utf8'));

const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};

let over = 0;
for (const [path, budgetKb] of Object.entries(budgets.pages)) {
  const html = (await get(base + path)).toString('utf8');
  const srcs = [...new Set([...html.matchAll(/(?:src|href)="([^"]*\/_next\/static\/[^"]+?\.js)"/g)].map((m) => m[1]))];
  let gz = 0;
  for (const s of srcs) gz += gzipSync(await get(new URL(s, base + '/').href)).length;
  const kb = Math.round(gz / 1024);
  const bad = kb > budgetKb;
  if (bad) over++;
  console.log(`${bad ? '✗' : '✓'} ${path.padEnd(26)} ${String(kb).padStart(4)}K gz / 预算 ${budgetKb}K  (${srcs.length} 个脚本)`);
}
if (over) {
  console.error(`\n${over} 个页面超预算。先确认是不是误把大模块拉进了首屏（用 book-index-ui 子入口、动态 import 按需模块）；确属有意再改 first-load-budget.json。`);
  process.exit(1);
}
