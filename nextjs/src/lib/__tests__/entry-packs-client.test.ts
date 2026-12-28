/**
 * @jest-environment jsdom
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { createPacksClient } from '../entry-packs-client';

const BASE = 'https://packs.example.com';
const ID = 'd59f20aowb9c';
type Routes = Record<string, unknown | number | 'THROW'>;

function mock(routes: Routes) {
    const calls: string[] = [];
    const fn = jest.fn(async (url: string) => {
        calls.push(url);
        const v = routes[url];
        if (v === 'THROW') throw new Error('network down');
        if (v === undefined) return { ok: false, status: 404, json: async () => ({}) } as Response;
        if (typeof v === 'number') return { ok: v < 400, status: v, json: async () => ({}) } as Response;
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(v)) } as Response;
    });
    return { fn, calls };
}
const routes = (): Routes => ({
    [`${BASE}/packs-root.json`]: { root: 'r', shardKeyLength: 2 },
    [`${BASE}/m/9c.json`]: { [ID]: 'P1' },
    [`${BASE}/pk/P1.json`]: { [ID]: { id: ID, title: '史記' } },
});

describe('createPacksClient', () => {
    beforeEach(() => { jest.useRealTimers(); });

    it('指针 → 分片 → 包，三次请求取到；同一个包里的第二次不再请求', async () => {
        const r = routes();
        (r[`${BASE}/m/9c.json`] as Record<string, string>)['d59f20aowc9c'] = 'P1';
        (r[`${BASE}/pk/P1.json`] as Record<string, unknown>)['d59f20aowc9c'] = { id: 'd59f20aowc9c' };
        const { fn, calls } = mock(r);
        const c = createPacksClient({ base: `${BASE}/`, fetch: fn as never });
        expect((await c.get(ID))?.title).toBe('史記');
        expect(calls).toHaveLength(3);
        expect((await c.get('d59f20aowc9c'))?.id).toBe('d59f20aowc9c');
        expect(calls).toHaveLength(3);
    });

    it('分片里没有这个 id：返回 null（不抛错）', async () => {
        const { fn } = mock(routes());
        const c = createPacksClient({ base: BASE, fetch: fn as never });
        expect(await c.get('zzzzzzzzzzzz9c')).toBeNull();
    });

    it('404、网络错：抛错，由调用方回到原路径；失败不留缓存，下次重试', async () => {
        const r = routes();
        r[`${BASE}/pk/P1.json`] = 404;
        const m = mock(r);
        const c = createPacksClient({ base: BASE, fetch: m.fn as never });
        await expect(c.get(ID)).rejects.toThrow();
        r[`${BASE}/pk/P1.json`] = { [ID]: { id: ID, title: '史記' } };
        expect((await c.get(ID))?.title).toBe('史記');
    });

    it('指针与分片过了 ttl 重新取', async () => {
        let t = 0;
        const { fn, calls } = mock(routes());
        const c = createPacksClient({ base: BASE, fetch: fn as never, ttlMs: 1000, now: () => t });
        await c.get(ID);
        t = 500;
        await c.get(ID);
        expect(calls.filter((u) => u.endsWith('packs-root.json'))).toHaveLength(1);
        t = 2000;
        await c.get(ID);
        expect(calls.filter((u) => u.endsWith('packs-root.json'))).toHaveLength(2);
        expect(calls.filter((u) => u.includes('/pk/'))).toHaveLength(1);
    });
});

describe('preferPacks / fetchEntryFromPacks 没设基址', () => {
    it('恒为 false／undefined，不发请求', async () => {
        jest.resetModules();
        delete process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE;
        const f = jest.fn();
        const old = globalThis.fetch;
        globalThis.fetch = f as unknown as typeof fetch;
        const m = await import('../entry-packs-client');
        expect(m.preferPacks()).toBe(false);
        expect(await m.fetchEntryFromPacks(ID)).toBeUndefined();
        expect(f).not.toHaveBeenCalled();
        globalThis.fetch = old;
    });
});
