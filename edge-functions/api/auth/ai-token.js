// AI 账号（古籍小助手）固定 Token 存储、签发、轮换、吊销与验证模块。
// 设计原则：
//   1. 纯 Web Crypto 实现（兼容 EdgeOne Pages Functions 与 Node.js）。
//   2. 不依赖 feedback.js，避免循环引用。
//   3. 存储层只保存 token 的 SHA-256 哈希，明文 token 仅在创建／轮换响应中返回一次。
//   4. 固定 token 统一使用 `ogai_` 前缀，与 JWT session cookie、管理员 token 明确区分。
//   5. 会员号（code）沿用整站 8 位 Crockford Base32 + 奇数权重校验位规范。

export const AI_ASSISTANT_EMAIL = 'ai-assistant@system.local';
export const AI_ASSISTANT_NAME = '古籍小助手';
export const AI_ASSISTANT_ROLE = 'reviewer';
export const AI_TOKEN_PREFIX = 'ogai_';

const AI_ACCOUNT_KEY_PREFIX = 'ai_account:';
const AI_TOKEN_KEY_PREFIX = 'ai_token:';
const TOKEN_BYTES = 32;
// ogai_ + 43 字符 base64url（32 字节）
const AI_TOKEN_RE = /^ogai_[A-Za-z0-9_-]{32,128}$/;

const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_WEIGHTS = [1, 3, 5, 7, 9, 11, 13];

function codeCheckChar(body) {
  let sum = 0;
  for (let i = 0; i < 7; i += 1) sum += CODE_WEIGHTS[i] * CODE_ALPHABET.indexOf(body[i]);
  return CODE_ALPHABET[sum % 32];
}

/** 校验并归一 8 位会员号；不合法返回 null。 */
export function normalizeAiMemberCode(input) {
  if (typeof input !== 'string') return null;
  const c = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(c)) return null;
  return codeCheckChar(c.slice(0, 7)) === c[7] ? c : null;
}

/** 格式化 8 位会员号用于展示（XXXX-XXXX）。 */
export function formatAiMemberCode(c) {
  return typeof c === 'string' && c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : '';
}

/** 使用安全随机数生成合法的 8 位会员号（7 位随机 + 1 位校验）。 */
export function generateMemberCode() {
  const bytes = new Uint8Array(7);
  crypto.getRandomValues(bytes);
  let body = '';
  for (let i = 0; i < 7; i += 1) {
    body += CODE_ALPHABET[bytes[i] % 32];
  }
  return body + codeCheckChar(body);
}

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** 生成带 `ogai_` 前缀的高熵固定 token（256-bit 随机）。 */
export function generateAiToken() {
  const bytes = new Uint8Array(TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return `${AI_TOKEN_PREFIX}${bytesToBase64Url(bytes)}`;
}

/** 校验 token 格式是否符合 AI 固定 token 规范。 */
export function isAiTokenFormat(token) {
  return typeof token === 'string' && AI_TOKEN_RE.test(token);
}

/** 定长字符串比较。 */
export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 计算 token 的 SHA-256 十六进制哈希（存储与比对只用哈希）。 */
export async function hashAiToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function getCookie(request, name) {
  const c = request.headers.get('cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

function envVar(context, name) {
  if (context && context.env && context.env[name]) return String(context.env[name]);
  try {
    return (typeof globalThis[name] !== 'undefined' && globalThis[name]) ? String(globalThis[name]) : '';
  } catch {
    return '';
  }
}

/**
 * 从请求中提取 AI 固定 token（只识别 `ogai_` 前缀，避免误碰 JWT 或管理员 token）：
 *   1. Authorization: Bearer ogai_...
 *   2. Cookie: session=ogai_...
 */
export function extractAiToken(request) {
  if (!request || !request.headers) return null;
  const auth = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (auth && auth.startsWith(AI_TOKEN_PREFIX)) return auth;
  const cookieToken = getCookie(request, 'session');
  if (cookieToken && cookieToken.startsWith(AI_TOKEN_PREFIX)) return cookieToken;
  return null;
}

/** 解析 AI token 存储实例：优先单测替身 context.env.AI_TOKEN_STORE / globalThis.AI_TOKEN_STORE，否则用传入的 fallbackKv。 */
export function resolveAiTokenStore(context, fallbackKv) {
  const fake = (context && context.env && context.env.AI_TOKEN_STORE) || globalThis.AI_TOKEN_STORE;
  if (fake) return fake;
  return fallbackKv || null;
}

const accountKey = (email) => `${AI_ACCOUNT_KEY_PREFIX}${String(email || AI_ASSISTANT_EMAIL).trim().toLowerCase()}`;
const tokenKey = (tokenHash) => `${AI_TOKEN_KEY_PREFIX}${tokenHash}`;

/** 安全视图：剔除任何敏感信息，仅保留 tokenHash 前 8 位用于排障识别。 */
export function toPublicAiAccount(record) {
  if (!record || typeof record !== 'object') return null;
  const code = normalizeAiMemberCode(record.code);
  return {
    email: record.email,
    code: code ? formatAiMemberCode(code) : null,
    id: code,
    nickname: record.nickname || AI_ASSISTANT_NAME,
    role: record.role || AI_ASSISTANT_ROLE,
    isBot: true,
    status: record.status || 'active',
    tokenHashPrefix: typeof record.tokenHash === 'string' ? record.tokenHash.slice(0, 8) : null,
    createdAt: record.createdAt || null,
    updatedAt: record.updatedAt || null,
    ...(record.revokedAt ? { revokedAt: record.revokedAt } : {}),
  };
}

/**
 * 读取 AI 账号元数据（不含明文 token）。
 */
export async function getAiAccount(kv, email = AI_ASSISTANT_EMAIL) {
  if (!kv) return null;
  const rec = await kv.get(accountKey(email), 'json');
  return rec && typeof rec === 'object' ? rec : null;
}

/**
 * 创建并保存 AI 账号及其固定 token（仅保存 SHA-256 哈希）。
 * 若同一 email 已存在旧账号，调用方应使用 rotateAiToken 或显式传 allowOverwrite: true。
 * 返回 { account, token } —— token 为明文，仅此一次返回。
 */
export async function createAiAccount(kv, {
  email = AI_ASSISTANT_EMAIL,
  nickname = AI_ASSISTANT_NAME,
  role = AI_ASSISTANT_ROLE,
  code,
  token,
  now = Date.now(),
  allowOverwrite = false,
} = {}) {
  if (!kv) throw new Error('AI 账号存储未配置');
  const normEmail = String(email || '').trim().toLowerCase();
  if (!normEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
    throw new Error('AI 账号 email 格式不正确');
  }
  const existing = await getAiAccount(kv, normEmail);
  if (existing && !allowOverwrite) {
    const err = new Error('AI 账号已存在');
    err.code = 'ALREADY_EXISTS';
    throw err;
  }

  const finalCode = code ? normalizeAiMemberCode(code) : (existing ? normalizeAiMemberCode(existing.code) : generateMemberCode());
  if (!finalCode) throw new Error('会员号格式或校验位不正确');

  const finalToken = token ? String(token).trim() : generateAiToken();
  if (!isAiTokenFormat(finalToken)) {
    throw new Error(`token 格式不正确（须以 ${AI_TOKEN_PREFIX} 开头，后接 32-128 位 urlsafe 字符）`);
  }

  const finalNickname = String(nickname || AI_ASSISTANT_NAME).trim().slice(0, 20) || AI_ASSISTANT_NAME;
  const finalRole = String(role || AI_ASSISTANT_ROLE).trim();
  const tokenHash = await hashAiToken(finalToken);

  // 若覆盖已有账号且旧 token 哈希不同，先将旧 token 标记为 revoked
  if (existing && existing.tokenHash && existing.tokenHash !== tokenHash) {
    const oldTokenRec = await kv.get(tokenKey(existing.tokenHash), 'json');
    if (oldTokenRec && typeof oldTokenRec === 'object') {
      await kv.put(tokenKey(existing.tokenHash), JSON.stringify({
        ...oldTokenRec,
        status: 'revoked',
        revokedAt: now,
        updatedAt: now,
      }));
    }
  }

  const createdAt = existing && existing.createdAt ? existing.createdAt : now;
  const account = {
    email: normEmail,
    code: finalCode,
    nickname: finalNickname,
    role: finalRole,
    isBot: true,
    status: 'active',
    tokenHash,
    tokenVersion: 1,
    createdAt,
    updatedAt: now,
  };
  const tokenRecord = {
    email: normEmail,
    code: finalCode,
    nickname: finalNickname,
    role: finalRole,
    isBot: true,
    status: 'active',
    tokenHash,
    createdAt: now,
    updatedAt: now,
  };

  await kv.put(tokenKey(tokenHash), JSON.stringify(tokenRecord));
  await kv.put(accountKey(normEmail), JSON.stringify(account));

  return { account, token: finalToken };
}

/**
 * 轮换 AI 账号的固定 token：保留原会员号 code、名字和角色，吊销旧 token，签发新 token。
 */
export async function rotateAiToken(kv, {
  email = AI_ASSISTANT_EMAIL,
  token,
  now = Date.now(),
} = {}) {
  if (!kv) throw new Error('AI 账号存储未配置');
  const normEmail = String(email || '').trim().toLowerCase();
  const existing = await getAiAccount(kv, normEmail);
  if (!existing) {
    const err = new Error('AI 账号不存在');
    err.code = 'NOT_FOUND';
    throw err;
  }
  return createAiAccount(kv, {
    email: normEmail,
    nickname: existing.nickname || AI_ASSISTANT_NAME,
    role: existing.role || AI_ASSISTANT_ROLE,
    code: existing.code,
    token,
    now,
    allowOverwrite: true,
  });
}

/**
 * 吊销 AI 账号的当前固定 token（立即生效，保留账号记录与会员号）。
 */
export async function revokeAiToken(kv, { email = AI_ASSISTANT_EMAIL, now = Date.now() } = {}) {
  if (!kv) throw new Error('AI 账号存储未配置');
  const normEmail = String(email || '').trim().toLowerCase();
  const existing = await getAiAccount(kv, normEmail);
  if (!existing) return null;

  if (existing.tokenHash) {
    const tokRec = await kv.get(tokenKey(existing.tokenHash), 'json');
    if (tokRec && typeof tokRec === 'object') {
      await kv.put(tokenKey(existing.tokenHash), JSON.stringify({
        ...tokRec,
        status: 'revoked',
        revokedAt: now,
        updatedAt: now,
      }));
    }
  }
  const updated = {
    ...existing,
    status: 'revoked',
    revokedAt: now,
    updatedAt: now,
  };
  await kv.put(accountKey(normEmail), JSON.stringify(updated));
  return updated;
}

/**
 * 验证固定 token（先查可选环境变量直通，再查存储层 SHA-256 哈希索引）。
 * 验证通过返回与 checkMemberCookie 兼容的成员对象；失败一律返回 null。
 */
export async function verifyAiToken(kv, token, context = null) {
  if (!isAiTokenFormat(token)) return null;
  const givenHash = await hashAiToken(token);

  // 可选环境变量直通（运维通过 secret 注入固定 token 与会员号时无需额外查库）
  const envToken = envVar(context, 'AI_ASSISTANT_TOKEN');
  if (envToken && isAiTokenFormat(envToken)) {
    const expectedHash = await hashAiToken(envToken);
    if (constantTimeEqual(givenHash, expectedHash)) {
      const envCode = normalizeAiMemberCode(envVar(context, 'AI_ASSISTANT_CODE'));
      if (envCode) {
        return {
          email: envVar(context, 'AI_ASSISTANT_EMAIL') || AI_ASSISTANT_EMAIL,
          code: envCode,
          role: envVar(context, 'AI_ASSISTANT_ROLE') || AI_ASSISTANT_ROLE,
          nickname: envVar(context, 'AI_ASSISTANT_NAME') || AI_ASSISTANT_NAME,
          tokenVersion: 1,
          verified: true,
          isBot: true,
          authType: 'ai_token',
        };
      }
    }
  }

  if (!kv) return null;
  let record = null;
  try {
    record = await kv.get(tokenKey(givenHash), 'json');
  } catch {
    return null;
  }
  if (!record || typeof record !== 'object') return null;
  if (record.status !== 'active') return null;
  if (!record.tokenHash || !constantTimeEqual(givenHash, String(record.tokenHash))) return null;
  const code = normalizeAiMemberCode(record.code);
  if (!code || !record.role) return null;

  return {
    email: record.email || AI_ASSISTANT_EMAIL,
    code,
    role: record.role,
    nickname: record.nickname || AI_ASSISTANT_NAME,
    tokenVersion: Number.isInteger(record.tokenVersion) ? record.tokenVersion : 1,
    verified: true,
    isBot: true,
    authType: 'ai_token',
    tokenHash: record.tokenHash,
  };
}
