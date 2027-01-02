/**
 * @jest-environment node
 *
 * AI 账号（古籍小助手）固定 token 的生成、哈希存储、轮换、吊销、验证，
 * 以及 /api/auth/ai-account 用它换一张普通 session（action=login）；别的接口不认固定 token。
 */
import { installFakeInbox } from '../__fixtures__/fakeInbox';
import { membersOver } from '../__fixtures__/fakeMembers';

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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let members: any;
/** 真的成员库新建成员时发会员号，共用替身不发，这里补上 */
function makeMembers() {
  const mem = createMemKv();
  const base = membersOver(mem);
  return {
    ...base,
    async setRole(email: string, role: string, opts: { actor: string; keepVersion?: boolean }) {
      const r = await base.setRole(email, role, opts);
      if (!r.member.code) { r.member.code = aiTok.generateMemberCode(); await mem.put(`member:${email}`, JSON.stringify(r.member)); }
      return r;
    },
  };
}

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
  g.AUTH_JWT_SECRET = 'test-jwt-secret';
  members = makeMembers();
  g.MEMBERS_STORE = members;
  delete g.AI_ASSISTANT_TOKEN;
  delete g.AI_ASSISTANT_CODE;
});

afterAll(() => {
  delete g.AI_TOKEN_STORE;
  delete g.AUTH_ADMIN_TOKEN;
  delete g.AUTH_JWT_SECRET;
  delete g.MEMBERS_STORE;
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

describe('固定 token 换普通登录', () => {
  const post = (body: unknown, headers: Record<string, string> = adminHeaders) => aiApi.onRequestPost({
    request: new Request('https://x/api/auth/ai-account', { method: 'POST', headers, body: JSON.stringify(body) }), env: {},
  });
  const login = (token: string) => post({ action: 'login' }, { Authorization: `Bearer ${token}` });
  const ask = (session: string) => me.onRequestGet({ request: new Request('https://x/api/auth/me', { headers: { cookie: `session=${session}` } }), env: {} });
  const create = async () => (await post({ action: 'create' })).json();

  it('换来的 session 在 me 和写审阅接口都按普通成员处理，会员号一致', async () => {
    const { token, account } = await create();
    const res = await login(token);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/^session=.+HttpOnly/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { session, code } = await res.json();
    expect(code).toBe(account.id);

    const who = await (await ask(session)).json();
    expect(who).toMatchObject({ success: true, role: 'reviewer', nickname: '古籍小助手', code: account.code });

    const request = new Request('https://x/api/cellreview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `session=${session}` },
      body: JSON.stringify({ book: 'd59f2870u874', vol: 'vol01', a: '12:3:7', item: 'pi_0123456789ab', aid: 'aid_abcdefgh1234', shown: '於', choice: 'char', char: '于' }),
    });
    (request as unknown as { eo: unknown }).eo = { clientIp: '1.2.3.4' };
    expect((await cr.onRequestPost({ request, env: {} })).status).toBe(200);
    const votes = [...inbox.store.entries()].filter(([k]) => k.startsWith('cr:'));
    expect(votes).toHaveLength(1);
    expect(votes[0][0].endsWith(`:${code}`)).toBe(true);
    expect(JSON.parse(votes[0][1]).role).toBe('reviewer');
  });

  it('固定 token 直接拿去调别的接口不认', async () => {
    const { token } = await create();
    expect((await ask(token)).status).toBe(401);
    const bearer = new Request('https://x/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    expect((await me.onRequestGet({ request: bearer, env: {} })).status).toBe(401);
    expect(await fb.checkMemberCookie(bearer, { env: {} })).toBeNull();
  });

  it('没有 token、错的 token 都换不到', async () => {
    await create();
    expect((await post({ action: 'login' }, {})).status).toBe(401);
    expect((await login(aiTok.generateAiToken())).status).toBe(401);
    expect((await login(ADMIN_TOKEN)).status).toBe(401);
  });

  it('轮换：旧 token 和旧 session 都失效，新 token 能换；吊销后全部失效', async () => {
    const { token } = await create();
    const old = (await (await login(token)).json()).session;
    const { token: next } = await (await post({ action: 'rotate' })).json();
    expect((await ask(old)).status).toBe(401);
    expect((await login(token)).status).toBe(401);
    const fresh = (await (await login(next)).json()).session;
    expect((await ask(fresh)).status).toBe(200);
    expect((await post({ action: 'revoke' })).status).toBe(200);
    expect((await ask(fresh)).status).toBe(401);
    expect((await login(next)).status).toBe(401);
  });

  it('成员库没有它、会员号对不上、角色是 admin，都不发登录', async () => {
    const { token } = await aiTok.createAiAccount(kv);
    expect((await login(token)).status).toBe(403);
    await members.setRole(aiTok.AI_ASSISTANT_EMAIL, 'reviewer', { actor: 't' });
    expect((await login(token)).status).toBe(403); // 号不同
    const { token: t2 } = await aiTok.rotateAiToken(kv);
    const rec = await members.get(aiTok.AI_ASSISTANT_EMAIL);
    await aiTok.createAiAccount(kv, { code: rec.code, token: t2, allowOverwrite: true });
    expect((await login(t2)).status).toBe(200);
    await members.setRole(aiTok.AI_ASSISTANT_EMAIL, 'admin', { actor: 't' });
    expect((await login(t2)).status).toBe(403);
  });

  it('不接管成员库里已有的邮箱；token 格式不对时不留下半个账号', async () => {
    await members.setRole('real@example.com', 'editor', { actor: 't' });
    expect((await post({ action: 'create', email: 'real@example.com' })).status).toBe(409);
    expect((await members.get('real@example.com')).role).toBe('editor');
    expect((await post({ action: 'create', token: 'bad' })).status).toBe(400);
    expect(await members.get(aiTok.AI_ASSISTANT_EMAIL)).toBeNull();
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
