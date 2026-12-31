// /api/auth/ai-account — 管理 AI 账号（古籍小助手）及其固定 token。
// 鉴权：仅限管理员（Authorization: Bearer <AUTH_ADMIN_TOKEN> 或 role=admin 的 session cookie），fail-closed。
//   GET                         查看 AI 账号元数据（会员号、名字、角色、状态、tokenHash 前缀；绝不返回明文 token）
//   POST { action: 'create', nickname?, email?, role?, code?, token? }
//                               创建 AI 账号并签发固定 token（默认 古籍小助手 / reviewer；明文 token 仅此一次返回）
//   POST { action: 'rotate', email?, token? }
//                               轮换固定 token（保留原会员号，旧 token 立刻失效；新明文 token 仅此一次返回）
//   POST { action: 'revoke', email? }
//                               吊销当前固定 token
//   POST { action: 'verify', token }
//                               验证指定固定 token 是否有效，返回对应账号元数据（不返回明文 token）

import { bearerToken, checkMemberCookie, constantTimeEqual, getKV } from '../feedback.js';
import { SITE_ORIGINS } from '../hosts.js';
import {
  AI_ASSISTANT_EMAIL,
  AI_ASSISTANT_NAME,
  AI_ASSISTANT_ROLE,
  createAiAccount,
  getAiAccount,
  resolveAiTokenStore,
  revokeAiToken,
  rotateAiToken,
  toPublicAiAccount,
  verifyAiToken,
} from './ai-token.js';

const ALLOWED_ORIGINS = [...SITE_ORIGINS, 'https://open-guji.github.io', 'http://localhost:3000', 'http://localhost:5173'];
const ALLOWED_ROLES = ['reviewer', 'editor', 'reader'];

function getCorsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  const corsOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Content-Type': 'application/json',
  };
}

function getAuthAdminToken(context) {
  if (context && context.env && context.env.AUTH_ADMIN_TOKEN) return String(context.env.AUTH_ADMIN_TOKEN);
  return (typeof AUTH_ADMIN_TOKEN !== 'undefined' && AUTH_ADMIN_TOKEN) ? String(AUTH_ADMIN_TOKEN) : '';
}

async function checkAdmin(request, context) {
  const member = await checkMemberCookie(request, context, ['admin']);
  if (member && member.role === 'admin') return { ok: true, by: member.email || 'admin' };
  const expected = getAuthAdminToken(context);
  if (!expected) return { ok: false, status: 503, error: '服务未配置 AUTH_ADMIN_TOKEN' };
  const given = bearerToken(request);
  if (given && constantTimeEqual(given, expected)) return { ok: true, by: 'admin_token' };
  return { ok: false, status: 401, error: '未授权' };
}

export async function onRequestGet(context) {
  const headers = getCorsHeaders(context.request);
  try {
    const auth = await checkAdmin(context.request, context);
    if (!auth.ok) return new Response(JSON.stringify({ success: false, error: auth.error }), { status: auth.status, headers });
    const kv = resolveAiTokenStore(context, getKV(context));
    if (!kv) return new Response(JSON.stringify({ success: false, error: 'AI 账号存储未配置' }), { status: 503, headers });
    const url = new URL(context.request.url);
    const email = (url.searchParams.get('email') || AI_ASSISTANT_EMAIL).trim().toLowerCase();
    const account = await getAiAccount(kv, email);
    if (!account) return new Response(JSON.stringify({ success: false, error: 'AI 账号不存在' }), { status: 404, headers });
    return new Response(JSON.stringify({ success: true, account: toPublicAiAccount(account) }), { status: 200, headers });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message || '查询失败' }), { status: 500, headers });
  }
}

export async function onRequestPost(context) {
  const headers = getCorsHeaders(context.request);
  try {
    const auth = await checkAdmin(context.request, context);
    if (!auth.ok) return new Response(JSON.stringify({ success: false, error: auth.error }), { status: auth.status, headers });
    const kv = resolveAiTokenStore(context, getKV(context));
    if (!kv) return new Response(JSON.stringify({ success: false, error: 'AI 账号存储未配置' }), { status: 503, headers });

    let body = {};
    try { body = await context.request.json(); } catch { body = {}; }
    const action = String(body.action || 'create').trim().toLowerCase();
    const email = String(body.email || AI_ASSISTANT_EMAIL).trim().toLowerCase();

    if (action === 'create') {
      const role = String(body.role || AI_ASSISTANT_ROLE).trim();
      if (!ALLOWED_ROLES.includes(role)) {
        return new Response(JSON.stringify({ success: false, error: `role 必须为 ${ALLOWED_ROLES.join('/')}` }), { status: 400, headers });
      }
      const nickname = String(body.nickname || AI_ASSISTANT_NAME).trim();
      try {
        const { account, token } = await createAiAccount(kv, {
          email,
          nickname,
          role,
          code: body.code ? String(body.code) : undefined,
          token: body.token ? String(body.token) : undefined,
        });
        return new Response(JSON.stringify({
          success: true,
          action: 'created',
          account: toPublicAiAccount(account),
          token,
        }), { status: 201, headers });
      } catch (err) {
        if (err && err.code === 'ALREADY_EXISTS') {
          return new Response(JSON.stringify({ success: false, error: err.message }), { status: 409, headers });
        }
        return new Response(JSON.stringify({ success: false, error: err.message || '创建失败' }), { status: 400, headers });
      }
    }

    if (action === 'rotate') {
      try {
        const { account, token } = await rotateAiToken(kv, {
          email,
          token: body.token ? String(body.token) : undefined,
        });
        return new Response(JSON.stringify({
          success: true,
          action: 'rotated',
          account: toPublicAiAccount(account),
          token,
        }), { status: 200, headers });
      } catch (err) {
        if (err && err.code === 'NOT_FOUND') {
          return new Response(JSON.stringify({ success: false, error: err.message }), { status: 404, headers });
        }
        return new Response(JSON.stringify({ success: false, error: err.message || '轮换失败' }), { status: 400, headers });
      }
    }

    if (action === 'revoke') {
      const revoked = await revokeAiToken(kv, { email });
      if (!revoked) return new Response(JSON.stringify({ success: false, error: 'AI 账号不存在' }), { status: 404, headers });
      return new Response(JSON.stringify({
        success: true,
        action: 'revoked',
        account: toPublicAiAccount(revoked),
      }), { status: 200, headers });
    }

    if (action === 'verify') {
      const candidate = typeof body.token === 'string' ? body.token.trim() : '';
      const member = await verifyAiToken(kv, candidate, context);
      if (!member) return new Response(JSON.stringify({ success: false, valid: false, error: 'token 无效或已吊销' }), { status: 401, headers });
      return new Response(JSON.stringify({
        success: true,
        valid: true,
        account: toPublicAiAccount(member),
      }), { status: 200, headers });
    }

    return new Response(JSON.stringify({ success: false, error: '不支持的 action（可选：create/rotate/revoke/verify）' }), { status: 400, headers });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message || '操作失败' }), { status: 500, headers });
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
