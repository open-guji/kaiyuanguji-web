'use client';

import { useCallback, useEffect, useState } from 'react';
import { hasLoginHint, setLoginHint } from '@/lib/member-hint';

export interface MemberInfo { email: string; role: string; joinedAt?: number; nickname?: string; code?: string }
export type MemberState = { status: 'loading' } | { status: 'anon' } | { status: 'member'; member: MemberInfo };

let cache: MemberState | null = null;
/** cache 是真查过 /api/auth/me 的结果（false＝没有登录提示、没查就当匿名） */
let cacheVerified = false;
const listeners = new Set<(s: MemberState) => void>();
let inflight: Promise<void> | null = null;

/** 仅测试用：清掉缓存。 */
export function __resetMemberCache() { cache = null; cacheVerified = false; inflight = null; setLoginHint(false); }

function publish(s: MemberState, verified = true) {
  cache = s;
  cacheVerified = verified;
  listeners.forEach((fn) => fn(s));
}

function load(verify: boolean): Promise<void> {
  if (typeof fetch === 'undefined') { publish({ status: 'anon' }, false); return Promise.resolve(); }
  // 没有登录提示、也不要求核实：当匿名，不打 /api/auth/me（边缘函数，匿名读者每页一次纯属浪费），见 member-hint.ts
  if (!verify && !hasLoginHint()) { publish({ status: 'anon' }, false); return Promise.resolve(); }
  inflight ??= fetch('/api/auth/me', { cache: 'no-store', credentials: 'include' })
    .then(async (r) => {
      const j = await r.json().catch(() => null);
      if (r.status === 200 && j?.success && j.email) {
        setLoginHint(true);
        publish({ status: 'member', member: { email: j.email, role: j.role, joinedAt: j.joinedAt, nickname: j.nickname || undefined, code: j.code || undefined } });
      } else {
        if (r.status === 401) setLoginHint(false);
        publish({ status: 'anon' });
      }
    })
    .catch(() => publish({ status: 'anon' }))
    .finally(() => { inflight = null; });
  return inflight;
}

/**
 * 当前登录身份（顶栏、用户页共用，同一页面只请求一次 /api/auth/me）。
 * 默认只在有登录提示（kyg_in）时才查；要看会员身份的页面传 `{ verify: true }`，没有提示也查一次。
 */
export function useMember(opts: { verify?: boolean } = {}) {
  const verify = Boolean(opts.verify);
  const [state, setState] = useState<MemberState>(cache ?? { status: 'loading' });
  useEffect(() => {
    listeners.add(setState);
    if (cache && (cacheVerified || !verify)) setState(cache); else void load(verify);
    return () => { listeners.delete(setState); };
  }, [verify]);
  /** 强制向服务端核实一次（顶栏「登录」按钮点开前用：老成员没有登录提示，也能在这里恢复）。 */
  const recheck = useCallback(() => load(true), []);
  const logout = useCallback(async () => {
    try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }); } catch { /* 清不掉就让它过期 */ }
    setLoginHint(false);
    publish({ status: 'anon' });
  }, []);
  /** 设置或清除昵称（空串＝清除）。成功返回 { ok: true }，失败带服务端给的原因。 */
  const setNickname = useCallback(async (nickname: string): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const r = await fetch('/api/auth/nickname', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname }) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.success) return { ok: false, error: (j && j.error) || '保存失败' };
      if (cache && cache.status === 'member') publish({ status: 'member', member: { ...cache.member, nickname: j.nickname || undefined } });
      return { ok: true };
    } catch { return { ok: false, error: '网络不通，请稍后再试' }; }
  }, []);
  return { state, logout, setNickname, recheck };
}
