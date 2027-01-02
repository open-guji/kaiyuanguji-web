// /api/auth/ai-account — 管理 AI 账号（古籍小助手）及其固定 token。
// 鉴权：仅限管理员（Authorization: Bearer <AUTH_ADMIN_TOKEN> 或 role=admin 的 session cookie），fail-closed。
//   GET                         查看 AI 账号元数据（会员号、名字、角色、状态、tokenHash 前缀；绝不返回明文 token）
//   POST { action: 'create', nickname?, email?, role?, token? }
//                               创建 AI 账号并签发固定 token（默认 古籍小助手 / reviewer；明文 token 仅此一次返回）
//   POST { action: 'rotate', email?, token? }
//                               轮换固定 token（保留原会员号，旧 token 立刻失效；新明文 token 仅此一次返回）
//   POST { action: 'revoke', email? }
//                               吊销当前固定 token，已发出的登录一并失效
//   POST { action: 'verify', token }
//                               验证指定固定 token 是否有效，返回对应账号元数据（不返回明文 token）
//   POST { action: 'login' }    不需要管理员：Authorization: Bearer ogai_… 换一张普通 session（响应体 session 和 Set-Cookie），
//                               之后带 Cookie: session=<它> 调其他接口；固定 token 直接拿去调别的接口不认。

import { bearerToken, checkMemberCookie, constantTimeEqual, getKV } from '../feedback.js';
import { SITE_ORIGINS } from '../hosts.js';
import { memberStore } from '../members-store.js';
import {
  AI_ASSISTANT_EMAIL,
  AI_ASSISTANT_NAME,
  AI_ASSISTANT_ROLE,
  createAiAccount,
  getAiAccount,
  isAiTokenFormat,
  resolveAiTokenStore,
  revokeAiToken,
  rotateAiToken,
  toPublicAiAccount,
  verifyAiToken,
} from './ai-token.js';

const ALLOWED_ORIGINS = [...SITE_ORIGINS, 'https://open-guji.github.io', 'http://localhost:3000', 'http://localhost:5173'];
const ALLOWED_ROLES = ['reviewer', 'editor', 'reader'];
const SESSION_MAX_AGE = 7 * 24 * 3600;
const json = (data, status, headers) => new Response(JSON.stringify(data), { status, headers });

function getJwtSecret(context) {
  if (context && context.env && context.env.AUTH_JWT_SECRET) return String(context.env.AUTH_JWT_SECRET);
  return (typeof AUTH_JWT_SECRET !== 'undefined' && AUTH_JWT_SECRET) ? String(AUTH_JWT_SECRET) : '';
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

async function signSession(payload, secret) {
  const enc = new TextEncoder();
  const data = `${b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))}.${b64url(enc.encode(JSON.stringify(payload)))}`;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${data}.${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))))}`;
}

// 固定 token 换普通登录（action=login）：验过 token 后，发一张和真人一样的 session，之后所有接口按普通成员处理。
// 固定 token 只在这一个接口认，别的接口和共用的登录检查都不碰它：2027-01 把这项检查放进 checkMemberCookie／me.js 后，
// EdgeOne 正式站的 545 每次发版后几小时内爬到 5%～10%，撤下就停（#1477、#1506）。不要再加回共用路径。
async function login(context, kv, headers) {
  const secret = getJwtSecret(context);
  const store = memberStore(context);
  if (!secret || !store) return json({ success: false, error: '登录服务未配置' }, 503, headers);
  const account = await verifyAiToken(kv, bearerToken(context.request), context);
  if (!account) return json({ success: false, error: 'token 无效或已吊销' }, 401, headers);
  const member = await store.get(account.email);
  if (!member || member._deleted) return json({ success: false, error: 'AI 账号不在成员库里' }, 403, headers);
  if (member.code !== account.code || !ALLOWED_ROLES.includes(member.role) || !(Number.isInteger(member.tokenVersion) && member.tokenVersion > 0)) {
    return json({ success: false, error: 'AI 账号与成员库记录不一致' }, 403, headers);
  }
  const now = Math.floor(Date.now() / 1000);
  const session = await signSession({ sub: account.email, iat: now, exp: now + SESSION_MAX_AGE, tv: member.tokenVersion }, secret);
  return json({ success: true, session, expiresIn: SESSION_MAX_AGE, code: member.code, role: member.role }, 200, {
    ...headers,
    'Cache-Control': 'no-store',
    'Set-Cookie': `session=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}`,
  });
}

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
    let body = {};
    try { body = (await context.request.json()) || {}; } catch { body = {}; }
    const action = String(body.action || 'create').trim().toLowerCase();
    const kv = resolveAiTokenStore(context, getKV(context));
    if (action === 'login') return kv ? await login(context, kv, headers) : json({ success: false, error: 'AI 账号存储未配置' }, 503, headers);

    const auth = await checkAdmin(context.request, context);
    if (!auth.ok) return new Response(JSON.stringify({ success: false, error: auth.error }), { status: auth.status, headers });
    if (!kv) return new Response(JSON.stringify({ success: false, error: 'AI 账号存储未配置' }), { status: 503, headers });
    const members = memberStore(context);
    if (!members) return json({ success: false, error: '成员库未配置' }, 503, headers);
    const email = String(body.email || AI_ASSISTANT_EMAIL).trim().toLowerCase();

    if (action === 'create') {
      const role = String(body.role || AI_ASSISTANT_ROLE).trim();
      if (!ALLOWED_ROLES.includes(role)) {
        return new Response(JSON.stringify({ success: false, error: `role 必须为 ${ALLOWED_ROLES.join('/')}` }), { status: 400, headers });
      }
      const nickname = String(body.nickname || AI_ASSISTANT_NAME).trim();
      if (await getAiAccount(kv, email)) return json({ success: false, error: `AI 账号已存在：${email}` }, 409, headers);
      if (body.token && !isAiTokenFormat(String(body.token).trim())) return json({ success: false, error: 'token 格式不正确' }, 400, headers);
      // 会员号以成员库发的为准。已有这个邮箱的成员就不接管，免得把真人账号变成 AI 账号
      if (await members.get(email)) return json({ success: false, error: '成员库里已有这个邮箱' }, 409, headers);
      const { member } = await members.setRole(email, role, { actor: auth.by });
      await members.setNickname(email, nickname);
      try {
        const { account, token } = await createAiAccount(kv, {
          email,
          nickname,
          role,
          code: member.code,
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
        // 先让已发出的 session 全部失效（版本号 +1），再换 token
        const current = await getAiAccount(kv, email);
        if (current) {
          if (!(await members.get(email))) return json({ success: false, error: 'AI 账号不在成员库里' }, 409, headers);
          await members.setRole(email, current.role, { actor: auth.by });
        }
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
      if (!(await getAiAccount(kv, email))) return json({ success: false, error: 'AI 账号不存在' }, 404, headers);
      await members.remove(email, auth.by); // 已发出的 session 立刻失效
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

    return new Response(JSON.stringify({ success: false, error: '不支持的 action（可选：create/rotate/revoke/verify/login）' }), { status: 400, headers });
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
