/** @jest-environment node */
import { ratePass, claimJti, opsMethods } from '../../../../edge-functions/api/ops-store.js';

const memKv = () => {
  const m = new Map<string, string>();
  return { get: async (k: string, t?: string) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)!) : m.get(k)) : null), put: async (k: string, v: string) => { m.set(k, v); } };
};

describe('ratePass（内存 KV 替身口径）', () => {
  it('窗口内满额后拒绝并给 retryAfter，窗口过后重开', async () => {
    const kv = memKv();
    const o = { limit: 2, windowS: 60 };
    expect((await ratePass(kv, 'k', o, 1000)).ok).toBe(true);
    expect((await ratePass(kv, 'k', o, 1001)).ok).toBe(true);
    const r = await ratePass(kv, 'k', o, 1002);
    expect(r).toEqual({ ok: false, retryAfter: 58 });
    expect((await ratePass(kv, 'k', o, 1061)).ok).toBe(true);
  });
  it('cost 一次记多笔', async () => {
    expect((await ratePass(memKv(), 'k', { limit: 3, windowS: 60, cost: 4 }, 1000)).ok).toBe(false);
  });
});

describe('走 Worker 的口径', () => {
  it('kv.rate 返回 allowed=false 就拒绝，cost 按笔数调用', async () => {
    const calls: number[] = [];
    const kv = { rate: async () => { calls.push(1); return { allowed: calls.length < 2, count: calls.length, start: 1000 }; } };
    const r = await ratePass(kv, 'k', { limit: 3, windowS: 60, cost: 3 }, 1010);
    expect(r).toEqual({ ok: false, retryAfter: 50 });
    expect(calls.length).toBe(2);
  });
  it('claimJti：替身与 Worker 两路，重放返回 false', async () => {
    const kv = memKv();
    expect(await claimJti(kv, 'abc12345', 120)).toBe(true);
    expect(await claimJti(kv, 'abc12345', 120)).toBe(false);
    const seen = new Set<string>();
    const fetchImpl = async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      const first = !seen.has(b.jti); seen.add(b.jti);
      return { ok: true, json: async () => ({ first }) };
    };
    const m = opsMethods({ base: 'http://x', token: 't', fetchImpl: fetchImpl as any });
    expect(await claimJti(m, 'zzzz1234', 120)).toBe(true);
    expect(await claimJti(m, 'zzzz1234', 120)).toBe(false);
  });
});
