// 读者对「自己提的那条反馈」的操作：修改、追加评论、删除（读者 12-09 建议，12-11 做）
//
//   POST /api/feedback-owner   { action: 'edit' | 'comment' | 'delete', id: 'fb_…', editKey?, content?, text? }
//
// 谁是「自己」：满足其一即可——
//   · 已登录会员，且记录里的 member（提交时记的会员号）就是他；
//   · 带着提交时拿到的 editKey（提交响应里给一次，前端记在本机；库里只存哈希 ownerHash），匿名读者靠它。
// 规则：
//   · 修改、删除只在还没处理完时（pending／in_progress）；处理完（已解决／不处理／重复）的不能改不能删，但仍可追加评论
//     （免得读者把站方已回复、已采纳的话改没了）。
//   · 修改：覆盖正文（≤2000 字），旧稿留在记录的 revisions（最近 5 版，只给站方看，公开读剔除）。
//   · 追加评论：每条 ≤500 字，一条反馈最多 20 条，公开显示在这条反馈下面（脱敏口径同正文）。
//   · 删除：整条删掉（连同截图），不留痕。
//   · 按 IP 限速，与提交反馈的名额分开。
// 前端：nextjs/src/app/feedback/FeedbackOwnerActions.tsx（本机记着 editKey 才出按钮）；文档 docs/读者反馈.md §5d。
// 站方看到的变化：记录多 editedAt／comments；站方回复 reply、状态、认领等字段这里一律不碰。

import { bindShieldEnv } from './shield.js';
import {
  getCorsHeaders, ALLOWED_ORIGINS, getKV, memberFromRequest, constantTimeEqual, hashEditKey,
  invalidateListCache, IMAGE_PREFIX, MAX_IMAGES,
} from './feedback.js';
import { checkRateLimit } from './cellreview.js';

export const CONTENT_MAX = 2000;
export const COMMENT_MAX = 500;
export const COMMENTS_LIMIT = 20;
const REVISIONS_KEEP = 5;
const EDITABLE_STATUSES = ['pending', 'in_progress'];
const ACTIONS = ['edit', 'comment', 'delete'];
const RATE_OPTS = { max: 30, prefix: 'ratelimit:fbowner:' };

const json = (headers, status, body) => new Response(JSON.stringify(body), { status, headers });

/** 请求者是不是这条记录的主人 */
async function isOwner(context, record, editKey) {
  const who = await memberFromRequest(context.request, context);
  if (who && record.member && who.id === record.member) return true;
  if (typeof editKey === 'string' && /^[0-9a-z]{16,64}$/.test(editKey) && typeof record.ownerHash === 'string') {
    return constantTimeEqual(await hashEditKey(editKey), record.ownerHash);
  }
  return false;
}

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  return s && s.length <= max ? s : '';
}

export async function onRequestPost(context) {
  bindShieldEnv(context);
  const headers = getCorsHeaders(context.request);
  try {
    let body;
    try { body = await context.request.json(); } catch { return json(headers, 400, { success: false, error: '请求体不是合法 JSON' }); }
    if (!body || typeof body !== 'object') return json(headers, 400, { success: false, error: '请求体须为 JSON 对象' });
    const { action, id, editKey } = body;
    if (!ACTIONS.includes(action)) return json(headers, 400, { success: false, error: '无效的操作' });
    if (typeof id !== 'string' || !/^fb_[0-9]+_[0-9a-z]+$/.test(id)) return json(headers, 400, { success: false, error: '无效的反馈 ID' });
    // 先校验输入再碰库
    let content = '';
    let text = '';
    if (action === 'edit') {
      content = cleanText(body.content, CONTENT_MAX);
      if (!content) return json(headers, 400, { success: false, error: `反馈内容不能为空，且不超过 ${CONTENT_MAX} 字` });
    }
    if (action === 'comment') {
      text = cleanText(body.text, COMMENT_MAX);
      if (!text) return json(headers, 400, { success: false, error: `评论不能为空，且不超过 ${COMMENT_MAX} 字` });
    }

    const kv = getKV(context);
    if (!kv) return json(headers, 500, { success: false, error: '服务配置错误：KV 未绑定' });
    const limited = await checkRateLimit(kv, context.request, RATE_OPTS);
    if (!limited.ok) {
      return new Response(JSON.stringify({ success: false, error: '操作太频繁，请稍后再试' }), {
        status: 429, headers: { ...headers, 'Retry-After': String(limited.retryAfter) },
      });
    }

    const record = await kv.get(id, 'json');
    // 不存在与「不是你的」给同一个答复，免得借此探测别人的反馈 id
    if (!record || !(await isOwner(context, record, editKey))) {
      return json(headers, 404, { success: false, error: '找不到这条反馈，或它不是你提交的' });
    }

    const now = new Date().toISOString();
    if (action === 'comment') {
      const comments = Array.isArray(record.comments) ? record.comments : [];
      if (comments.length >= COMMENTS_LIMIT) return json(headers, 400, { success: false, error: `一条反馈最多追加 ${COMMENTS_LIMIT} 条评论` });
      comments.push({ id: Date.now().toString(36), at: now, text });
      record.comments = comments;
      await kv.put(id, JSON.stringify(record));
      invalidateListCache();
      return json(headers, 200, { success: true, comments: record.comments });
    }

    if (!EDITABLE_STATUSES.includes(record.status)) {
      return json(headers, 409, { success: false, error: '这条反馈已经处理完，不能再修改或删除；可以追加评论' });
    }
    if (action === 'edit') {
      if (content !== record.content) {
        const revisions = Array.isArray(record.revisions) ? record.revisions : [];
        revisions.push({ at: record.editedAt || record.createdAt, content: record.content });
        record.revisions = revisions.slice(-REVISIONS_KEEP);
        record.content = content;
        record.editedAt = now;
        await kv.put(id, JSON.stringify(record));
        invalidateListCache();
      }
      return json(headers, 200, { success: true, content: record.content, editedAt: record.editedAt });
    }

    // delete：先删截图再删记录；图删不掉不能让记录留着——记录删了图就成了孤儿，但那只占空间，不外露
    for (let i = 0; i < MAX_IMAGES; i += 1) {
      try { await kv.delete(`${IMAGE_PREFIX}${id}:${i}`); } catch { /* 没有这张 */ }
    }
    await kv.delete(id);
    invalidateListCache();
    return json(headers, 200, { success: true });
  } catch (e) {
    console.error('Feedback owner POST error:', e);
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
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}
