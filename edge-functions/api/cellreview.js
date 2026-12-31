// 精校页意见端点（GUJI-551，设计 team/整理/设计/文本整理三阶段流程.md §6.2）
//
//   POST  公开 —— 读者对「某册某格」提交一条意见（choice 八档之一）。同格同来源重复提交覆盖旧票。
//   GET   **只开管理读**（管理 token 或成员 cookie）——按 rev 前缀导出全部票，供每日导入脚本用。12-13 起普通精校票存在 text_decision（Worker），
//         这里只读得到 web_inbox 里没迁的旧票；要读新票走 Worker /v1/decision/list（manager `web_inbox.fetch` 已接）。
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
// choice 八档：char（选字／其他字，char 必填且恰好一个字）｜ai_confirm_none｜unsure｜cut｜jiazhu｜main｜figure｜damaged，后几档 char 可选（figure 例外，见下）。
// 页面上是一组单选（用户 2026-10-25）：正常字符＝char；非字＝ai_confirm_none（旧的 none 已停用，服务端拒收）；字框切分错误＝cut；小注或其他格式＝jiazhu；符号、篆字等＝figure；破损、阙字＝damaged；其他＝unsure。
// damaged（破损、阙字）：下游录成阙字方框 □；带的字当「最像的字」（guess），不进字形库。
// figure（char v0.3，GUJI-742）：「是图形，不是字」——这一格是个没有 Unicode 字的图形（如册 5 第 148 叶「圖作▢形」），导出时记成图片格。
//   不带字（带了也丢掉：图形没有字）；可带 alt（图形说明，≤ ALT_MAX 字，可空，空时导出写「图形符号」）。只用于不是字的图形，认不出的字选 unsure。
// unrec（char v0.5 unk，2026-11-13）：「认不出的字」——图上是个字，但认不出、Unicode 也没有（如全唐文 007:77:9:15 左王右旦），导出记成无法识别字，阅读页暂显示「？」。
//   同 figure 不带字；可带 unk（部件描述，≤ ALT_MAX 字，可空，空时导出写「无法识别」）。
// u（可选，guji-char v0.6）：这格的字格永久编号，单上有就带；键不变，u 只进值（见 optU）。
// 后几档也能带一个字（用户 2026-10-21）：切分错了／小注切错了也先把字给上，格子先过、切分另修；
// 看不清带字下游挂起交人看。只有 char 会被下游自动落裁决，其余进异常清单。damaged 2026-10-25 起随单选组开放给公众。

import { bindShieldEnv } from './shield.js';
import {
  getCorsHeaders, ALLOWED_ORIGINS, checkAdminAuth, checkMemberCookie, bearerToken, getClientIp, sha256Hex, submitterVoter, writeInboxStrict, readInboxPage,
  optU, optUPair, U_MAX, getLastWriteDiag, writeBallotStrict,
} from './feedback.js';
import { ratePass } from './ops-store.js';
import { validateSeg } from './seg.js';

export { optU, optUPair, U_MAX };

export const CHOICES = ['char', 'none', 'unsure', 'cut', 'jiazhu', 'main', 'figure', 'unrec', 'damaged', 'ai_confirm_none', 'released_unsure'];
// ai_confirm_none（网页「非字」：判这格没有字；collect 落 v=nochar_ack，level 随投票人角色，不写 □、不删格）与 released_unsure（放行错判给不出字；落 v=release_withdraw）：GM2 12-04，定稿前不上线写库
// unk_desc（补描述，GM4 PUA 流程 12-05）：book-text 里已落成 □＋unk 的格（没有待审条目）补部件描述或改判；不带 item，要 a＋u；只收 unrec／figure／damaged（阙文）
// fmt（格式，Sheldon 12-20：判字分「识字＋识格式」，格式独立于 choice）：这一格的字外面有没有线框。kind＝none（人认为没有框，用来撤 cv 的误检）｜circle 圈｜
// shuming 八角书名框｜square 方框｜other（必带 note）；role 只配 circle（stroke_count 圈内是笔画数｜zeng 圈内是「增」）；span＝从本格起框住几格（读序，含本格；circle 恒 1）。
// 与 guji-annotation v0.1（guji-format spec 11）同一套词；下游 land_web 写进人裁事件 payload.fmt，再合进标注层（人＞cv）。
export const FMT_KINDS = ['none', 'circle', 'shuming', 'square', 'other'];
export const FMT_ROLES = ['stroke_count', 'zeng'];
export const FMT_SPAN_MAX = 8;
const UNK_DESC_CHOICES = ['unrec', 'figure', 'damaged'];
// 选的字从哪儿点来（只用来量相似字有没有用，下游不据此落裁决）：候选、相似字、机器读字、自己写、确认预勾、特殊符号
export const PICK_SRCS = ['cand', 'alt', 'machine', 'custom', 'preselect', 'symbol'];
const PICK_RANK_MAX = 99;
const CANDS_BY_MAX = 120;
const NOTE_MAX = 500;
const ALT_MAX = 60;
const SHOWN_MAX = 8;
const CANDS_SHOWN_MAX = 8;
const WEB_VER_RE = /^[A-Za-z0-9._-]{1,40}$/;
/** 点选时刻（t）最多比服务器收到时刻早多久；更早的当没带，用收到时刻 */
export const T_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * 客户端点选时刻 → 记入账的点选时刻（12-22 Sheldon：以时间最新的人裁为准）。
 * 比服务器收到的时刻晚的（电脑钟快）按收到时刻算，免得钟快的票永远最新；比收到时刻早过 7 天、或不是毫秒时间戳的，当没带（返回 null，调用方用收到时刻）。
 * 返回 { t, clamped }：t 是有效点选时刻（≤ now），clamped 表示客户端报的比服务器晚、被压到了 now。
 */
export function effectiveClickTime(tClient, now) {
  if (!Number.isInteger(tClient) || tClient < 1e12 || tClient > 4e12) return null;
  const clamped = tClient > now;
  const t = clamped ? now : tClient;
  if (t < now - T_MAX_AGE_MS) return null;
  return { t, clamped };
}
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
const RE_CELL = /^\d{1,6}:\d{1,7}:-?\d{1,4}(?:[ab]{1,2})?(?:\.[1-9])?$/; // 与 lib/proof.ts 的 CELL_KEY 同一坐标；末尾 .n 是叠格（char v0.8，圈十五＝.1 十、.2 五）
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

/** 校验 fmt（格式）；缺省不存。ai_confirm_none（判无字）不收格式 */
export function validateFmt(raw, choice) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'fmt 须为对象' };
  if (choice === 'ai_confirm_none') return { error: '非字不带格式（fmt）' };
  const { kind, role, span, note } = raw;
  if (typeof kind !== 'string' || !FMT_KINDS.includes(kind)) return { error: 'fmt.kind 无效' };
  const out = { kind };
  if (role !== undefined && role !== null && role !== '') {
    if (kind !== 'circle') return { error: 'fmt.role 只配圈（circle）' };
    if (!FMT_ROLES.includes(role)) return { error: 'fmt.role 无效' };
    out.role = role;
  }
  if (span !== undefined && span !== null) {
    if (!Number.isInteger(span) || span < 1 || span > FMT_SPAN_MAX) return { error: 'fmt.span 无效' };
    if (kind === 'circle' || kind === 'none') { if (span !== 1) return { error: '圈只框一格（span=1）' }; }
    else if (span > 1) out.span = span;
  }
  if (note !== undefined && note !== null && note !== '') {
    if (typeof note !== 'string') return { error: 'fmt.note 须为字符串' };
    if ([...note].length > NOTE_MAX) return { error: `fmt.note 不能超过 ${NOTE_MAX} 字` };
    out.note = note.trim();
  }
  if (kind === 'other' && !out.note) return { error: 'fmt.kind=other 必须写说明（fmt.note）' };
  return { value: out };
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
  if (typeof choice !== 'string' || !CHOICES.includes(choice)) return { error: 'choice 无效' };
  // 放行错判、参校复核、形近字簇三类票型 12-15 下线（Sheldon 定，另行设计新表）；kind 只收 unk_desc
  const unkDesc = body.kind === 'unk_desc';
  if (unkDesc) {
    if (!UNK_DESC_CHOICES.includes(choice)) return { error: '补描述只收 unrec／figure／damaged' };
    if (!uv.value) return { error: '补描述须带 u' };
    if (typeof a !== 'string' || !RE_CELL.test(a)) return { error: '补描述须带 a（格位坐标）' };
  }
  if (body.kind !== undefined && body.kind !== null && body.kind !== '' && !unkDesc) return { error: 'kind 无效' };
  if (typeof body.aid !== 'string' || !RE_AID.test(body.aid)) return { error: 'aid 无效' };
  // 条目 id（必填）与版本：每格独立，票按条目记，没有批号
  const itemF = {};
  const noItem = unkDesc;
  if (choice === 'released_unsure') return { error: 'released_unsure 随放行错判下线' };
  // none 2026-12-12 起下游停用：收到也丢弃，条目永远结算不了。网页的「非字」现在发 ai_confirm_none（下游落人的 nochar_ack 结案）；
  // 旧缓存的页面还发 none 的，在这里明说让读者刷新，别静默收下
  if (choice === 'none') return { error: '页面已更新，请刷新后重新选择「非字」' };
  if (noItem) {
    if (body.item !== undefined && body.item !== null && body.item !== '') return { error: '补描述不带 item' };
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
  } else if (choice === 'figure' || choice === 'unrec' || choice === 'ai_confirm_none') {
    // 图形、非字没有字：带了 char 也不收（不校验、不存），免得下游把它们当字落裁决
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

  let note = '';
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') return { error: 'note 须为字符串' };
    if ([...body.note].length > NOTE_MAX) return { error: `note 不能超过 ${NOTE_MAX} 字` };
    note = body.note.trim();
  }
  // no_glyph_lib（「磨损、污渍」勾选，Sheldon 12-15）：字认得出、照常定字，但这张图不入字形库、不当训练样本；只认 true，缺省不存
  let noGlyphLib = false;
  if (body.no_glyph_lib !== undefined && body.no_glyph_lib !== null) {
    if (typeof body.no_glyph_lib !== 'boolean') return { error: 'no_glyph_lib 须为布尔' };
    noGlyphLib = body.no_glyph_lib;
  }
  // approx（「异体字形」勾选，Sheldon 12-25）：字认得出，但字形 Unicode 未收，所选的是最相近的字；只认 true，缺省不存
  let approx = false;
  if (body.approx !== undefined && body.approx !== null) {
    if (typeof body.approx !== 'boolean') return { error: 'approx 须为布尔' };
    approx = body.approx;
  }
  const fmtv = validateFmt(body.fmt, choice);
  if (fmtv.error) return { error: fmtv.error };
  // seg（调整切分，Sheldon 12-29，独立于 choice）：读者改过的这一格范围，形状规则见 seg.js；下游 land_web 写进人裁事件 payload.seg
  const segv = validateSeg(body.seg, choice);
  if (segv.error) return { error: segv.error };
  // t（客户端点选时刻，毫秒）、cands_shown（卡上外显的候选字）、web_ver（网站构建号）都只作记录：格式不对就丢掉，不拒票（旧页面不带，照常收）
  const tClient = Number.isInteger(body.t) && body.t >= 1e12 && body.t <= 4e12 ? body.t : undefined;
  let candsShown = '';
  if (typeof body.cands_shown === 'string') {
    const cs = [...body.cands_shown];
    if (cs.length > 0 && cs.length <= CANDS_SHOWN_MAX && cs.every((c) => !/\s/.test(c))) candsShown = cs.join('');
  }
  const webVer = typeof body.web_ver === 'string' && WEB_VER_RE.test(body.web_ver) ? body.web_ver : '';
  // via：这票怎么交的，只认 group（同字归并卡上整组确认，12-22）、pair（字对整簇点选，12-24）与 pair_undo（撤销刚才那一簇：每格补一张 unsure 票盖过旧票，按（条目＋投票人）取最新）；别的值丢掉，不拒票
  const via = body.via === 'group' || body.via === 'pair' || body.via === 'pair_undo' ? body.via : '';
  // pair 票带簇信息（只作记录，格式不对就丢掉）：grp＝簇键（两个字）、grp_n＝提交时簇里展示的格数、grp_shown＝展示的格号（逗号分隔）
  const grp = {};
  if (via === 'pair' || via === 'pair_undo' || via === 'group') {   // group＋grp＝同字逐图确认组（KX 12-24；普通同字归并不带 grp）
    if (typeof body.grp === 'string' && [...body.grp].length === 2) grp.grp = body.grp;
    if (Number.isInteger(body.grp_n) && body.grp_n >= 1 && body.grp_n <= 200) grp.grp_n = body.grp_n;
    if (typeof body.grp_shown === 'string' && body.grp_shown.length <= 2000 && /^[\w:.|,-]*$/.test(body.grp_shown)) grp.grp_shown = body.grp_shown;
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
    // pick_shown：点的候选按钮当时是否在卡上外显（非折叠），只作记录
    if (body.pick_shown !== undefined && body.pick_shown !== null) {
      if (typeof body.pick_shown !== 'boolean') return { error: 'pick_shown 须为布尔' };
      pick.pick_shown = body.pick_shown;
    }
  }
  return { value: { book, vol: normalizeVol(vol), ...(a ? { a } : {}), ...(uv.value ? { u: uv.value } : {}), ...(unkDesc ? { kind: 'unk_desc' } : {}), ...itemF, choice, ...(char ? { char } : {}), ...(alt ? { alt } : {}), ...(unk ? { unk } : {}), ...(noGlyphLib ? { no_glyph_lib: true } : {}), ...(approx ? { approx: true } : {}), ...(fmtv.value ? { fmt: fmtv.value } : {}), ...(segv.value ? { seg: segv.value } : {}), note, shown, ...(tClient !== undefined ? { t_client: tClient } : {}), ...(candsShown ? { cands_shown: candsShown } : {}), ...(webVer ? { web_ver: webVer } : {}), ...(via ? { via } : {}), ...grp, ...pick, aid: body.aid } };
}

/** 按 IP 的固定窗口限速；max／prefix 缺省是精校的口径，charfix 传自己的（互不占名额） */
export async function checkRateLimit(kv, request, { max = RATE_LIMIT_MAX, prefix = RATE_LIMIT_PREFIX } = {}) {
  if (!kv) return { ok: true };
  const ip = getClientIp(request);
  if (!ip) return { ok: true }; // 取不到 IP 不限速（同 feedback.js：不把取不到 IP 的人挤进同一个名额）
  const nowS = Math.floor(Date.now() / 1000);
  try {
    return await ratePass(kv, prefix + (await sha256Hex(ip)), { limit: max, windowS: RATE_LIMIT_WINDOW_SECONDS });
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
export function memRateLimit(request, { max = RATE_LIMIT_MAX, nowS = Math.floor(Date.now() / 1000), cost = 1 } = {}) {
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
  if (cur.count + cost > max) return { ok: false, retryAfter: Math.max(1, cur.start + RATE_LIMIT_WINDOW_SECONDS - nowS) };
  cur.count += cost;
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
  if (v.kind === 'unk_desc') return `ud:${v.book}:${normalizeVol(v.vol)}:${v.u}:${voter}`;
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

/**
 * 批量提交一次最多几票（同字归并／整簇确认；前端 REVIEW_BATCH_MAX＝6 分块，留余量）。
 * 12-24 实测：一个请求里写超过 8 票，边缘函数在写完第 8 票后不再返回（整个请求 524、之后的票没写进库），
 * 所以服务端只收 8 票以内，超了直接 400，不让票悄悄丢。
 */
export const BATCH_MAX = 8;
const BATCH_WRITE_CONCURRENCY = 5;

/**
 * 批量提交：POST { aid, votes: [票…] }，每票与单票同形（顶层 aid 可代每票的 aid）。一次函数调用、一次验身份、一次限速计数（按票数计），
 * 逐票校验、逐票写库（Worker 仍是一票一行），结果按顺序回 { success, results: [{ ok } | { ok:false, error, conflict? }] }：
 * 某票校验不过或写不成只影响它自己，success＝全部成功。补描述（unk_desc）不收批量。
 */
async function handleBatch(context, headers, body, rid, t0) {
  const votes = body.votes;
  if (!Array.isArray(votes) || votes.length < 1 || votes.length > BATCH_MAX) {
    return json(headers, 400, { success: false, error: `votes 须为 1–${BATCH_MAX} 票（页面太旧，请刷新后再提交）` });
  }
  const checked = votes.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '票须为 JSON 对象' };
    if (raw.kind) return { error: '批量不收补描述等特殊票' };
    if (raw.seg !== undefined && raw.seg !== null) return { error: '批量不收切分调整（seg），请逐格提交' };
    return validateReview({ ...raw, aid: raw.aid ?? body.aid });
  });
  // 一批只属于一个人：各票 aid 须相同（投票人由 aid＋IP 或会员号定，不按票各算）
  const aid0 = (checked.find((c) => !c.error) || {}).value?.aid;
  checked.forEach((c, i) => { if (!c.error && c.value.aid !== aid0) checked[i] = { error: 'aid 须与同批其他票一致' }; });
  const okCount = checked.filter((c) => !c.error).length;
  const limited = memRateLimit(context.request, { cost: Math.max(1, okCount) });
  if (!limited.ok) {
    logLine('log', { rid, res: 429, batch: votes.length, ms: Date.now() - t0 });
    return new Response(JSON.stringify({ success: false, error: '提交太频繁，请稍后再试' }), { status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) } });
  }
  const results = checked.map((c) => (c.error ? { ok: false, error: c.error, ...(c.conflict ? { conflict: true } : {}) } : null));
  if (okCount) {
    const ip = getClientIp(context.request) || '';
    const first = checked.find((c) => !c.error).value;
    const { voter, member } = await submitterVoter(context.request, context, first.aid, ip);
    const iph = ip ? await ipHash(context, ip) : '';
    const role = member ? String(member.role || 'reader') : 'anon';
    const now = Date.now();
    const todo = [];
    checked.forEach((c, i) => { if (!c.error) todo.push(i); });
    let next = 0;
    const worker = async () => {
      for (let k = next++; k < todo.length; k = next++) {
        const i = todo[k];
        const { aid, ...rest } = checked[i].value;
        const ct = effectiveClickTime(rest.t_client, now);
        // ts＝票 id 的一部分：有可信的点选时刻就用它（同一张票重发＝同一个 id，不多出行）；
        // 没有（老前端、t 太旧、t 晚于收到时刻被压）才用收到时刻＋下标，各票错开 1ms
        const record = { v: 1, ...rest, voter, role, ...(iph ? { iph } : {}), ts: ct && !ct.clamped ? ct.t : now + k, ...(ct ? { t: ct.t, ...(ct.clamped ? { t_clamped: true } : {}) } : {}) };
        try { const pts = await writeBallotStrict(context, record); results[i] = pts > 0 ? { ok: true, award: pts } : { ok: true }; } catch (e) {
          logLine('error', { rid, res: 500, stage: 'write', ...cellInfo(rest), err: String((e && e.message) || e).slice(0, 200) });
          results[i] = { ok: false, error: '服务器错误' };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_WRITE_CONCURRENCY, todo.length) }, worker));
  }
  const failed = results.filter((r) => !r.ok).length;
  logLine('log', { rid, res: 200, batch: votes.length, failed, ms: Date.now() - t0 });
  return json(headers, 200, { success: failed === 0, results });
}

export async function onRequestPost(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  const rid = Math.random().toString(36).slice(2, 10);
  const t0 = Date.now();
  let stage = 'parse';
  let info = {};
  try {
    let body;
    try { body = await context.request.json(); } catch { return json(headers, 400, { success: false, error: '请求体不是合法 JSON' }); }
    if (body && typeof body === 'object' && !Array.isArray(body) && 'votes' in body) {
      stage = 'batch';
      return await handleBatch(context, headers, body, rid, t0);
    }
    const v = validateReview(body);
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
    const { voter, member } = await submitterVoter(context.request, context, aid, ip);
    const key = voteKey(rest, voter);
    // iph＝HMAC-SHA256(CELLREVIEW_IP_KEY, ip) 截断：同一 IP 换 aid 也能在统计时识别出来再去重，防刷票；
    // 不存 IP 明文。未加盐的哈希可被穷举还原 IPv4，所以没配密钥就不存 iph。
    const iph = ip ? await ipHash(context, ip) : '';
    // role＝投票人当时的会员角色（匿名写 'anon'），由 session cookie 验出、不采信请求体。manager 凭它定票能不能直接落字：
    // 12-12 Sheldon 定「匿名、reader 的票不自动落字，reviewer／editor／admin 才自动落」（guji-manager voter.may_land）。
    // ts＝服务器收到的时刻（票 id 用它）；t＝有效点选时刻（客户端 t_client 压到不晚于 ts，且不早于 7 天前，见 effectiveClickTime）。
    // 判先后（人裁以最新为准）的下游一律用 t，没有 t 的旧票退回 ts。
    const now = Date.now();
    const ct = effectiveClickTime(rest.t_client, now);
    const record = { v: 1, ...rest, voter, role: member ? String(member.role || 'reader') : 'anon', ...(iph ? { iph } : {}), ts: now, ...(ct ? { t: ct.t, ...(ct.clamped ? { t_clamped: true } : {}) } : {}) };
    // D1 是真源：写不成回 500，读者端会排队重试（同键同值幂等）
    stage = 'write';
    const tw = Date.now();
    // 12-13 Sheldon：普通精校票直接存 text_decision（Worker POST /v1/web/vote，一票一行未确定的读者意见，整张票在 extra._vote）；
    // 补描述（unk_desc）没迁，仍写 web_inbox（放行错判、参校复核、字形簇三类已下线）
    const award = !rest.kind ? await writeBallotStrict(context, record) : await writeInboxStrict(context, 'cellreview', key, record, record.ts);
    const total = Date.now() - t0;
    // 成功只记慢的（>2s）或写第一次没成功的，免得刷日志
    const diag = getLastWriteDiag();
    if (total > SLOW_MS || diag.length > 1) logLine('log', { rid, res: 200, ...info, voter: String(voter).slice(0, 12), write_ms: Date.now() - tw, ms: total, attempts: diag });
    return json(headers, 200, { success: true, ...(award > 0 ? { award: { points: award } } : {}) });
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
  bindShieldEnv(context);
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
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}
