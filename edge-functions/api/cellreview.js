// 精校页意见端点（GUJI-551，设计 team/整理/设计/文本整理三阶段流程.md §6.2）
//
//   POST  公开 —— 读者对「某册某格」提交一条意见（choice 八档之一）。同格同来源重复提交覆盖旧票。
//   GET   **只开管理读**（管理 token 或成员 cookie）——按 rev 前缀导出全部票，供每日导入脚本用。
//         公开读一律 401，不返回任何内容。
//
// 沿用 feedback.js：CORS、管理员 token／成员 cookie、按 IP 限速（sha256，不存明文 IP）。
// 不新建 KV：key 前缀 `cr:`（feedback.js 只扫 `fb_`，互不干扰）。
//
// key：`cr:i:<book>:<item>:<voter>`（2026-11-27 起只有这一种，没有批号）
//   - 每格一个待审条目，票按条目记；提交只带 item（必填）、ver、u，格号 a 可带可不带，rev 一律忽略；
//   - 老的 `cr:<rev>:<book>:<a>:<voter>` 票只留着读（GET ?rev=），等一次性迁成按条目记后连读接口一起删；
//   - voter＝sha256(aid + ip) 取前 16 位十六进制：aid 是客户端 localStorage 随机 id，ip 是 EdgeOne 给的客户端 IP。
// 值只存 voter，不存 aid、不存 IP。
//
// 按条目记票（待审条目化，guji-manager doc/00-总览/设计-待审条目化.md，sheldon 11-10；11-27 起不再有 rev）：每格带条目 id（`pi_` + 12 位十六进制）
// 与 ver。管理读 `?items=1&book=<书>` 按条目列。
//
// choice 八档：char（选字／其他字，char 必填且恰好一个字）｜none｜unsure｜cut｜jiazhu｜main｜figure｜damaged，后七档 char 可选（figure 例外，见下）。
// 页面上是一组单选（用户 2026-10-25）：正常字符＝char；非字＝none；字框切分错误＝cut；小注或其他格式＝jiazhu；符号、篆字等＝figure；破损、阙字＝damaged；其他＝unsure。
// damaged（破损、阙字）：下游录成阙字方框 □；带的字当「最像的字」（guess），不进字形库。
// figure（char v0.3，GUJI-742）：「是图形，不是字」——这一格是个没有 Unicode 字的图形（如册 5 第 148 叶「圖作▢形」），导出时记成图片格。
//   不带字（带了也丢掉：图形没有字）；可带 alt（图形说明，≤ ALT_MAX 字，可空，空时导出写「图形符号」）。只用于不是字的图形，认不出的字选 unsure。
// unrec（char v0.5 unk，2026-11-13）：「认不出的字」——图上是个字，但认不出、Unicode 也没有（如全唐文 007:77:9:15 左王右旦），导出记成无法识别字，阅读页暂显示「？」。
//   同 figure 不带字；可带 unk（部件描述，≤ ALT_MAX 字，可空，空时导出写「无法识别」）。
// u（可选，guji-char v0.6）：这格的字格永久编号，单上有就带；键不变，u 只进值（见 optU）。
// 后几档也能带一个字（用户 2026-10-21）：切分错了／小注切错了也先把字给上，格子先过、切分另修；
// 无字、看不清带字下游挂起交人看。只有 char 与 none 会被下游自动落裁决，其余进异常清单。damaged 2026-10-25 起随单选组开放给公众。

import {
  getCorsHeaders, ALLOWED_ORIGINS, checkAdminAuth, checkMemberCookie, bearerToken, getClientIp, sha256Hex, submitterVoter, writeInboxStrict, readInboxPage,
  optU, optUPair, U_MAX, getLastWriteDiag,
} from './feedback.js';

export { optU, optUPair, U_MAX };

export const CHOICES = ['char', 'none', 'unsure', 'cut', 'jiazhu', 'main', 'figure', 'unrec', 'damaged', 'ai_confirm_none', 'released_unsure'];
// ai_confirm_none（AI 判无字、人点确认；collect 落 v=nochar_ack）与 released_unsure（放行错判给不出字；落 v=release_withdraw）：GM2 12-04，定稿前不上线写库
// unk_desc（补描述，GM4 PUA 流程 12-05）：book-text 里已落成 □＋unk 的格（没有待审条目）补部件描述或改判；不带 item，要 a＋u；只收 unrec／figure／damaged（阙文）
const UNK_DESC_CHOICES = ['unrec', 'figure', 'damaged'];
const RELEASED_CHOICES = ['char', 'ai_confirm_none', 'released_unsure'];
// 参校本二遍复核（kind=ref_review，GM2 12-04）：book＝照书文、ref＝照参校字、char＝另写一字、unclear＝看不清（放回待审）；不收 none
const REF_CHOICES = ['book', 'ref', 'char', 'unclear'];
// 选的字从哪儿点来（只用来量相似字有没有用，下游不据此落裁决）：候选、相似字、机器读字、自己写、确认预勾、特殊符号
export const PICK_SRCS = ['cand', 'alt', 'machine', 'custom', 'preselect', 'symbol'];
const PICK_RANK_MAX = 99;
const CANDS_BY_MAX = 120;
const NOTE_MAX = 500;
const ALT_MAX = 60;
const SHOWN_MAX = 8;
const LIST_MAX = 256; // 与 feedback.js 的 kv.list 同一页大小

const RE_BOOK = /^[0-9a-z]{4,24}$/;
const RE_VOL = /^[A-Za-z0-9._-]{1,16}$/;
// 章号一律存三位（`001`）：`vol01`、`1` 同一章，下游（cv `opinions.ingest.vol3`、人裁事件规范 §9 O-4）按三位认
const RE_VOL_NUM = /^(?:vol)?0*(\d{1,3})$/i;

/** `vol01`／`1`／`001` → `001`；不是纯章号的（别的书的章名）原样 */
export function normalizeVol(vol) {
  const m = RE_VOL_NUM.exec(vol);
  return m ? m[1].padStart(3, '0') : vol;
}
const RE_REV = /^[A-Za-z0-9._-]{1,64}$/;
const RE_CELL = /^\d{1,6}:\d{1,4}:-?\d{1,4}[ab]?$/; // 与 lib/proof.ts 的 CELL_KEY 同一坐标
const RE_AID = /^[A-Za-z0-9_-]{8,64}$/;
const RE_ITEM = /^pi_[0-9a-f]{12}$/;
const VER_MAX = 1_000_000;

// 字格永久编号 u 的校验（optU／optUPair）放在 feedback.js，见那边说明。

// 一个人校一页要点几十格，比反馈的 10 条／10 分钟宽得多；仍是按 IP 的固定窗口
const RATE_LIMIT_MAX = 120;
const RATE_LIMIT_WINDOW_SECONDS = 10 * 60;
const RATE_LIMIT_PREFIX = 'ratelimit:cr:';

const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers });

/** 恰好一个字（按码点；Ext B 等 BMP 外的字算一个）。组合序列不放行 */
export function isSingleChar(v) {
  // 排除控制符（Cc）、格式符（Cf，含零宽）、各类空白分隔符（Z）；不限定汉字——古籍里有私用区造字
  return typeof v === 'string' && [...v].length === 1 && !/[\p{Cc}\p{Cf}\p{Z}]/u.test(v);
}

/** 校验并规整一条意见；失败返回 { error } */
export function validateReview(body) {
  if (!body || typeof body !== 'object') return { error: '请求体须为 JSON 对象' };
  const { book, vol, a, choice } = body;
  if (typeof book !== 'string' || !RE_BOOK.test(book)) return { error: 'book 无效' };
  if (typeof vol !== 'string' || !RE_VOL.test(vol)) return { error: 'vol 无效' };
  // 格号 a 只是当前位置，可选；身份是条目（item）。旧页面带的 rev 一律忽略
  if (a !== undefined && a !== null && a !== '' && (typeof a !== 'string' || !RE_CELL.test(a))) return { error: 'a（格位坐标）无效' };
  const uv = optU(body.u);
  if (uv.error) return { error: uv.error };
  // u_box：页面显示的框所在切分里这一格的 u。与 u 不等＝u 与框不同源（换过切分的页、alt 列），不落库，免得按 u 绑错框
  if (body.u_box !== undefined && body.u_box !== null) {
    const ub = optU(body.u_box);
    if (ub.error) return { error: 'u_box 无效' };
    if (uv.value && ub.value && ub.value !== uv.value) return { error: 'u 与框不一致（冲突），未记录这张票', conflict: true };
  }
  const refReview = body.kind === 'ref_review';
  if (typeof choice !== 'string' || !(refReview ? REF_CHOICES : CHOICES).includes(choice)) return { error: 'choice 无效' };
  if (refReview) {
    if (!uv.value) return { error: '参校复核须带 u' };
    if (typeof a !== 'string' || !RE_CELL.test(a)) return { error: '参校复核须带 a（格位坐标）' };
    if (choice !== 'char' && body.char) return { error: '只有 choice=char 才带字' };
  }
  // 放行错判登记（人审终局④，GM2/GM4 12-04）：已放行格没有待审条目，不带 item，改要 a＋u；只收 char／none／unsure
  const releasedWrong = body.kind === 'released_wrong';
  if (releasedWrong) {
    if (!RELEASED_CHOICES.includes(choice)) return { error: '放行错判只收 char／ai_confirm_none／released_unsure' };
    if (!uv.value) return { error: '放行错判须带 u' };
    if (typeof a !== 'string' || !RE_CELL.test(a)) return { error: '放行错判须带 a（格位坐标）' };
    if (choice !== 'char' && body.char) return { error: 'unsure 不带字' };
  }
  const unkDesc = body.kind === 'unk_desc';
  if (unkDesc) {
    if (releasedWrong) return { error: 'kind 冲突' };
    if (!UNK_DESC_CHOICES.includes(choice)) return { error: '补描述只收 unrec／figure／damaged' };
    if (!uv.value) return { error: '补描述须带 u' };
    if (typeof a !== 'string' || !RE_CELL.test(a)) return { error: '补描述须带 a（格位坐标）' };
  }
  if (body.kind !== undefined && body.kind !== null && body.kind !== '' && !releasedWrong && !refReview && !unkDesc) return { error: 'kind 无效' };
  if (typeof body.aid !== 'string' || !RE_AID.test(body.aid)) return { error: 'aid 无效' };
  // 条目 id（必填）与版本：每格独立，票按条目记，没有批号
  const itemF = {};
  const noItem = releasedWrong || refReview || unkDesc;
  if (!releasedWrong && choice === 'released_unsure') return { error: 'released_unsure 只用于放行错判' };
  if (noItem) {
    if (body.item !== undefined && body.item !== null && body.item !== '') return { error: '放行错判、参校复核、补描述不带 item' };
  } else if (typeof body.item !== 'string' || !RE_ITEM.test(body.item)) return { error: 'item（待审条目 id）必填，请刷新页面后再提交' };
  else itemF.item = body.item;
  // page_sha：条目出卡时的页状态戳（cv page_cells_sha，12-22 CV4），可选、只作记录原样转存；形状不对就当没带（宁缺勿错，不为它拒票）
  if (!noItem && typeof body.page_sha === 'string' && /^[\x21-\x7e]{1,200}$/.test(body.page_sha)) itemF.page_sha = body.page_sha;
  if (body.ver !== undefined && body.ver !== null) {
    if (!Number.isInteger(body.ver) || body.ver < 1 || body.ver > VER_MAX) return { error: 'ver 无效' };
    itemF.ver = body.ver;
  }

  let char;
  if (choice === 'char') {
    if (!isSingleChar(body.char)) return { error: 'choice=char 时 char 必填且恰好一个字' };
    char = body.char;
  } else if (choice === 'figure' || choice === 'unrec') {
    // 图形没有字：带了 char 也不收（不校验、不存），免得下游把图当字落裁决
  } else if (body.char !== undefined && body.char !== null && body.char !== '') {
    if (!isSingleChar(body.char)) return { error: 'char 须恰好一个字' };
    char = body.char;
  }
  let alt = '';
  if (choice === 'figure' && body.alt !== undefined && body.alt !== null) {
    if (typeof body.alt !== 'string') return { error: 'alt 须为字符串' };
    if ([...body.alt].length > ALT_MAX) return { error: `alt 不能超过 ${ALT_MAX} 字` };
    alt = body.alt.trim();
  }

  let unk = '';
  if (choice === 'unrec' && body.unk !== undefined && body.unk !== null) {
    if (typeof body.unk !== 'string') return { error: 'unk 须为字符串' };
    if ([...body.unk].length > ALT_MAX) return { error: `unk 不能超过 ${ALT_MAX} 字` };
    unk = body.unk.trim();
  }

  let note = releasedWrong ? 'released_wrong' : '';
  if (!releasedWrong && body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') return { error: 'note 须为字符串' };
    if ([...body.note].length > NOTE_MAX) return { error: `note 不能超过 ${NOTE_MAX} 字` };
    note = body.note.trim();
  }
  let shown = '';
  if (body.shown !== undefined && body.shown !== null) {
    if (typeof body.shown !== 'string' || [...body.shown].length > SHOWN_MAX) return { error: 'shown 无效' };
    shown = body.shown;
  }
  // pick_src／pick_rank／pivot／cands_by 都可选；只跟着字（char）走，没带字的档带了就忽略（旧页面不带，照常收）
  const pick = {};
  if (char && body.pick_src !== undefined && body.pick_src !== null) {
    if (!PICK_SRCS.includes(body.pick_src)) return { error: 'pick_src 无效' };
    pick.pick_src = body.pick_src;
    if (body.pick_rank !== undefined && body.pick_rank !== null) {
      if (!Number.isInteger(body.pick_rank) || body.pick_rank < 1 || body.pick_rank > PICK_RANK_MAX) return { error: 'pick_rank 无效' };
      pick.pick_rank = body.pick_rank;
    }
    if (body.pivot !== undefined && body.pivot !== null && body.pivot !== '') {
      if (!isSingleChar(body.pivot)) return { error: 'pivot 须恰好一个字' };
      pick.pivot = body.pivot;
    }
    // cands_by：点 cands 候选时该卡候选表由谁出（cands.by，如 "cv0.9.12 a=… c=r5@… ctx=siku@bb25260d/w0.005 fuse=f1"），只作记录
    if (body.cands_by !== undefined && body.cands_by !== null && body.cands_by !== '') {
      if (typeof body.cands_by !== 'string' || [...body.cands_by].length > CANDS_BY_MAX || /[\u0000-\u001f\u007f]/.test(body.cands_by)) return { error: 'cands_by 无效' };
      pick.cands_by = body.cands_by;
    }
  }
  // 参校复核的出卡信息：复核集 set、参校本名 ref、书文现字 book_c、参校字 ref_c（只作记录，原码位，不做异体／简繁折叠）
  const refF = {};
  if (refReview) {
    for (const k of ['set', 'ref']) {
      const v = body[k];
      if (v === undefined || v === null || v === '') continue;
      if (typeof v !== 'string' || [...v].length > 40 || /[\u0000-\u001f\u007f]/.test(v)) return { error: `${k} 无效` };
      refF[k] = v;
    }
    for (const k of ['book_c', 'ref_c']) {
      const v = body[k];
      if (v === undefined || v === null || v === '') continue;
      if (!isSingleChar(v)) return { error: `${k} 须恰好一个字` };
      refF[k] = v;
    }
  }
  return { value: { book, vol: normalizeVol(vol), ...(a ? { a } : {}), ...(uv.value ? { u: uv.value } : {}), ...(unkDesc ? { kind: 'unk_desc' } : {}), ...(releasedWrong ? { kind: 'released_wrong', ...(char ? { chosen_char: char } : {}) } : {}), ...(refReview ? { kind: 'ref_review', ...refF, ...(char ? { chosen_char: char } : {}) } : {}), ...itemF, choice, ...(char ? { char } : {}), ...(alt ? { alt } : {}), ...(unk ? { unk } : {}), note, shown, ...pick, aid: body.aid } };
}

// 形近字簇批量判（kind=cluster_vote，GM2/GM4 12-06 定稿 family-votes）：一票定一簇（≤48 展示格），choice 必须是该簇 options 之一（由页面带来，manager 落事件时再核）
const CLUSTER_MAX_CELLS = 48;
const RE_FAMILY = /^[A-Za-z0-9_.-]{1,40}$/;
const RE_CLUSTER_ID = /^[0-9a-f]{12}$/;
const RE_CLUSTER_KEY = /^[A-Za-z0-9_.\u4e00-\u9fff-]{1,24}$/;
const RE_CELLREF = /^[A-Za-z0-9_.-]{1,16}#\d{1,9}$/; // 册#u
export function validateClusterVote(body) {
  if (!body || typeof body !== 'object') return { error: '请求体须为 JSON 对象' };
  const { book, family, cluster_id: clusterId, cluster, choice } = body;
  if (typeof book !== 'string' || !RE_BOOK.test(book)) return { error: 'book 无效' };
  if (typeof family !== 'string' || !RE_FAMILY.test(family)) return { error: 'family 无效' };
  if (typeof clusterId !== 'string' || !RE_CLUSTER_ID.test(clusterId)) return { error: 'cluster_id 无效' };
  if (typeof cluster !== 'string' || !RE_CLUSTER_KEY.test(cluster)) return { error: 'cluster（簇名）无效' };
  if (typeof choice !== 'string' || !choice || [...choice].length > 20 || /[\u0000-\u001f\u007f]/.test(choice)) return { error: 'choice 无效' };
  if (typeof body.aid !== 'string' || !RE_AID.test(body.aid)) return { error: 'aid 无效' };
  const excluded = body.excluded === undefined || body.excluded === null ? [] : body.excluded;
  if (!Array.isArray(excluded) || excluded.length > CLUSTER_MAX_CELLS) return { error: `excluded 最多 ${CLUSTER_MAX_CELLS} 格` };
  for (const x of excluded) if (typeof x !== 'string' || !RE_CELLREF.test(x)) return { error: 'excluded 每项须是「册#u」' };
  return { value: { kind: 'cluster_vote', book, family, cluster_id: clusterId, cluster, choice, excluded: [...new Set(excluded)], aid: body.aid } };
}

/** 按 IP 的固定窗口限速；max／prefix 缺省是精校的口径，charfix 传自己的（互不占名额） */
export async function checkRateLimit(kv, request, { max = RATE_LIMIT_MAX, prefix = RATE_LIMIT_PREFIX } = {}) {
  if (!kv) return { ok: true };
  const ip = getClientIp(request);
  if (!ip) return { ok: true }; // 取不到 IP 不限速（同 feedback.js：不把取不到 IP 的人挤进同一个名额）
  const nowS = Math.floor(Date.now() / 1000);
  try {
    const key = prefix + (await sha256Hex(ip));
    const cur = (await kv.get(key, 'json')) || {};
    let start = Number(cur.start) || 0;
    let count = Number(cur.count) || 0;
    if (!start || nowS - start >= RATE_LIMIT_WINDOW_SECONDS) { start = nowS; count = 0; }
    if (count >= max) {
      return { ok: false, retryAfter: Math.max(1, start + RATE_LIMIT_WINDOW_SECONDS - nowS) };
    }
    await kv.put(key, JSON.stringify({ start, count: count + 1 }), { expirationTtl: RATE_LIMIT_WINDOW_SECONDS * 2 });
    return { ok: true };
  } catch (e) {
    console.error('精校限速计数失败（放行）:', e);
    return { ok: true };
  }
}

// 精校提交的限速改放函数内存（每个实例各数各的，尽力而为）：提交只剩存票一次 KV 写。
// 原先每票先读再写一个按 IP 的计数键，KV 写慢时（线上 10-23 实测每票多 1–3 秒）同一人连点反复写同一键。
// charfix／thread 仍用上面 KV 版的 checkRateLimit，不动。
const memHits = new Map(); // ipHash → { start, count }
const MEM_HITS_MAX = 5000;
export function memRateLimit(request, { max = RATE_LIMIT_MAX, nowS = Math.floor(Date.now() / 1000) } = {}) {
  const ip = getClientIp(request);
  if (!ip) return { ok: true }; // 同上：取不到 IP 不限速
  let cur = memHits.get(ip);
  if (!cur || nowS - cur.start >= RATE_LIMIT_WINDOW_SECONDS) {
    if (memHits.size >= MEM_HITS_MAX) {
      for (const [k, v] of memHits) if (nowS - v.start >= RATE_LIMIT_WINDOW_SECONDS) memHits.delete(k);
      if (memHits.size >= MEM_HITS_MAX) memHits.clear();
    }
    cur = { start: nowS, count: 0 };
    memHits.set(ip, cur);
  }
  if (cur.count >= max) return { ok: false, retryAfter: Math.max(1, cur.start + RATE_LIMIT_WINDOW_SECONDS - nowS) };
  cur.count += 1;
  return { ok: true };
}
export function resetMemRateLimit() { memHits.clear(); }

function ipKey(context) {
  if (context && context.env && context.env.CELLREVIEW_IP_KEY) return String(context.env.CELLREVIEW_IP_KEY);
  return (typeof CELLREVIEW_IP_KEY !== 'undefined' && CELLREVIEW_IP_KEY) ? String(CELLREVIEW_IP_KEY) : '';
}

async function ipHash(context, ip) {
  const key = ipKey(context);
  if (!key) return '';
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(ip)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

/** 票的 KV 键：按条目 `cr:i:<书>:<条目>:<投票人>`。没有批号 */
export function voteKey(v, voter) {
  if (v.kind === 'cluster_vote') return `cl:${v.book}:${v.family}:${v.cluster_id}:${encodeURIComponent(v.cluster).replace(/%/g, '~')}:${voter}`; // 收件箱键只许 ASCII：簇名（类01）按 UTF-8 百分号编码、% 换成 ~；真值读 value.cluster
  if (v.kind === 'ref_review') return `rf:${v.book}:${normalizeVol(v.vol)}:${v.u}:${voter}`;
  if (v.kind === 'unk_desc') return `ud:${v.book}:${normalizeVol(v.vol)}:${v.u}:${voter}`;
  if (v.kind === 'released_wrong') return `rw:${v.book}:${normalizeVol(v.vol)}:${v.u}:${voter}`;
  return `cr:i:${v.book}:${v.item}:${voter}`;
}

// 结构化日志（EdgeOne 函数日志里按 `cellreview-log` 搜）：一行 JSON，不含 IP、aid、note 原文
const SLOW_MS = 2000;
function logLine(level, o) {
  try { (level === 'error' ? console.error : console.log)('cellreview-log ' + JSON.stringify(o)); } catch { /* 日志不能影响提交 */ }
}
function cellInfo(v) {
  return v ? { kind: v.kind || 'cellreview', book: v.book, vol: v.vol, a: v.a, u: v.u, item: v.item, ver: v.ver, choice: v.choice } : {};
}

export async function onRequestPost(context) {
  const headers = getCorsHeaders(context.request);
  // 前端提交带 X-Req-Id（8 位小写十六进制）就沿用，前端失败日志（kind=submit 的 req）才能和这里的 rid 对上
  const reqHdr = context.request.headers.get('x-req-id') || '';
  const rid = /^[0-9a-f]{8}$/.test(reqHdr) ? reqHdr : Math.random().toString(36).slice(2, 10);
  const t0 = Date.now();
  let stage = 'parse';
  let info = {};
  try {
    let body;
    try { body = await context.request.json(); } catch { return json(headers, 400, { success: false, error: '请求体不是合法 JSON' }); }
    const v = body && body.kind === 'cluster_vote' ? validateClusterVote(body) : validateReview(body);
    if (v.error) {
      logLine('log', { rid, res: v.conflict ? 409 : 400, err: v.error, book: body && body.book, vol: body && body.vol, item: body && body.item, ms: Date.now() - t0 });
      return json(headers, v.conflict ? 409 : 400, { success: false, error: v.error, ...(v.conflict ? { conflict: true } : {}) });
    }
    info = cellInfo(v.value);
    stage = 'ratelimit';
    const limited = memRateLimit(context.request);
    if (!limited.ok) {
      logLine('log', { rid, res: 429, ...info, ms: Date.now() - t0 });
      return new Response(JSON.stringify({ success: false, error: '提交太频繁，请稍后再试' }), {
        status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) },
      });
    }

    stage = 'voter';
    const { aid, ...rest } = v.value;
    const ip = getClientIp(context.request) || '';
    const { voter } = await submitterVoter(context.request, context, aid, ip);
    const key = voteKey(rest, voter);
    // iph＝HMAC-SHA256(CELLREVIEW_IP_KEY, ip) 截断：同一 IP 换 aid 也能在统计时识别出来再去重，防刷票；
    // 不存 IP 明文。未加盐的哈希可被穷举还原 IPv4，所以没配密钥就不存 iph。
    const iph = ip ? await ipHash(context, ip) : '';
    const record = { v: 1, ...rest, voter, ...(iph ? { iph } : {}), ts: Date.now() };
    // D1 是真源：写不成回 500，读者端会排队重试（同键同值幂等）
    stage = 'write';
    const tw = Date.now();
    await writeInboxStrict(context, rest.kind === 'released_wrong' || rest.kind === 'ref_review' || rest.kind === 'cluster_vote' ? rest.kind : 'cellreview', key, record, record.ts);
    const total = Date.now() - t0;
    // 成功只记慢的（>2s）或写第一次没成功的，免得刷日志
    const diag = getLastWriteDiag();
    if (total > SLOW_MS || diag.length > 1) logLine('log', { rid, res: 200, ...info, voter: String(voter).slice(0, 12), write_ms: Date.now() - tw, ms: total, attempts: diag });
    return json(headers, 200, { success: true });
  } catch (e) {
    const attempts = (e && e.attempts) || getLastWriteDiag();
    logLine('error', { rid, res: 500, stage, ...info, err: String((e && e.message) || e).slice(0, 200), attempts: stage === 'write' ? attempts : undefined, ms: Date.now() - t0 });
    console.error('Cellreview POST error:', e);
    // detail 带上原始报错与请求号 rid（日志里按 rid 查）；写库失败带各次尝试的耗时
    const at = stage === 'write' && attempts.length ? `；尝试 ${attempts.map((x) => `#${x.n} ${x.status || x.err} ${x.ms}ms`).join('，')}` : '';
    return json(headers, 500, { success: false, error: '服务器错误', rid, stage, detail: `${String((e && e.message) || e).slice(0, 180)}${at}` });
  }
}

/** 管理读：?rev=<rev>[&book=<book>][&limit=<=500>][&cursor=<上页返回的 cursor>]；按条目记的票：?items=1&book=<book>[&limit][&cursor] */
export async function onRequestGet(context) {
  const headers = { ...getCorsHeaders(context.request), 'Cache-Control': 'no-store' };
  try {
    let authed = checkAdminAuth(bearerToken(context.request), context);
    if (!authed.ok && authed.status === 401) {
      const member = await checkMemberCookie(context.request, context, ['reviewer', 'editor', 'admin']);
      if (member) authed = { ok: true };
    }
    if (!authed.ok) return json(headers, authed.status, { success: false, error: authed.error });

    const url = new URL(context.request.url);
    const byItem = url.searchParams.get('items') === '1';
    const rev = url.searchParams.get('rev') || '';
    if (!byItem && !RE_REV.test(rev)) return json(headers, 400, { success: false, error: 'rev 必填' });
    const book = url.searchParams.get('book') || '';
    if (book && !RE_BOOK.test(book)) return json(headers, 400, { success: false, error: 'book 无效' });
    if (byItem && !book) return json(headers, 400, { success: false, error: '按条目读要 book' });
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), LIST_MAX);
    const cursor = url.searchParams.get('cursor') || '';
    // 从 Worker 收件箱按键前缀读，cursor 就是 seq
    const p = byItem ? `cr:i:${book}:` : `cr:${rev}:${book ? `${book}:` : ''}`;
    const page = await readInboxPage(context, { kind: 'cellreview', prefix: p, after: cursor ? parseInt(cursor, 10) || 0 : 0, limit });
    const rows = (page.items || []).map((x) => x.value);
    return json(headers, 200, { success: true, ...(byItem ? { book } : { rev }), items: rows, cursor: page.hasMore ? String(page.next) : '', hasMore: !!page.hasMore });
  } catch (e) {
    console.error('Cellreview GET error:', e);
    return json(headers, 500, { success: false, error: '服务器错误' });
  }
}

export function onRequestOptions(context) {
  const origin = context.request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Req-Id',
      'Access-Control-Max-Age': '86400',
    },
  });
}
