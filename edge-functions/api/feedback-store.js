// 反馈存储层（web_inbox 拆分第 2 步，12-11）：feedback.js 仍按旧 KV 的形状（fb_<id> 记录、fbimg:<id>:<序> 截图）读写，
// 这里把这两类键接到 Worker 的 feedback／feedback_image 表（guji-workspace-data v0.1.19／v0.1.20，POST／GET /v1/web/feedback）。
//
// 12-11 起固定如此（Sheldon：不设开关，代码直接切）：fb_／fbimg: 的读写全部走新表，KV 里的旧行不再读写，其它键（限速、成员、邀请…）原样走 KV。
//
// reply／comments 不在 feedback 表里（Sheldon 12-11）：站方回复与读者评论都在 discuss_reply（ref_kind='feedback'）。
// 读时把 discuss_reply 拼回旧记录形状（reply＝最近一条 staff 回复；comments＝其余回复），写时把记录里 reply／comments 的变化翻成 discuss_reply 的增改删，
// 所以 feedback.js、feedback-owner.js 的逻辑与对外 JSON 形状都不用动。
// 纯函数与包装都在本文件，不 import feedback.js（避免循环）；（回填脚本已删）toFeedbackRow／planReplySync。

const KNOWN = new Set([
  'id', 'type', 'subtype', 'category', 'status', 'content', 'pageUrl', 'resourceId', 'cell', 'u', 'contact', 'member', 'ownerHash',
  'visibility', 'test', 'duplicateOf', 'assignee', 'claimedAt', 'routedIssue', 'resolvedRef', 'updatedBy', 'createdAt', 'updatedAt',
  'editedAt', 'revisions', 'images', 'reply', 'comments',
]);
const ID_RE = /^fb_\d{10,14}_[a-z0-9]{1,8}$/;
const TYPES = ['bug', 'resource', 'suggestion', 'contact', 'other'];
const STATUSES = ['pending', 'in_progress', 'resolved', 'wontfix', 'duplicate'];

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
  row.revisions = Array.isArray(rec.revisions) && rec.revisions.length ? JSON.stringify(rec.revisions) : '';
  row.extra = Object.keys(extra).length ? JSON.stringify(extra) : '';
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
const REPLY_MAX = 500;
const STAFF_NAME = '站方';
const iso = (n) => (Number.isFinite(n) ? new Date(n).toISOString() : undefined);

/** 站方回复统一用的凭据哈希（discuss_reply 的改删凭据）；不是秘密，只是让边缘函数能改自己写的站方行。 */
export async function staffCredHash(sha256Hex) {
  return (await sha256Hex('feedback-staff-reply')).slice(0, 32);
}

/** Worker feedback 行（item）＋ discuss_reply 回复 → 旧 KV 记录形状。 */
export function fromFeedbackRow(item, replies = []) {
  const rec = { id: item.id, type: item.type, content: item.content, pageUrl: item.page_url || '', resourceId: item.resource_id || '', createdAt: iso(item.created_ms), status: item.status };
  const opt = (k, v) => { if (v !== '' && v !== null && v !== undefined) rec[k] = v; };
  opt('subtype', item.subtype); opt('category', item.category); opt('cell', item.cell);
  if (item.u !== null && item.u !== undefined) rec.u = item.u;
  opt('contact', item.contact); opt('member', item.member); opt('ownerHash', item.owner_hash);
  if (item.visibility === 'hidden') rec.visibility = 'hidden';
  if (item.test) rec.test = true;
  opt('duplicateOf', item.duplicate_of); opt('assignee', item.assignee); opt('claimedAt', item.claimed_at);
  opt('routedIssue', item.routed_issue); opt('resolvedRef', item.resolved_ref); opt('updatedBy', item.updated_by);
  if (item.updated_ms) rec.updatedAt = iso(item.updated_ms);
  if (item.edited_ms) rec.editedAt = iso(item.edited_ms);
  if (item.revisions) { try { rec.revisions = JSON.parse(item.revisions); } catch { /* 坏的就不带 */ } }
  if (Array.isArray(item.images) && item.images.length) rec.images = item.images.map((i) => ({ type: i.mime, size: i.size }));
  if (item.extra) { try { Object.assign(rec, JSON.parse(item.extra)); } catch { /* 同上 */ } }
  const staff = replies.filter((r) => r.staff);
  rec.reply = staff.length ? staff[staff.length - 1].text : '';
  const comments = replies.filter((r) => !r.staff).map((r) => ({ id: r.id, at: iso(r.ts), text: r.text }));
  if (comments.length) rec.comments = comments;
  return rec;
}

/**
 * 记录里的 reply／comments 与 discuss_reply 现状比较，算出要发的 /v1/web/discuss-reply 操作（纯函数）。
 * existing 是 Worker 带回的回复（含 member、staff）；staffCred 是站方统一凭据哈希。
 * 评论只增不删（删评论走 /api/discuss-reply）；reply 为空则删掉现有站方回复。
 */
export function planReplySync(rec, existing, staffCred) {
  const ops = [];
  const staff = existing.filter((r) => r.staff);
  const want = typeof rec.reply === 'string' ? rec.reply.trim().slice(0, REPLY_MAX) : '';
  const last = staff[staff.length - 1];
  const who = (r) => ({ ...(r.member ? { member: r.member } : {}), cred_hash: staffCred });
  if (want) {
    if (!last) ops.push({ op: 'add', ref_kind: 'feedback', ref_id: rec.id, name: STAFF_NAME, staff: true, cred_hash: staffCred, text: want, ts: Date.parse(rec.updatedAt) || undefined });
    else if (last.text !== want) ops.push({ op: 'edit', id: last.id, text: want, ...who(last) });
  } else for (const r of staff) ops.push({ op: 'delete', id: r.id, ...who(r) });
  const known = new Set(existing.map((r) => r.id));
  const cred = /^[0-9a-f]{16,64}$/.test(rec.ownerHash || '') ? rec.ownerHash : staffCred;
  for (const c of Array.isArray(rec.comments) ? rec.comments : []) {
    if (!c || known.has(c.id) || typeof c.text !== 'string' || !c.text.trim()) continue;
    ops.push({ op: 'add', ref_kind: 'feedback', ref_id: rec.id, name: '读者', cred_hash: cred, text: c.text.trim().slice(0, REPLY_MAX), ts: Date.parse(c.at) || undefined, ...(/^dr_[0-9a-f]{12}$/.test(c.id) ? { id: c.id } : {}) });
  }
  return ops.map((o) => (o.ts === undefined ? Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'ts')) : o));
}

async function call({ base, token, fetchImpl = fetch }, method, path, body) {
  if (!token) throw new Error('反馈存储没有令牌');
  let last;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: ctl.signal,
      });
      if (res.ok) return await res.json();
      last = new Error(`${path} HTTP ${res.status}`);
      last.status = res.status;
      if (res.status >= 400 && res.status < 500) break;
    } catch (e) { last = e; } finally { clearTimeout(timer); }
  }
  throw last;
}

/**
 * 把 kv 里 fb_／fbimg: 两类键接到 Worker；其它键原样走 kv。
 * sha256Hex 由 feedback.js 传入（算站方凭据哈希）。
 */
export function withFeedbackD1(kv, { base, token, fetchImpl, sha256Hex }) {
  const conf = { base, token, fetchImpl };
  const pending = new Map(); // id → 先到的截图（kvPost 先写图再写记录）
  const isFb = (k) => typeof k === 'string' && k.startsWith('fb_');
  const getItem = async (id) => {
    try { return await call(conf, 'GET', `/v1/web/feedback?id=${encodeURIComponent(id)}`); } catch (e) { if (e && e.status === 404) return null; throw e; }
  };
  return {
    ...(kv.rate ? { rate: kv.rate, claimJti: kv.claimJti } : {}), // 限流／jti 方法原样透传（ops-store.js）
    async get(key, type) {
      const im = IMG_RE.exec(key);
      if (im) {
        let r;
        try { r = await call(conf, 'GET', `/v1/web/feedback-image?id=${im[1]}&idx=${im[2]}`); } catch (e) { if (e && e.status === 404) return null; throw e; }
        const rec = { type: r.mime, data: r.data };
        return type === 'json' ? rec : JSON.stringify(rec);
      }
      if (!isFb(key)) return kv.get(key, type);
      const r = await getItem(key);
      if (!r) return null;
      const rec = fromFeedbackRow(r.item, r.replies || []);
      return type === 'json' ? rec : JSON.stringify(rec);
    },
    async put(key, text, opts) {
      const im = IMG_RE.exec(key);
      if (im) {
        const o = JSON.parse(text);
        const arr = pending.get(im[1]) || [];
        arr[Number(im[2])] = { mime: o.type, size: Math.ceil((String(o.data).length * 3) / 4), data: o.data };
        pending.set(im[1], arr);
        return;
      }
      if (!isFb(key)) return kv.put(key, text, opts);
      const rec = JSON.parse(text);
      const op = { op: 'put', record: toFeedbackRow(rec) };
      const imgs = (pending.get(rec.id) || []).filter(Boolean);
      if (imgs.length) op.images = imgs;
      pending.delete(rec.id);
      await postFeedbackOp(conf, op);
      // 回复／评论翻成 discuss_reply：只在记录里真有 reply／comments，或库里已有站方回复时才需要对一遍
      const cur = await getItem(rec.id);
      const ops = planReplySync(rec, cur?.replies || [], await staffCredHash(sha256Hex));
      for (const o of ops) await call(conf, 'POST', '/v1/web/discuss-reply', { ...o, book: o.book || '', vol: o.vol || '' });
    },
    async delete(key) {
      if (IMG_RE.test(key)) return; // 截图随记录硬删，单张不单删
      if (!isFb(key)) return kv.delete(key);
      try { await postFeedbackOp(conf, { op: 'delete', id: key }); } catch (e) { if (!(e && e.status === 404)) throw e; }
    },
    /** 只列公开可见的反馈 id（Worker public=1，分页取全；同 isPubliclyVisible 口径）。公开读用它代替「列全部 id 再逐条读」，隐藏／测试／联系类不再白读。 */
    async listPublicIds() {
      const ids = [];
      let before = '';
      for (let i = 0; i < 50; i += 1) {
        const r = await call(conf, 'GET', `/v1/web/feedback?public=1&limit=200${before ? `&before=${encodeURIComponent(before)}` : ''}`);
        for (const it of r.items || []) ids.push(String(it.id));
        if (!r.next) return ids;
        before = r.next;
      }
      throw new Error('listPublicIds: 页数过多');
    },
    /**
     * 一次取回全部公开可见的反馈（Worker expand=1：带回复与截图信息，每页 200 条），返回 Map<id, 记录>，记录形状同 get()。
     * 代替「先列 id 再逐条读」。含私有列，调用方照旧经 toPublic 剔除。Worker 是旧版（不认 expand，行里没有 replies）时返回 null，由调用方退回逐条读。
     */
    async listPublicRecords() {
      const out = new Map();
      let before = '';
      for (let i = 0; i < 50; i += 1) {
        const r = await call(conf, 'GET', `/v1/web/feedback?expand=1&visible=1&limit=200${before ? `&before=${encodeURIComponent(before)}` : ''}`);
        for (const it of r.items || []) {
          if (!Array.isArray(it.replies)) return null;
          const { replies, ...item } = it;
          out.set(String(item.id), fromFeedbackRow(item, replies));
        }
        if (!r.next) return out;
        before = r.next;
      }
      throw new Error('listPublicRecords: 页数过多');
    },
    async list(opts = {}) {
      const prefix = opts.prefix || '';
      if (!prefix.startsWith('fb_') && !(prefix === '')) return kv.list(opts);
      const r = await call(conf, 'GET', '/v1/web/feedback?ids=1');
      const keys = r.ids.filter((id) => id.startsWith(prefix)).map((key) => ({ key }));
      const limit = opts.limit || 256;
      const start = /^\d+$/.test(opts.cursor || '') ? parseInt(opts.cursor, 10) : 0;
      const done = start + limit >= keys.length;
      return { keys: keys.slice(start, start + limit), complete: done, cursor: done ? '' : String(start + limit) };
    },
  };
}
