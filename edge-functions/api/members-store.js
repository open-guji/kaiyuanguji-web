// 成员库读写（12-13 起，成员搬出中心库 web_inbox，进认证库 openguji-auth 的 member 表；经 Worker /v1/members，令牌同收件箱）。
// 设计见项目文件 web/成员独立数据库与备份-设计.md；Worker 侧 worker/src/members.ts。
// 返回的成员记录沿用旧 KV 记录的形状（role、tokenVersion、verified、code、nickname、uid、joinedAt、invitedBy；被移除的带 _deleted:true），
// 所以调用方的判断（`m._deleted`、`tokenVersion`）不用改。tokenVersion、会员号、移除标记都由 Worker 维护，边缘不再「读旧记录整条覆盖」。
import { inboxBaseToken } from './feedback.js';

const toRecord = (r) => {
  if (!r || typeof r !== 'object') return null;
  return {
    role: r.role,
    tokenVersion: r.token_version,
    verified: !!r.verified,
    code: r.code,
    ...(r.nickname ? { nickname: r.nickname } : {}),
    ...(r.uid_alias ? { uid: r.uid_alias } : {}),
    joinedAt: r.joined_at,
    ...(r.invited_by ? { invitedBy: r.invited_by } : {}),
    updatedAt: r.updated_at,
    ...(r.removed_at ? { _deleted: true, deletedAt: r.removed_at, ...(r.removed_by ? { deletedBy: r.removed_by } : {}) } : {}),
  };
};

/** 单测替身：context.env.MEMBERS_STORE（或全局 MEMBERS_STORE），形状同下面返回的对象。 */
export function memberStore(context) {
  const fake = (context && context.env && context.env.MEMBERS_STORE) || globalThis.MEMBERS_STORE;
  if (fake) return fake;
  const { base, token } = inboxBaseToken(context);
  if (!token) return null;
  const call = async (method, qs, body) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(`${base}/v1/members${qs}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: ctl.signal,
      });
      if (res.status === 404) return { status: 404, data: null };
      if (!res.ok) throw new Error(`成员库 HTTP ${res.status}`);
      return { status: res.status, data: await res.json() };
    } finally { clearTimeout(timer); }
  };
  return {
    /** 成员记录；没有这个人返回 null（被移除的有记录，带 _deleted）。库不可达抛错。 */
    async get(email) {
      const r = await call('GET', `?${new URLSearchParams({ email })}`);
      return r.data ? toRecord(r.data.member) : null;
    },
    async setNickname(email, nickname) {
      const r = await call('POST', '', { op: 'set_nickname', email, nickname });
      return r.data ? toRecord(r.data.member) : null;
    },
    /** 改角色；没有这个人则新建。keepVersion＝升级／同级时不踢旧会话（Worker 另核已验证、未移除）。 */
    async setRole(email, role, { actor, keepVersion = false }) {
      const r = await call('POST', '', { op: 'set_role', email, role, actor, keep_version: keepVersion });
      return { action: r.data.action, member: toRecord(r.data.member) };
    },
    async remove(email, actor) {
      const r = await call('POST', '', { op: 'remove', email, actor });
      return r.status === 404 ? null : { action: 'removed' };
    },
  };
}
