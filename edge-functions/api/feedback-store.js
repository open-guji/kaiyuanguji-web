// 反馈搬出 kv 的过渡层（web_inbox 拆分第 2 步，12-11）：把 feedback.js 里对 KV 形状（fb_*／fbimg:*）的读写，
// 在 FEEDBACK_STORE=dual 时同时镜像进 Worker 的 feedback 表（POST /v1/web/feedback，guji-workspace-data v0.1.19）。
//
//   FEEDBACK_STORE 未设或 kv ：行为与以前完全一样（缺省）。
//   FEEDBACK_STORE=dual      ：KV 仍是真源，读不变；每次写 fb_ 记录／删记录后再镜像一份到 feedback 表。镜像失败只记日志、不影响读者
//                              （对账脚本 ops/feedback-backfill.mjs 会发现差异）。
//   （d1 档——读也切到新表——要等 discuss_reply 回填回复／评论后再做，现在没有，写 d1 等同 kv。）
//
// 刻意不镜像 reply／comments：Sheldon 12-11 定 feedback 表里不再有它们，站方回复与读者评论走 discuss_reply，切读前单独回填。
// 本文件是纯函数＋小包装，不 import feedback.js（避免循环）；ops 脚本也复用 toFeedbackRow。

const KNOWN = new Set([
  'id', 'type', 'subtype', 'category', 'status', 'content', 'pageUrl', 'resourceId', 'cell', 'u', 'contact', 'member', 'ownerHash',
  'visibility', 'test', 'duplicateOf', 'assignee', 'claimedAt', 'routedIssue', 'resolvedRef', 'updatedBy', 'createdAt', 'updatedAt',
  'editedAt', 'revisions', 'images', 'reply', 'comments',
]);
const ID_RE = /^fb_\d{10,14}_[a-z0-9]{1,8}$/;
const TYPES = ['bug', 'resource', 'suggestion', 'contact', 'other'];
const STATUSES = ['pending', 'in_progress', 'resolved', 'wontfix', 'duplicate'];

export function feedbackStoreMode(v) {
  return String(v || '').trim().toLowerCase() === 'dual' ? 'dual' : 'kv';
}

const ms = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };
const str = (v) => (typeof v === 'string' ? v : '');

/** KV 里的反馈记录 → Worker feedback 表一行（put 的 record）。不合规的字段落进 extra，不丢信息；reply／comments 不进。 */
export function toFeedbackRow(rec) {
  const id = str(rec.id);
  const idMs = Number((/^fb_(\d{10,14})_/.exec(id) || [])[1]);
  const extra = {};
  for (const [k, v] of Object.entries(rec)) if (!KNOWN.has(k)) extra[k] = v;
  const row = {
    id,
    created_ms: ms(rec.createdAt) ?? (Number.isFinite(idMs) ? idMs : Date.now()),
    type: TYPES.includes(rec.type) ? rec.type : 'other',
    content: str(rec.content) || '(空)',
    status: STATUSES.includes(rec.status) ? rec.status : 'pending',
    subtype: str(rec.subtype),
    category: str(rec.category),
    page_url: str(rec.pageUrl),
    resource_id: str(rec.resourceId),
    cell: str(rec.cell),
    contact: str(rec.contact),
    member: /^[A-Za-z0-9]{4,16}$/.test(str(rec.member)) ? rec.member : '',
    owner_hash: str(rec.ownerHash),
    visibility: rec.visibility === 'hidden' ? 'hidden' : 'public',
    test: rec.test === true ? 1 : 0,
    duplicate_of: ID_RE.test(str(rec.duplicateOf)) ? rec.duplicateOf : '',
    assignee: str(rec.assignee),
    claimed_at: str(rec.claimedAt),
    routed_issue: str(rec.routedIssue),
    resolved_ref: str(rec.resolvedRef),
    updated_by: str(rec.updatedBy),
  };
  if (rec.type !== undefined && !TYPES.includes(rec.type)) extra.type = rec.type;
  if (rec.status !== undefined && !STATUSES.includes(rec.status)) extra.status = rec.status;
  if (typeof rec.member === 'string' && rec.member && !row.member) extra.member = rec.member;
  if (rec.duplicateOf && !row.duplicate_of) extra.duplicateOf = rec.duplicateOf;
  if (Number.isInteger(rec.u)) row.u = rec.u;
  const um = ms(rec.updatedAt); if (um !== null) row.updated_ms = um;
  const em = ms(rec.editedAt); if (em !== null) row.edited_ms = em;
  if (Array.isArray(rec.revisions) && rec.revisions.length) row.revisions = JSON.stringify(rec.revisions);
  if (Object.keys(extra).length) row.extra = JSON.stringify(extra);
  return row;
}

/** POST /v1/web/feedback；5xx／网络错重试 1 次，4xx 直接抛。 */
export async function postFeedbackOp({ base, token, fetchImpl = fetch }, op) {
  if (!token) throw new Error('反馈镜像没有令牌');
  let last;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetchImpl(`${base}/v1/web/feedback`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(op), signal: ctl.signal,
      });
      if (res.ok) return await res.json();
      last = new Error(`feedback HTTP ${res.status}`);
      last.status = res.status;
      if (res.status >= 400 && res.status < 500) break;
    } catch (e) { last = e; } finally { clearTimeout(timer); }
  }
  throw last;
}

const IMG_RE = /^fbimg:(fb_\d{10,14}_[a-z0-9]{1,8}):([0-2])$/;

/**
 * 包一层 KV：mode≠dual 原样返回。dual 时 get／list 不变，put／delete 先写 KV，再把 fb_ 记录镜像到 Worker。
 * 截图 fbimg:<id>:<i> 先于记录写入（kvPost 的顺序），先攒在内存里，记录 put 时一并带上；之后只改状态的 put 不带图（Worker 不动已有截图）。
 */
export function withFeedbackMirror(kv, { mode, base, token, fetchImpl, log = (...a) => console.error(...a) }) {
  if (mode !== 'dual') return kv;
  const pending = new Map(); // id → [{idx, mime, size, data}]
  const conf = { base, token, fetchImpl };
  return {
    get: (...a) => kv.get(...a),
    list: (...a) => kv.list(...a),
    async put(key, text, opts) {
      await kv.put(key, text, opts);
      const im = IMG_RE.exec(key);
      try {
        if (im) {
          const o = JSON.parse(text);
          const arr = pending.get(im[1]) || [];
          arr[Number(im[2])] = { mime: o.type, size: Math.ceil((String(o.data).length * 3) / 4), data: o.data };
          pending.set(im[1], arr);
        } else if (key.startsWith('fb_')) {
          const rec = JSON.parse(text);
          const op = { op: 'put', record: toFeedbackRow(rec) };
          const imgs = (pending.get(rec.id) || []).filter(Boolean);
          if (imgs.length) op.images = imgs;
          pending.delete(rec.id);
          await postFeedbackOp(conf, op);
        }
      } catch (e) { log(`[feedback-mirror] put ${key.slice(0, 40)} 失败：${e && e.message}`); }
    },
    async delete(key) {
      await kv.delete(key);
      if (!key.startsWith('fb_')) return;
      try { await postFeedbackOp(conf, { op: 'delete', id: key }); } catch (e) {
        if (e && e.status === 404) return; // 新表里本来就没有
        log(`[feedback-mirror] delete ${key.slice(0, 40)} 失败：${e && e.message}`);
      }
    },
  };
}
