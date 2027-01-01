/**
 * @jest-environment node
 *
 * AI 账号（古籍小助手）固定 token 的生成、哈希存储、轮换、吊销、验证，
 * 以及通过 `Cookie: session=ogai_...` / `Authorization: Bearer ogai_...`
 * 接入 checkMemberCookie、memberFromRequest、/api/auth/me、/api/cellreview 和 /api/auth/ai-account。
 */
import { installFakeInbox } from '../__fixtures__/fakeInbox';

const g = globalThis as unknown as Record<string, unknown>;
const inbox = installFakeInbox(g);
const ADMIN_TOKEN = 'test-auth-admin-token';

function createMemKv() {
  const map = new Map<string, string>();
  return {
    map,
    async get(k: string, type?: string) {
      const v = map.get(k);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k: string, v: string) {
      map.set(k, v);
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let aiTok: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let aiApi: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fb: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let me: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cr: any;

let kv = createMemKv();

beforeAll(async () => {
  aiTok = await import('../../../../edge-functions/api/auth/ai-token.js');
  aiApi = await import('../../../../edge-functions/api/auth/ai-account.js');
  fb = await import('../../../../edge-functions/api/feedback.js');
  me = await import('../../../../edge-functions/api/auth/me.js');
  cr = await import('../../../../edge-functions/api/cellreview.js');
});

beforeEach(() => {
  inbox.reset();
  inbox.install();
  cr.resetMemRateLimit();
  kv = createMemKv();
  g.AI_TOKEN_STORE = kv;
  g.AUTH_ADMIN_TOKEN = ADMIN_TOKEN;
  delete g.AI_ASSISTANT_TOKEN;
  delete g.AI_ASSISTANT_CODE;
});

afterAll(() => {
  delete g.AI_TOKEN_STORE;
  delete g.AUTH_ADMIN_TOKEN;
  delete g.AI_ASSISTANT_TOKEN;
  delete g.AI_ASSISTANT_CODE;
  inbox.restore();
});

const adminHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' };

describe('ai-token 存储与验证', () => {
  it('创建古籍小助手账号：生成合法 8 位会员号、reviewer 权限、ogai_ 固定 token，且存储层不保存明文', async () => {
    const { account, token } = await aiTok.createAiAccount(kv);
    expect(account.nickname).toBe('古籍小助手');
    expect(account.role).toBe('reviewer');
    expect(account.isBot).toBe(true);
    expect(account.status).toBe('active');
    expect(fb.normalizeMemberCode(account.code)).toBe(account.code);
    expect(aiTok.isAiTokenFormat(token)).toBe(true);

    // 确保 KV 里没有任何值包含明文 token
    for (const [k, v] of kv.map.entries()) {
      expect(k).not.toContain(token);
      expect(v).not.toContain(token);
    }

    const verified = await aiTok.verifyAiToken(kv, token);
    expect(verified).toMatchObject({
      code: account.code,
      nickname: '古籍小助手',
      role: 'reviewer',
      isBot: true,
      authType: 'ai_token',
    });
  });

  it('重复创建默认拒绝（ALREADY_EXISTS）', async () => {
    await aiTok.createAiAccount(kv);
    await expect(aiTok.createAiAccount(kv)).rejects.toThrow('AI 账号已存在');
  });

  it('轮换 token：保留会员号，旧 token 立刻失效，新 token 可用', async () => {
    const first = await aiTok.createAiAccount(kv);
    const second = await aiTok.rotateAiToken(kv);
    expect(second.account.code).toBe(first.account.code);
    expect(second.token).not.toBe(first.token);
    expect(await aiTok.verifyAiToken(kv, first.token)).toBeNull();
    const verified = await aiTok.verifyAiToken(kv, second.token);
    expect(verified.code).toBe(first.account.code);
  });

  it('吊销 token：立刻失效', async () => {
    const { token } = await aiTok.createAiAccount(kv);
    expect(await aiTok.verifyAiToken(kv, token)).not.toBeNull();
    await aiTok.revokeAiToken(kv);
    expect(await aiTok.verifyAiToken(kv, token)).toBeNull();
  });

  it('支持环境变量直通验证（AI_ASSISTANT_TOKEN + AI_ASSISTANT_CODE）', async () => {
    const code = aiTok.generateMemberCode();
    const token = aiTok.generateAiToken();
    const ctx = { env: { AI_ASSISTANT_TOKEN: token, AI_ASSISTANT_CODE: code } };
    const verified = await aiTok.verifyAiToken(null, token, ctx);
    expect(verified).toMatchObject({ code, nickname: '古籍小助手', role: 'reviewer', isBot: true, authType: 'ai_token' });
    expect(await aiTok.verifyAiToken(null, aiTok.generateAiToken(), ctx)).toBeNull();
  });
});

describe('审阅 API 与 /api/auth/me 鉴权接入', () => {
  it('Cookie: session=ogai_... 和 Authorization: Bearer ogai_... 均可通过鉴权并区分角色', async () => {
    const { account, token } = await aiTok.createAiAccount(kv);
    const ctx = { env: { AI_TOKEN_STORE: kv } };

    const cookieReq = new Request('https://x/api/auth/me', { headers: { Cookie: `session=${token}` } });
    const bearerReq = new Request('https://x/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });

    expect(await fb.checkMemberCookie(cookieReq, ctx, ['reviewer', 'editor', 'admin'])).toMatchObject({ code: account.code, role: 'reviewer' });
    expect(await fb.checkMemberCookie(cookieReq, ctx, ['admin'])).toBeNull();
    expect(await fb.memberFromRequest(bearerReq, ctx)).toMatchObject({
      id: account.code,
      nickname: '古籍小助手',
      role: 'reviewer',
      isBot: true,
      authType: 'ai_token',
    });

    const meRes = await me.onRequestGet({ request: cookieReq, env: { AI_TOKEN_STORE: kv } });
    expect(meRes.status).toBe(200);
    const meData = await meRes.json();
    expect(meData).toMatchObject({
      success: true,
      code: fb.formatMemberCode(account.code),
      nickname: '古籍小助手',
      role: 'reviewer',
      isBot: true,
      authType: 'ai_token',
    });
    expect(meData.caps).toContain('review.submit');
  });

  it('POST /api/cellreview 带 session=ogai_... 时记录 AI 会员号和 reviewer 角色', async () => {
    const { account, token } = await aiTok.createAiAccount(kv);
    const request = new Request('https://x/api/cellreview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `session=${token}` },
      body: JSON.stringify({
        book: 'd59f2870u874',
        vol: 'vol01',
        a: '12:3:7',
        item: 'pi_0123456789ab',
        aid: 'aid_abcdefgh1234',
        shown: '於',
        choice: 'char',
        char: '于',
      }),
    });
    (request as unknown as { eo: unknown }).eo = { clientIp: '1.2.3.4' };

    const res = await cr.onRequestPost({ request, env: { AI_TOKEN_STORE: kv } });
    expect(res.status).toBe(200);
    const votes = [...inbox.store.entries()].filter(([k]) => k.startsWith('cr:'));
    expect(votes).toHaveLength(1);
    expect(votes[0][0].endsWith(`:${account.code}`)).toBe(true);
    expect(JSON.parse(votes[0][1]).role).toBe('reviewer');
  });
});

describe('aiTokenKv：验令牌用的只读 KV', () => {
  // 走真正的存储路径（D1 收件箱，不用 AI_TOKEN_STORE 替身）：管理接口用 getKV 写，验证用 aiTokenKv 读，两边必须是同一份
  it('getKV 写进去的令牌，/api/auth/me 读得到；轮换后旧的立刻失效', async () => {
    delete g.AI_TOKEN_STORE;
    const store = fb.getKV({ env: {} });
    const { token } = await aiTok.createAiAccount(store);
    const ask = (t: string) => me.onRequestGet({ request: new Request('https://x/api/auth/me', { headers: { cookie: `session=${t}` } }), env: {} });
    expect((await ask(token)).status).toBe(200);
    const { token: next } = await aiTok.rotateAiToken(store);
    expect((await ask(token)).status).toBe(401);
    expect((await ask(next)).status).toBe(200);
  });

  it('和 getKV 一样：过期的键、没有的键都返回 null', async () => {
    delete g.AI_TOKEN_STORE;
    const store = fb.getKV({ env: {} });
    await store.put('ai_token:old', '{"a":1}', { expirationTtl: -1 });
    await store.put('ai_token:ok', '{"a":1}');
    const light = fb.aiTokenKv({ env: {} });
    expect(await light.get('ai_token:old', 'json')).toBeNull();
    expect(await light.get('ai_token:none', 'json')).toBeNull();
    expect(await light.get('ai_token:ok', 'json')).toEqual({ a: 1 });
    expect(await light.get('ai_token:ok')).toBe('{"a":1}');
  });
});

describe('/api/auth/ai-account 管理接口', () => {
  it('未授权返回 401；创建→查询(无明文)→验证→轮换→吊销全流程', async () => {
    const unauth = await aiApi.onRequestGet({ request: new Request('https://x/api/auth/ai-account') });
    expect(unauth.status).toBe(401);

    const createRes = await aiApi.onRequestPost({
      request: new Request('https://x/api/auth/ai-account', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'create' }),
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.account.nickname).toBe('古籍小助手');
    expect(created.account.role).toBe('reviewer');
    expect(created.token).toMatch(/^ogai_/);

    // 重复创建回 409
    const dupRes = await aiApi.onRequestPost({
      request: new Request('https://x/api/auth/ai-account', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'create' }),
      }),
    });
    expect(dupRes.status).toBe(409);

    // GET 查询不暴露明文 token
    const getRes = await aiApi.onRequestGet({
      request: new Request('https://x/api/auth/ai-account', { headers: adminHeaders }),
    });
    expect(getRes.status).toBe(200);
    const got = await getRes.json();
    expect(got.token).toBeUndefined();
    expect(got.account.code).toBe(created.account.code);
    expect(got.account.tokenHashPrefix).toHaveLength(8);

    // verify 有效 token
    const verifyOk = await aiApi.onRequestPost({
      request: new Request('https://x/api/auth/ai-account', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'verify', token: created.token }),
      }),
    });
    expect(verifyOk.status).toBe(200);
    expect((await verifyOk.json()).valid).toBe(true);

    // rotate 轮换
    const rotRes = await aiApi.onRequestPost({
      request: new Request('https://x/api/auth/ai-account', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'rotate' }),
      }),
    });
    expect(rotRes.status).toBe(200);
    const rotated = await rotRes.json();
    expect(rotated.account.code).toBe(created.account.code);
    expect(rotated.token).not.toBe(created.token);

    // revoke 吊销后 verify 返回 401
    const revRes = await aiApi.onRequestPost({
      request: new Request('https://x/api/auth/ai-account', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'revoke' }),
      }),
    });
    expect(revRes.status).toBe(200);
    const verifyRevoked = await aiApi.onRequestPost({
      request: new Request('https://x/api/auth/ai-account', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'verify', token: rotated.token }),
      }),
    });
    expect(verifyRevoked.status).toBe(401);
  });
});
