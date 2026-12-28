/**
 * @jest-environment node
 *
 * 条目页 SSR 服务端取数（W2-1）单测：h1 四级取数、各种读不到时回退 current/、
 * 临时故障不被当成 404、指针缓存与刷新。
 */
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { createItemFetcher, defaultItemDataFallbackBase, defaultItemDataPacksBase, edgeFetcherOptions, isValidItemId } from '../item-data';

// 回退时的 console.warn 是给线上排查看的，单测里静音
beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); });
import { summarizeItem } from '../item-summary';
import { DATA_ORIGIN } from '@/lib/hosts';

const BASE = 'https://data.example.com/staging';
const ID = 'd59f20aowb9c'; // 史記，分片键 '9c'
const ENTRY = { id: ID, type: 'work', title: '史記', authors: [{ name: '司馬遷', role: '撰', dynasty: '西漢' }] };

type Routes = Record<string, unknown | number>;

/** 按「去掉查询串的 URL」路由；值为数字表示返回该 HTTP 状态，'THROW' 表示网络错 */
function mockFetch(routes: Routes) {
    const calls: string[] = [];
    const fn = jest.fn(async (url: string) => {
        calls.push(url);
        const key = url.split('?')[0];
        if (!(key in routes)) return { ok: false, status: 404, json: async () => ({}) } as Response;
        const v = routes[key];
        if (v === 'THROW') throw new Error('network down');
        if (typeof v === 'number') return { ok: v < 400, status: v, json: async () => ({}) } as Response;
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(v)) } as Response;
    });
    return { fn, calls };
}

function h1Routes(entryHash = 'e1111111'): Routes {
    return {
        [`${BASE}/h1/manifest-root.json`]: { version: 2, root: 'r1.json' },
        [`${BASE}/h1/roots/r1.json`]: { shardKeyLength: 2, shards: { '9c': 's9c00000' } },
        [`${BASE}/h1/manifest/9c.s9c00000.json`]: { [ID]: entryHash },
        [`${BASE}/h1/entry/${ID}.${entryHash}.json`]: ENTRY,
    };
}

const currentRoutes: Routes = {
    [`${BASE}/latest.json`]: { commitId: 'abc123' },
    [`${BASE}/current/entry/${ID}.json`]: { ...ENTRY, title: '史記（current）' },
};

function make(routes: Routes, now = () => 1_000_000) {
    const { fn, calls } = mockFetch(routes);
    const f = createItemFetcher({ base: `${BASE}/`, fetch: fn as never, now, retryDelayMs: 0 });
    return { f, fn, calls };
}

describe('isValidItemId', () => {
    it.each(['d59f20aowb9c', '988g3gl3if', 'hixhd2f8wamg'])('合法 id：%s', (id) => {
        expect(isValidItemId(id)).toBe(true);
    });
    it.each(['', 'bad..id', '../etc', 'ABC123def', 'a/b', 'x'.repeat(30)])('非法 id：%s', (id) => {
        expect(isValidItemId(id)).toBe(false);
    });
});

describe('createItemFetcher.getItem', () => {
    it('带 Accept-Encoding br：缓存层据此回源取预压缩版（docs/cos-precompress.md）', async () => {
        const { f, fn } = make({ ...h1Routes(), ...currentRoutes });
        await f.getItem(ID);
        for (const call of fn.mock.calls as unknown as [string, RequestInit][]) {
            expect((call[1].headers as Record<string, string>)['Accept-Encoding']).toBe('br, gzip');
        }
    });

    it('h1 四级取数：指针 → root → 分片 → entry', async () => {
        const { f, calls } = make({ ...h1Routes(), ...currentRoutes });
        const r = await f.getItem(ID);
        expect(r).toEqual({ entry: ENTRY, source: 'h1', version: 'h1:r1.json' });
        expect(calls.map((u) => u.split('?')[0])).toEqual([
            `${BASE}/h1/manifest-root.json`,
            `${BASE}/h1/roots/r1.json`,
            `${BASE}/h1/manifest/9c.s9c00000.json`,
            `${BASE}/h1/entry/${ID}.e1111111.json`,
        ]);
        // 指针带按分钟取整的查询串（绕开 CDN 上的陈旧副本）
        expect(calls[0]).toMatch(/manifest-root\.json\?t=\d+$/);
    });

    it('非法 id 直接返回 null，一次请求都不发', async () => {
        const { f, fn } = make({ ...h1Routes(), ...currentRoutes });
        expect(await f.getItem('../x')).toBeNull();
        expect(fn).not.toHaveBeenCalled();
    });

    it('旧格式指针（无 root 字段）→ 回退 current/', async () => {
        const routes = { ...h1Routes(), ...currentRoutes, [`${BASE}/h1/manifest-root.json`]: { shardKeyLength: 2 } };
        const { f, calls } = make(routes);
        const r = await f.getItem(ID);
        expect(r?.source).toBe('current');
        expect(r?.entry.title).toBe('史記（current）');
        expect(r?.version).toBe('current:abc123');
        expect(calls).toContain(`${BASE}/current/entry/${ID}.json?v=abc123`);
    });

    it('latest.json 带 cacheKey → current/ 的 ?v= 用 cacheKey 而不是 commitId（overview#169）', async () => {
        const routes = { ...currentRoutes, [`${BASE}/latest.json`]: { commitId: 'abc123', cacheKey: 'k0123456789abcde' } };
        const { f, calls } = make(routes);
        const r = await f.getItem(ID);
        expect(r?.version).toBe('current:k0123456789abcde');
        expect(calls).toContain(`${BASE}/current/entry/${ID}.json?v=k0123456789abcde`);
    });

    it('h1 指针不存在（404）→ 回退 current/', async () => {
        const routes = { ...currentRoutes };
        const { f } = make(routes);
        expect((await f.getItem(ID))?.source).toBe('current');
    });

    it('h1 网络错 → 回退 current/', async () => {
        const routes = { ...h1Routes(), ...currentRoutes, [`${BASE}/h1/roots/r1.json`]: 'THROW' };
        const { f } = make(routes);
        expect((await f.getItem(ID))?.source).toBe('current');
    });

    it('分片里没有这个 id → 回退 current/；current/ 也没有 → null（页面出 404）', async () => {
        const routes = { ...h1Routes(), [`${BASE}/latest.json`]: { commitId: 'abc123' } };
        const { f, calls } = make(routes);
        expect(await f.getItem('d59f2zzzzz9c')).toBeNull();
        expect(calls.some((u) => u.includes('/current/entry/d59f2zzzzz9c.json'))).toBe(true);
    });

    it('current/ 回退路径 5xx → 抛错（临时故障不能当成 404 缓存到 CDN）', async () => {
        const routes = { [`${BASE}/latest.json`]: { commitId: 'abc123' }, [`${BASE}/current/entry/${ID}.json`]: 503 };
        const { f } = make(routes);
        await expect(f.getItem(ID)).rejects.toThrow(/503/);
    });

    it('entry 哈希已失效（404）→ 强制刷新指针、按新哈希再取一次', async () => {
        const routes: Routes = { ...h1Routes('eold0000'), ...currentRoutes };
        delete routes[`${BASE}/h1/entry/${ID}.eold0000.json`];
        const { f, fn } = make(routes);
        // 第一次解析拿到旧哈希；刷新后指针指向新 root，新分片给出新哈希
        let pointerCalls = 0;
        fn.mockImplementation((async (url: string) => {
            const key = url.split('?')[0];
            if (key === `${BASE}/h1/manifest-root.json`) {
                pointerCalls += 1;
                const root = pointerCalls === 1 ? 'r1.json' : 'r2.json';
                return { ok: true, status: 200, json: async () => ({ root }) } as Response;
            }
            const table: Routes = {
                [`${BASE}/h1/roots/r1.json`]: { shardKeyLength: 2, shards: { '9c': 'sold' } },
                [`${BASE}/h1/roots/r2.json`]: { shardKeyLength: 2, shards: { '9c': 'snew' } },
                [`${BASE}/h1/manifest/9c.sold.json`]: { [ID]: 'eold0000' },
                [`${BASE}/h1/manifest/9c.snew.json`]: { [ID]: 'enew0000' },
                [`${BASE}/h1/entry/${ID}.enew0000.json`]: ENTRY,
            };
            if (key in table) return { ok: true, status: 200, json: async () => table[key] } as Response;
            return { ok: false, status: 404, json: async () => ({}) } as Response;
        }) as never);
        const r = await f.getItem(ID);
        expect(r).toEqual({ entry: ENTRY, source: 'h1', version: 'h1:r2.json' });
        expect(pointerCalls).toBe(2);
    });

    it('不可变对象进程内缓存：同分片第二条只多取 entry', async () => {
        const ID2 = 'd59f2abcde9c';
        const routes = {
            ...h1Routes(),
            [`${BASE}/h1/manifest/9c.s9c00000.json`]: { [ID]: 'e1111111', [ID2]: 'e2222222' },
            [`${BASE}/h1/entry/${ID2}.e2222222.json`]: { id: ID2, type: 'work', title: '另一條' },
        };
        const { f, calls } = make(routes);
        await f.getItem(ID);
        const before = calls.length;
        expect((await f.getItem(ID2))?.entry.title).toBe('另一條');
        expect(calls.slice(before).map((u) => u.split('?')[0])).toEqual([`${BASE}/h1/entry/${ID2}.e2222222.json`]);
    });

    it('指针缓存 60 秒，过期后重取', async () => {
        let t = 1_000_000;
        const { f, calls } = make({ ...h1Routes(), ...currentRoutes }, () => t);
        await f.getItem(ID);
        t += 30_000;
        await f.getItem(ID);
        expect(calls.filter((u) => u.includes('manifest-root.json'))).toHaveLength(1);
        t += 31_000;
        await f.getItem(ID);
        expect(calls.filter((u) => u.includes('manifest-root.json'))).toHaveLength(2);
    });

    it('失败的请求不留在缓存里，下次重试', async () => {
        const routes: Routes = { ...h1Routes(), ...currentRoutes, [`${BASE}/h1/roots/r1.json`]: 'THROW' };
        const { f, fn } = make(routes);
        expect((await f.getItem(ID))?.source).toBe('current');
        routes[`${BASE}/h1/roots/r1.json`] = { shardKeyLength: 2, shards: { '9c': 's9c00000' } };
        fn.mockImplementation(mockFetch(routes).fn as never);
        expect((await f.getItem(ID))?.source).toBe('h1');
    });
});

describe("createItemFetcher.getItem(id, { prefer: 'current' })（overview#322 B1）", () => {
    it('先走 current/：latest.json → current/entry，2 跳，不碰 h1', async () => {
        const { f, calls } = make({ ...h1Routes(), ...currentRoutes });
        const r = await f.getItem(ID, { prefer: 'current' });
        expect(r).toEqual({ entry: { ...ENTRY, title: '史記（current）' }, source: 'current', version: 'current:abc123' });
        expect(calls.map((u) => u.split('?')[0])).toEqual([`${BASE}/latest.json`, `${BASE}/current/entry/${ID}.json`]);
    });

    it('current/ 确定没有 → 再问 h1；h1 有就用 h1', async () => {
        const { f } = make({ ...h1Routes(), [`${BASE}/latest.json`]: { commitId: 'abc123' } });
        expect(await f.getItem(ID, { prefer: 'current' })).toEqual({ entry: ENTRY, source: 'h1', version: 'h1:r1.json' });
    });

    it('current/ 与 h1 都没有 → null；h1 查不了也按没有算', async () => {
        expect(await make({ [`${BASE}/latest.json`]: { commitId: 'abc123' } }).f.getItem(ID, { prefer: 'current' })).toBeNull();
        const down = make({ [`${BASE}/latest.json`]: { commitId: 'abc123' }, [`${BASE}/h1/manifest-root.json`]: 'THROW' });
        expect(await down.f.getItem(ID, { prefer: 'current' })).toBeNull();
    });

    it('current/ 网络错 → 回到 h1 优先的取法', async () => {
        const { f } = make({ ...h1Routes(), [`${BASE}/latest.json`]: { commitId: 'abc123' }, [`${BASE}/current/entry/${ID}.json`]: 'THROW' });
        expect(await f.getItem(ID, { prefer: 'current' })).toEqual({ entry: ENTRY, source: 'h1', version: 'h1:r1.json' });
    });

    it('两边都出网络错 → 抛错（临时故障不当成 404）', async () => {
        const { f } = make({ [`${BASE}/latest.json`]: 'THROW', [`${BASE}/h1/manifest-root.json`]: 'THROW' });
        await expect(f.getItem(ID, { prefer: 'current' })).rejects.toThrow();
    });

    it('非法 id 直接返回 null，一次请求都不发', async () => {
        const { f, calls } = make({ ...currentRoutes });
        expect(await f.getItem('bad..id', { prefer: 'current' })).toBeNull();
        expect(calls).toEqual([]);
    });
});

describe("createItemFetcher.getItem(id, { prefer: 'current', currentOnly: true })（overview#491）", () => {
    const opts = { prefer: 'current', currentOnly: true } as const;

    it('current/ 有 → 照旧 2 跳', async () => {
        const { f, calls } = make({ ...h1Routes(), ...currentRoutes });
        expect(await f.getItem(ID, opts)).toMatchObject({ source: 'current' });
        expect(calls.map((u) => u.split('?')[0])).toEqual([`${BASE}/latest.json`, `${BASE}/current/entry/${ID}.json`]);
    });

    it('current/ 确定没有 → null，不再问 h1（h1 里有也不问）', async () => {
        const { f, calls } = make({ ...h1Routes(), [`${BASE}/latest.json`]: { commitId: 'abc123' } });
        expect(await f.getItem(ID, opts)).toBeNull();
        expect(calls.map((u) => u.split('?')[0])).toEqual([`${BASE}/latest.json`, `${BASE}/current/entry/${ID}.json`]);
    });

    it('current/ 出网络错 → 抛错，不串 h1', async () => {
        const { f, calls } = make({ ...h1Routes(), [`${BASE}/latest.json`]: { commitId: 'abc123' }, [`${BASE}/current/entry/${ID}.json`]: 'THROW' });
        await expect(f.getItem(ID, opts)).rejects.toThrow();
        expect(calls.some((u) => u.includes('/h1/'))).toBe(false);
    });
});

describe('网络错与 5xx 原地重试一次（overview#322：冷渲染时的临时故障不让整页 500）', () => {
    /** 第 n 次请求某个 URL 时的行为：'THROW' | 状态码 | 数据 */
    function flaky(plan: Record<string, unknown[]>) {
        const seen: Record<string, number> = {};
        const calls: string[] = [];
        const fn = jest.fn(async (url: string) => {
            calls.push(url);
            const key = url.split('?')[0];
            const steps = plan[key];
            if (!steps) return { ok: false, status: 404, json: async () => ({}) } as Response;
            const v = steps[Math.min(seen[key] = (seen[key] ?? -1) + 1, steps.length - 1)];
            if (v === 'THROW') throw new TypeError('fetch failed');
            if (typeof v === 'number') return { ok: v < 400, status: v, json: async () => ({}) } as Response;
            return { ok: true, status: 200, json: async () => v } as Response;
        });
        return { fn, calls };
    }

    it('网络错一次 → 重试后拿到，不回退、不抛错', async () => {
        const { fn, calls } = flaky({ [`${BASE}/latest.json`]: ['THROW', { commitId: 'abc123' }], [`${BASE}/current/entry/${ID}.json`]: [ENTRY] });
        const f = createItemFetcher({ base: BASE, fetch: fn as never, retryDelayMs: 0 });
        expect(await f.getItem(ID, { prefer: 'current' })).toMatchObject({ source: 'current' });
        expect(calls.map((u) => u.split('?')[0])).toEqual([`${BASE}/latest.json`, `${BASE}/latest.json`, `${BASE}/current/entry/${ID}.json`]);
    });

    it('5xx 一次 → 重试后拿到；连续失败只重试 retries 次就抛', async () => {
        const ok = flaky({ [`${BASE}/latest.json`]: [{ commitId: 'c' }], [`${BASE}/current/items/x/manifest.json`]: [502, { versions: [] }] });
        const f = createItemFetcher({ base: BASE, fetch: ok.fn as never, retryDelayMs: 0 });
        expect(await f.getCurrentJson('items/x/manifest.json')).toEqual({ versions: [] });

        const bad = flaky({ [`${BASE}/latest.json`]: [{ commitId: 'c' }], [`${BASE}/current/items/x/manifest.json`]: [503] });
        const g = createItemFetcher({ base: BASE, fetch: bad.fn as never, retryDelayMs: 0, retries: 2 });
        await expect(g.getCurrentJson('items/x/manifest.json')).rejects.toThrow('HTTP 503');
        expect(bad.calls.filter((u) => u.includes('manifest.json'))).toHaveLength(3);
    });

    describe('海外镜像（mirrorBase：R2，先问镜像，404／失败再问主源）', () => {
        const MIRROR = 'https://mirror.example.com/staging';
        const mirrorRoutes = (routes: Routes): Routes => Object.fromEntries(Object.entries(routes).map(([k, v]) => [k.replace(BASE, MIRROR), v]));
        const mk = (routes: Routes) => {
            const { fn, calls } = mockFetch({ [`${BASE}/h1/manifest-root.json`]: { version: 2, root: 'r1.json' }, ...routes });
            return { f: createItemFetcher({ base: BASE, mirrorBase: MIRROR, fetch: fn as never, retryDelayMs: 0 }), calls };
        };

        it('镜像有就只问镜像，主源一次都不碰', async () => {
            const { f, calls } = mk(mirrorRoutes(h1Routes()));
            expect((await f.getItem(ID))?.entry.title).toBe('史記');
            expect(calls.length).toBe(4);
            // 指针不走镜像（发布后清缓存时读到旧指针会把旧内容又缓存一天），其余三级走镜像
            expect(calls[0].startsWith(`${BASE}/h1/manifest-root.json`)).toBe(true);
            expect(calls.slice(1).every((u) => u.startsWith(MIRROR))).toBe(true);
        });

        it('镜像 404（还没同步到）→ 立刻问主源，主源有就用', async () => {
            const { f, calls } = mk({ ...mirrorRoutes({ ...h1Routes(), [`${BASE}/h1/entry/${ID}.e1111111.json`]: 404 }), [`${BASE}/h1/entry/${ID}.e1111111.json`]: ENTRY });
            expect((await f.getItem(ID))?.entry.title).toBe('史記');
            expect(calls.filter((u) => u.includes('/h1/entry/'))).toEqual([`${MIRROR}/h1/entry/${ID}.e1111111.json`, `${BASE}/h1/entry/${ID}.e1111111.json`]);
        });

        it('镜像网络错 → 改问主源', async () => {
            const { f } = mk({ ...mirrorRoutes({ ...h1Routes(), [`${BASE}/h1/roots/r1.json`]: 'THROW' }), ...h1Routes() });
            expect((await f.getItem(ID))?.entry.title).toBe('史記');
        });

        it('镜像和主源都 404 才是 404；retries: 0（中间件）不用镜像', async () => {
            const both = { ...h1Routes(), [`${BASE}/latest.json`]: { commitId: 'abc123' } };
            const { f } = mk({ ...mirrorRoutes(both), ...both });
            expect(await f.getItem('d59f2zzzzz9c')).toBeNull();
            const { fn, calls } = mockFetch(h1Routes());
            const g = createItemFetcher({ base: BASE, mirrorBase: MIRROR, fetch: fn as never, retries: 0 });
            expect((await g.getItem(ID))?.entry.title).toBe('史記');
            expect(calls.every((u) => u.startsWith(BASE))).toBe(true);
        });
    });

    describe('镜像 + 桶域名直连（顺序：镜像 → 桶 → 数据站）', () => {
        const MIRROR = 'https://mirror.example.com/staging';
        const DIRECT = 'https://bucket.example.com/staging';
        it('镜像不可用先去桶域名直连，不先碰数据站', async () => {
            const { fn, calls } = mockFetch({ [`${BASE}/h1/manifest-root.json`]: { version: 2, root: 'r1.json' }, ...Object.fromEntries(Object.entries(h1Routes()).map(([k, v]) => [k.replace(BASE, DIRECT), v])) });
            const f = createItemFetcher({ base: BASE, mirrorBase: MIRROR, fallbackBase: DIRECT, fetch: fn as never, retryDelayMs: 0, retries: 3 });
            expect((await f.getItem(ID))?.entry.title).toBe('史記');
            const entry = calls.filter((u) => u.includes('/h1/entry/'));
            expect(entry[0].startsWith(MIRROR)).toBe(true);
            expect(entry[1].startsWith(DIRECT)).toBe(true);
            expect(calls.some((u) => u.startsWith(BASE) && u.includes('/h1/entry/'))).toBe(false);
        });
    });

    describe('edgeFetcherOptions（中间件取数：正式站镜像→桶直连，不走数据站）', () => {
        it('数据根是正式数据站：base=镜像、fallback=桶、重试 1 次', () => {
            const o = edgeFetcherOptions(DATA_ORIGIN);
            expect(o.base).toContain('open-guji.com');
            expect(o.fallbackBase).toContain('cos.ap-shanghai.myqcloud.com');
            expect(o.retries).toBe(1);
            expect(o.forceCache).toBe(false); // 边缘运行时不认 force-cache
        });
        it('测试站（带 /staging，无镜像）：桶域名直连优先，数据站兜底', () => {
            const o = edgeFetcherOptions(`${DATA_ORIGIN}/staging`);
            expect(o.base).toContain('cos.ap-shanghai.myqcloud.com');
            expect(o.base).toMatch(/\/staging$/);
            expect(o.fallbackBase).toBe(`${DATA_ORIGIN}/staging`);
            expect(o.retries).toBe(1);
        });
        it('本地联调／自定义数据根：保持原样（只问数据根，不重试）', () => {
            const o = edgeFetcherOptions('http://localhost:9000');
            expect(o).toMatchObject({ base: 'http://localhost:9000', retries: 0 });
            expect(o.fallbackBase).toBeUndefined();
        });
        it('KYG_DATA_MIRROR=0 关掉镜像：正式站退回桶域名直连优先、数据站兜底', () => {
            process.env.KYG_DATA_MIRROR = '0';
            try { const o = edgeFetcherOptions(DATA_ORIGIN); expect(o.base).toContain('cos.ap-shanghai'); expect(o.fallbackBase).toBe(DATA_ORIGIN); } finally { delete process.env.KYG_DATA_MIRROR; }
        });
    });

    describe('备用数据根（fallbackBase：数据站 522 时直连桶域名）', () => {
        const DIRECT = 'https://bucket.example.com/root';
        /** 永不回的请求：只在被中止时失败（数据站回源连不上、5～10 秒才回 522 的样子） */
        const hang = (init?: RequestInit) => new Promise<Response>((_r, rej) => {
            const sig = init?.signal as AbortSignal;
            sig.addEventListener('abort', () => rej(sig.reason ?? new DOMException('timeout', 'TimeoutError')));
        });

        const X = 'current/items/x/manifest.json';
        /** 指针先取备用数据根：这几条测的是普通文件，指针一律放在备用数据根上 */
        const latest = { [`${DIRECT}/latest.json`]: [{ commitId: 'c', cacheKey: 'k1' }] };

        it('普通文件先取数据站；数据站 5xx → 立刻改从备用数据根取同一路径（查询串原样带上）', async () => {
            const { fn, calls } = flaky({ ...latest, [`${BASE}/${X}`]: [522], [`${DIRECT}/${X}`]: [{ versions: [] }] });
            const f = createItemFetcher({ base: BASE, fallbackBase: `${DIRECT}/`, fetch: fn as never, retryDelayMs: 10_000 });
            expect(await f.getCurrentJson('items/x/manifest.json')).toEqual({ versions: [] });
            expect(calls.slice(1)).toEqual([`${BASE}/${X}?v=k1`, `${DIRECT}/${X}?v=k1`]);
        });

        it('指针先取备用数据根（地址本来就绕开边缘缓存），取不到再取数据站', async () => {
            const ok = flaky({ ...latest, [`${BASE}/latest.json`]: [{ commitId: 'cdn' }] });
            const f = createItemFetcher({ base: BASE, fallbackBase: DIRECT, fetch: ok.fn as never });
            expect(await f.getLatest()).toMatchObject({ commitId: 'c' });
            expect(ok.calls.map((u) => u.split('?')[0])).toEqual([`${DIRECT}/latest.json`]);

            const bad = flaky({ [`${DIRECT}/latest.json`]: ['THROW'], [`${BASE}/latest.json`]: [{ commitId: 'cdn' }] });
            const g = createItemFetcher({ base: BASE, fallbackBase: DIRECT, fetch: bad.fn as never, retryDelayMs: 10_000 });
            expect(await g.getLatest()).toMatchObject({ commitId: 'cdn' });
            expect(bad.calls.map((u) => u.split('?')[0])).toEqual([`${DIRECT}/latest.json`, `${BASE}/latest.json`]);
            expect(bad.calls[1].split('?')[1]).toBe(bad.calls[0].split('?')[1]);
        });

        it('数据站迟迟不回 → primaryTimeoutMs 后改走备用数据根（没配备用时超时不重试，照旧抛）', async () => {
            const calls: string[] = [];
            const fn = jest.fn(async (url: string, init?: RequestInit) => {
                calls.push(url.split('?')[0]);
                if (url.startsWith(DIRECT)) return { ok: true, status: 200, json: async () => (url.includes('latest') ? { commitId: 'c' } : { versions: [] }) } as Response;
                return hang(init);
            });
            const f = createItemFetcher({ base: BASE, fallbackBase: DIRECT, fetch: fn as never, primaryTimeoutMs: 30 });
            const t0 = Date.now();
            expect(await f.getCurrentJson('items/x/manifest.json')).toEqual({ versions: [] });
            expect(Date.now() - t0).toBeLessThan(2_000);
            expect(calls).toEqual([`${DIRECT}/latest.json`, `${BASE}/${X}`, `${DIRECT}/${X}`]);

            const g = createItemFetcher({ base: BASE, fetch: ((_u: string, init?: RequestInit) => hang(init)) as never, timeoutMs: 30 });
            await expect(g.getLatest()).rejects.toMatchObject({ name: 'TimeoutError' });
        });

        it('404 是确定答复，不换来源；retries: 0（中间件）不启用备用', async () => {
            const nf = flaky({ ...latest, [`${DIRECT}/${X}`]: [{ versions: [] }] });
            const f = createItemFetcher({ base: BASE, fallbackBase: DIRECT, fetch: nf.fn as never, retryDelayMs: 0 });
            expect(await f.getCurrentJson('items/x/manifest.json')).toBeNull();
            expect(nf.calls.map((u) => u.split('?')[0])).toEqual([`${DIRECT}/latest.json`, `${BASE}/${X}`]);

            const once = flaky({ [`${BASE}/latest.json`]: [522], [`${DIRECT}/latest.json`]: [{ commitId: 'c' }] });
            const g = createItemFetcher({ base: BASE, fallbackBase: DIRECT, fetch: once.fn as never, retries: 0 });
            await expect(g.getLatest()).rejects.toThrow('HTTP 522');
            expect(once.calls.map((u) => u.split('?')[0])).toEqual([`${BASE}/latest.json`]);
        });

        it('两个来源都失败 → 抛出，不无限重试', async () => {
            const bad = flaky({ ...latest, [`${BASE}/${X}`]: [522], [`${DIRECT}/${X}`]: [503] });
            const f = createItemFetcher({ base: BASE, fallbackBase: DIRECT, fetch: bad.fn as never, retryDelayMs: 0 });
            await expect(f.getCurrentJson('items/x/manifest.json')).rejects.toThrow('HTTP 503');
            expect(bad.calls).toHaveLength(3);
        });

        it('defaultItemDataFallbackBase：只给正式数据域名配，路径保留；可用 KYG_DATA_DIRECT=0 关掉', () => {
            const direct = defaultItemDataFallbackBase(DATA_ORIGIN)!;
            expect(direct).toMatch(/^https:\/\/[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/);
            expect(defaultItemDataFallbackBase(`${DATA_ORIGIN}/staging`)).toBe(`${direct}/staging`);
            expect(defaultItemDataFallbackBase('http://localhost:3000/data')).toBeUndefined();
            expect(defaultItemDataFallbackBase(`${DATA_ORIGIN}.evil.example`)).toBeUndefined();
            const old = process.env.KYG_DATA_DIRECT;
            process.env.KYG_DATA_DIRECT = '0';
            try { expect(defaultItemDataFallbackBase(DATA_ORIGIN)).toBeUndefined(); } finally { if (old === undefined) delete process.env.KYG_DATA_DIRECT; else process.env.KYG_DATA_DIRECT = old; }
        });
    });

    it('currentUrl：浏览器端同一个地址（current/ ＋ ?v=<版本键>，cacheKey 优先），给阅读页 preload 用（GUJI-631）', async () => {
        const { fn } = flaky({ [`${BASE}/latest.json`]: [{ commitId: 'c0ffee', cacheKey: 'k123' }] });
        const f = createItemFetcher({ base: BASE, fetch: fn as never, retryDelayMs: 0 });
        expect(await f.currentUrl('items/x/default/002.char.json')).toBe(`${BASE}/current/items/x/default/002.char.json?v=k123`);
    });

    it('404 不重试（确定没有）；retries: 0（中间件）不重试', async () => {
        const nf = flaky({ [`${BASE}/latest.json`]: [{ commitId: 'c' }] });
        const f = createItemFetcher({ base: BASE, fetch: nf.fn as never, retryDelayMs: 0 });
        expect(await f.getCurrentJson('items/x/manifest.json')).toBeNull();
        expect(nf.calls.filter((u) => u.includes('manifest.json'))).toHaveLength(1);

        const once = flaky({ [`${BASE}/latest.json`]: ['THROW', { commitId: 'c' }] });
        const g = createItemFetcher({ base: BASE, fetch: once.fn as never, retryDelayMs: 0, retries: 0 });
        await expect(g.getCurrentJson('items/x/manifest.json')).rejects.toThrow('fetch failed');
        expect(once.calls).toHaveLength(1);
    });

    it('正文（getCurrentText）同样重试', async () => {
        const fn = jest.fn()
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ commitId: 'c' }) } as Response)
            .mockRejectedValueOnce(new TypeError('fetch failed'))
            .mockResolvedValueOnce({ ok: true, status: 200, text: async () => '正文' } as Response);
        const f = createItemFetcher({ base: BASE, fetch: fn as never, retryDelayMs: 0 });
        expect(await f.getCurrentText('items/x/default/001.txt')).toBe('正文');
        expect(fn).toHaveBeenCalledTimes(3);
    });
});

describe('createItemFetcher 的 forceCache 选项', () => {
    it('默认带 cache: force-cache（页面保持 ISR）', async () => {
        const { f, fn } = make({ ...h1Routes(), ...currentRoutes });
        await f.getItem(ID);
        expect(fn).toHaveBeenCalled();
        for (const [, init] of fn.mock.calls as unknown as [string, RequestInit][]) {
            expect(init.cache).toBe('force-cache');
        }
    });

    it('forceCache: false 时 init 里没有 cache（中间件／边缘运行时）', async () => {
        const { fn } = mockFetch({ ...h1Routes(), ...currentRoutes });
        const f = createItemFetcher({ base: BASE, fetch: fn as never, now: () => 1_000_000, forceCache: false });
        expect(await f.getItem(ID)).toMatchObject({ source: 'h1' });
        expect(fn).toHaveBeenCalled();
        for (const [, init] of fn.mock.calls as unknown as [string, RequestInit][]) {
            expect(init).not.toHaveProperty('cache');
            expect(init.signal).toBeDefined();
        }
    });
});

describe('createItemFetcher.resolvePromotion（PH）', () => {
    const DRAFT = '11pcgxhot4bnk';   // 分片键 'nk'
    const PROD = '96kzii6z28';
    function promoRoutes(extra: Routes = {}): Routes {
        return {
            [`${BASE}/latest.json`]: { commitId: 'abc123' },   // current/promotions/ 分片不在 → 404 → 走 h1
            [`${BASE}/h1/manifest-root.json`]: { version: 2, root: 'r1.json' },
            [`${BASE}/h1/roots/r1.json`]: { shardKeyLength: 2, shards: {}, promotionShards: { nk: 'pnk00000' } },
            [`${BASE}/h1/promotions/nk.pnk00000.json`]: { [DRAFT]: PROD, '22pcgxhot4bnk': '22pcgxhot4bnk' },
            ...extra,
        };
    }

    it('命中（current/ 没有分片时）：指针 → root.promotionShards → 分片，返回正式 id', async () => {
        const { f, calls } = make(promoRoutes());
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'promoted', to: PROD });
        expect(calls.map((u) => u.split('?')[0])).toEqual([
            `${BASE}/latest.json`,
            `${BASE}/current/promotions/nk.json`,
            `${BASE}/h1/manifest-root.json`,
            `${BASE}/h1/roots/r1.json`,
            `${BASE}/h1/promotions/nk.pnk00000.json`,
        ]);
    });

    it('分片里没有这个 id → absent', async () => {
        const { f } = make(promoRoutes());
        expect(await f.resolvePromotion('33pcgxhot4bnk')).toEqual({ status: 'absent' });
    });

    it('root 里没有这个后缀的分片 → absent，不再多发请求', async () => {
        const { f, calls } = make(promoRoutes());
        expect(await f.resolvePromotion('11pcgxhot4zz')).toEqual({ status: 'absent' });
        expect(calls.filter((u) => u.includes('/h1/'))).toHaveLength(2);
        expect(calls.some((u) => u.includes('/h1/promotions/'))).toBe(false);
    });

    it('空对照表（promotionShards 为 {}）→ absent', async () => {
        const { f } = make(promoRoutes({ [`${BASE}/h1/roots/r1.json`]: { shardKeyLength: 2, shards: {}, promotionShards: {} } }));
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'absent' });
    });

    it('指向自己的记录不算升格 → absent', async () => {
        const { f } = make(promoRoutes());
        expect(await f.resolvePromotion('22pcgxhot4bnk')).toEqual({ status: 'absent' });
    });

    it('旧 root（没有 promotionShards 字段）→ unknown', async () => {
        const { f } = make(h1Routes());
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'unknown' });
    });

    it('旧格式指针（无 root 字段）→ unknown', async () => {
        const { f } = make({ [`${BASE}/h1/manifest-root.json`]: { version: 1 } });
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'unknown' });
    });

    it('分片网络错 / 5xx → unknown（不当成「没升格」）', async () => {
        const a = make(promoRoutes({ [`${BASE}/h1/promotions/nk.pnk00000.json`]: 'THROW' }));
        expect(await a.f.resolvePromotion(DRAFT)).toEqual({ status: 'unknown' });
        const b = make(promoRoutes({ [`${BASE}/h1/promotions/nk.pnk00000.json`]: 503 }));
        expect(await b.f.resolvePromotion(DRAFT)).toEqual({ status: 'unknown' });
    });

    it('非法 id → absent，一次请求都不发', async () => {
        const { f, calls } = make(promoRoutes());
        expect(await f.resolvePromotion('../etc')).toEqual({ status: 'absent' });
        expect(calls).toHaveLength(0);
    });

    it('与 getItem 共用指针与 root 缓存：先取条目再查升格，只多取一片对照表', async () => {
        const routes = { ...h1Routes(), ...promoRoutes({
            [`${BASE}/h1/roots/r1.json`]: { shardKeyLength: 2, shards: { '9c': 's9c00000' }, promotionShards: { nk: 'pnk00000' } },
        }) };
        const { f, calls } = make(routes);
        await f.getItem(ID);
        const before = calls.length;
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'promoted', to: PROD });
        expect(calls.slice(before).map((u) => u.split('?')[0]).filter((u) => u.includes('/h1/'))).toEqual([`${BASE}/h1/promotions/nk.pnk00000.json`]);
    });
});

describe('createItemFetcher.resolvePromotion：先走 current/promotions 分片（overview#491）', () => {
    const DRAFT = '11pcgxhot4bnk';   // 后缀 'nk'
    const PROD = '96kzii6z28';
    const SHARD = `${BASE}/current/promotions/nk.json`;
    const shardOf = (promotions: Record<string, unknown>, version = 1) => ({ version, promotions });
    const rec = (to: string) => ({ production_id: to, type: 'work', promoted_at: 't' });
    function routes(extra: Routes = {}): Routes {
        return {
            [`${BASE}/latest.json`]: { commitId: 'abc123' },
            [SHARD]: shardOf({ [DRAFT]: rec(PROD) }),
            [`${BASE}/h1/manifest-root.json`]: { version: 2, root: 'r1.json' },
            [`${BASE}/h1/roots/r1.json`]: { shardKeyLength: 2, shards: {}, promotionShards: { nk: 'pnk00000' } },
            [`${BASE}/h1/promotions/nk.pnk00000.json`]: { [DRAFT]: PROD },
            ...extra,
        };
    }

    it('命中：latest.json → 一个分片，共 2 跳，不碰 h1', async () => {
        const { f, calls } = make(routes());
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'promoted', to: PROD });
        expect(calls.map((u) => u.split('?')[0])).toEqual([`${BASE}/latest.json`, SHARD]);
        expect(calls[1]).toBe(`${SHARD}?v=abc123`);   // 与 latest.json 的版本键一致
    });

    it('分片合法但没有这个 id → absent（确定没有升格），不碰 h1', async () => {
        const { f, calls } = make(routes());
        expect(await f.resolvePromotion('22pcgxhot4bnk')).toEqual({ status: 'absent' });
        expect(calls.some((u) => u.includes('/h1/'))).toBe(false);
    });

    it('指向自己的记录不算升格', async () => {
        const { f } = make(routes({ [SHARD]: shardOf({ [DRAFT]: rec(DRAFT) }) }));
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'absent' });
    });

    it.each([
        ['分片 404（旧数据包）', { [SHARD]: 404 }],
        ['分片版本不对', { [SHARD]: shardOf({ [DRAFT]: rec('wrong99') }, 2) }],
        ['分片为空', { [SHARD]: shardOf({}) }],
        ['分片形状坏', { [SHARD]: 'oops' }],
        ['分片网络错', { [SHARD]: 'THROW' }],
        ['分片 5xx', { [SHARD]: 503 }],
    ] as [string, Routes][])('%s：改走 h1，答案照旧', async (_name, extra) => {
        const { f, calls } = make(routes(extra));
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'promoted', to: PROD });
        expect(calls.some((u) => u.includes('/h1/promotions/'))).toBe(true);
    });

    it('latest.json 取不到：改走 h1（没有读 current 分片）', async () => {
        const { f, calls } = make(routes({ [`${BASE}/latest.json`]: 'THROW' }));
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'promoted', to: PROD });
        expect(calls.some((u) => u.split('?')[0] === SHARD)).toBe(false);
        expect(calls.some((u) => u.includes('/h1/promotions/nk.pnk00000.json'))).toBe(true);
    });

    it.each([
        ['这个 id 的记录坏了（没有 production_id）', { [SHARD]: shardOf({ [DRAFT]: { type: 'work' } }) }],
        ['这个 id 的记录不是对象', { [SHARD]: shardOf({ [DRAFT]: 'oops' }) }],
        ['promotions 是数组', { [SHARD]: shardOf([] as never) }],
    ] as [string, Routes][])('%s：让 h1 来判，不当成没升格', async (_name, extra) => {
        const { f, calls } = make(routes(extra));
        expect(await f.resolvePromotion(DRAFT)).toEqual({ status: 'promoted', to: PROD });
        expect(calls.some((u) => u.includes('/h1/promotions/'))).toBe(true);
    });

    it('与条目查询共用 latest.json 指针：并行时只取一次', async () => {
        const { f, calls } = make({ ...routes(), [`${BASE}/current/entry/${DRAFT}.json`]: 404 });
        const [item, promo] = await Promise.all([f.getItem(DRAFT, { prefer: 'current', currentOnly: true }), f.resolvePromotion(DRAFT)]);
        expect(item).toBeNull();
        expect(promo).toEqual({ status: 'promoted', to: PROD });
        expect(calls.filter((u) => u.split('?')[0] === `${BASE}/latest.json`)).toHaveLength(1);
    });
});

describe('summarizeItem', () => {
    it('作品：作者一行、卷数、简介（description 为 {text}）', () => {
        const s = summarizeItem({
            ...ENTRY,
            authors: [{ name: '司馬遷', role: '撰', dynasty: '西漢' }, { name: '裴駰', role: '集解', dynasty: '南朝宋' }],
            description: { text: '今存。' },
            juan_count: { number: 130 },
        }, ID);
        expect(s).toMatchObject({ title: '史記', authorLine: '（西漢）司馬遷撰、（南朝宋）裴駰集解', measure: '一百三十卷', description: '今存。' });
    });

    it('measure_info 优先于 juan_count；description 可为字符串', () => {
        const s = summarizeItem({ id: 'x', type: 'work', title: 't', measure_info: '一百三十篇', juan_count: 130, description: ' 簡介 ' }, 'x');
        expect(s.measure).toBe('一百三十篇');
        expect(s.description).toBe('簡介');
    });

    it('人物用 primary_name；版本带 edition；缺字段不报错', () => {
        expect(summarizeItem({ id: 'p', type: 'entity', primary_name: '黃謨' }, 'p').title).toBe('黃謨');
        expect(summarizeItem({ id: 'b', type: 'book', title: '九經字樣', edition: '薈要本' }, 'b').edition).toBe('薈要本');
        expect(summarizeItem({ authors: [null, { role: '撰' }], juan_count: { number: 0 } } as never, 'q')).toMatchObject({
            title: 'q', authorLine: '', measure: '', description: '',
        });
    });
});

describe('超时信号（FX1c）', () => {
    it('运行时没有 AbortSignal.timeout 时退回 AbortController，照样带 signal', async () => {
        const orig = AbortSignal.timeout;
        // @ts-expect-error 模拟不支持的运行时
        delete AbortSignal.timeout;
        try {
            const { fn } = mockFetch(h1Routes());
            const f = createItemFetcher({ base: BASE, fetch: fn as never, timeoutMs: 50 });
            expect((await f.getItem(ID))?.entry.title).toBe('史記');
            const init = (fn.mock.calls[0] as unknown[])[1] as RequestInit;
            expect(init.signal).toBeInstanceOf(AbortSignal);
        } finally {
            AbortSignal.timeout = orig;
        }
    });

    describe('兜底分支的定时器（没有 AbortSignal.timeout 时）', () => {
        let orig: typeof AbortSignal.timeout;
        beforeEach(() => {
            orig = AbortSignal.timeout;
            // @ts-expect-error 模拟不支持的运行时
            delete AbortSignal.timeout;
            jest.useFakeTimers();
        });
        afterEach(() => {
            jest.useRealTimers();
            AbortSignal.timeout = orig;
        });

        it('取数成功与失败后都清掉定时器，不留挂起的计时器', async () => {
            const { fn } = mockFetch(h1Routes());
            const f = createItemFetcher({ base: BASE, fetch: fn as never, timeoutMs: 3_000 });
            expect((await f.getItem(ID))?.entry.title).toBe('史記');
            expect(jest.getTimerCount()).toBe(0);

            const bad = mockFetch({ [`${BASE}/h1/manifest-root.json`]: 'THROW', [`${BASE}/latest.json`]: 503 });
            const g = createItemFetcher({ base: BASE, fetch: bad.fn as never, timeoutMs: 3_000, retries: 0 });
            await expect(g.getItem(ID)).rejects.toThrow('HTTP 503');
            expect(jest.getTimerCount()).toBe(0);
        });

        it('超时时以 DOMException TimeoutError 中止，与原生 AbortSignal.timeout 一致', async () => {
            let seen: AbortSignal | undefined;
            const hang = jest.fn((_url: string, init?: RequestInit) => new Promise<Response>((_res, rej) => {
                seen = init?.signal ?? undefined;
                seen?.addEventListener('abort', () => rej(seen?.reason));
            }));
            const f = createItemFetcher({ base: BASE, fetch: hang as never, timeoutMs: 3_000 });
            // 先挂断言再推进时间：h1 超时回退 current/，current/ 也超时 → 抛出超时错误
            const done = expect(f.getItem(ID)).rejects.toMatchObject({ name: 'TimeoutError' });
            await jest.advanceTimersByTimeAsync(3_000);
            await jest.advanceTimersByTimeAsync(3_000);
            await done;
            expect(seen?.reason).toBeInstanceOf(DOMException);
            expect(jest.getTimerCount()).toBe(0);
        });
    });
});

describe('getCurrentText（WEB2：阅读页首卷正文）', () => {
    function textFetch(routes: Record<string, string | number>) {
        const calls: string[] = [];
        const fn = jest.fn(async (url: string) => {
            calls.push(url);
            const key = url.split('?')[0];
            if (key === `${BASE}/latest.json`) return { ok: true, status: 200, json: async () => ({ commitId: 'c1', cacheKey: 'k1' }) } as Response;
            const v = routes[key];
            if (v === undefined) return { ok: false, status: 404, text: async () => '' } as Response;
            if (typeof v === 'number') return { ok: v < 400, status: v, text: async () => '' } as Response;
            return { ok: true, status: 200, text: async () => v } as Response;
        });
        return { fn, calls };
    }

    it('带版本键取 current/ 下的文本；没有返回 null；超过上限返回 null', async () => {
        const { fn, calls } = textFetch({ [`${BASE}/current/items/x/full_text/001.txt`]: '正文' });
        const f = createItemFetcher({ base: BASE, fetch: fn });
        await expect(f.getCurrentText('items/x/full_text/001.txt')).resolves.toBe('正文');
        expect(calls).toContain(`${BASE}/current/items/x/full_text/001.txt?v=k1`);
        await expect(f.getCurrentText('items/x/full_text/002.txt')).resolves.toBeNull();
        await expect(f.getCurrentText('items/x/full_text/001.txt', 1)).resolves.toBeNull();
    });

    it('Content-Length 明显超限（>3×上限）就不读响应体，直接 null；没有该头或没超则照旧', async () => {
        const cancel = jest.fn(async () => undefined);
        const text = jest.fn(async () => '正文');
        const mk = (len?: string) => jest.fn(async (url: string) => {
            if (url.startsWith(`${BASE}/latest.json`)) return { ok: true, status: 200, json: async () => ({ commitId: 'c1', cacheKey: 'k1' }) } as Response;
            return { ok: true, status: 200, headers: new Headers(len ? { 'content-length': len } : {}), body: { cancel }, text } as unknown as Response;
        });
        // 上限 100 字：300 字节以内可能没超限（纯汉字 3 字节），超过 300 字节必然超限
        const big = createItemFetcher({ base: BASE, fetch: mk('301') });
        await expect(big.getCurrentText('big.txt', 100)).resolves.toBeNull();
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(text).not.toHaveBeenCalled();
        const edge = createItemFetcher({ base: BASE, fetch: mk('300') });
        await expect(edge.getCurrentText('edge.txt', 100)).resolves.toBe('正文');
        const noHeader = createItemFetcher({ base: BASE, fetch: mk() });
        await expect(noHeader.getCurrentText('none.txt', 100)).resolves.toBe('正文');
    });

    it('5xx 抛错，不当成没有', async () => {
        const { fn } = textFetch({ [`${BASE}/current/a.txt`]: 502 });
        const f = createItemFetcher({ base: BASE, fetch: fn });
        await expect(f.getCurrentText('a.txt')).rejects.toThrow('HTTP 502');
    });
});

describe('createItemFetcher.getCurrentTextHead（overview#586）', () => {
    const REL = `items/${ID}/default/001.txt`;
    const body = new TextEncoder().encode('# 標題\n\n第一段正文。\n\n第二段正文。\n\n第三段未完');

    function head(handler: (url: string, init?: RequestInit) => unknown) {
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        const fn = jest.fn(async (url: string, init?: RequestInit) => {
            calls.push({ url, init });
            if (url.includes('latest.json')) return { ok: true, status: 200, json: async () => ({ commitId: 'abc123' }) } as Response;
            // 按书版本清单片（current/vers/…）：这里不关心，当没有（回退全局键）
            if (url.includes('/vers/')) return { ok: false, status: 404 } as Response;
            return handler(url, init) as Response;
        });
        const f = createItemFetcher({ base: BASE, fetch: fn as never, retryDelayMs: 0 });
        return { f, calls };
    }

    it('206：带 Range 头、地址与整文件分开，按 content-range 判断被截断，收到完整段落', async () => {
        const { f, calls } = head(() => ({
            status: 206, ok: true,
            headers: new Headers({ 'content-range': `bytes 0-${body.length - 1}/1161886` }),
            arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
        }));
        const r = await f.getCurrentTextHead(REL, 1024);
        expect(r).toEqual({ text: '# 標題\n\n第一段正文。\n\n第二段正文。', truncated: true });
        const c = calls.find((x) => x.url.includes('001.txt'))!;
        expect((c.init?.headers as Record<string, string>).Range).toBe('bytes=0-1023');
        expect(c.url).toContain('h=1024');
    });

    it('源站不认 Range 返回 200 整文件：丢弃响应体、不读进内存', async () => {
        let read = false;
        let cancelled = false;
        const { f } = head(() => ({
            status: 200, ok: true,
            body: { cancel: async () => { cancelled = true; } },
            arrayBuffer: async () => { read = true; return new ArrayBuffer(0); },
        }));
        expect(await f.getCurrentTextHead(REL)).toBeNull();
        expect(read).toBe(false);
        expect(cancelled).toBe(true);
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 200'));
    });

    it('超时（请求被中止）与网络错：返回 null，不抛', async () => {
        const slow = head((_u, init) => new Promise((_res, rej) => {
            init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));
        }));
        expect(await slow.f.getCurrentTextHead(REL, 1024, 30)).toBeNull();
        const down = head(() => { throw new Error('network down'); });
        expect(await down.f.getCurrentTextHead(REL)).toBeNull();
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('没取到'));
    });

    it('默认超时 3 秒：2.9 秒时还没中止，3.1 秒时中止并返回 null（overview#608：COS 偶发首字节 >1.5 秒）', async () => {
        // 原生 AbortSignal.timeout 不受假定时器控制：删掉它，走兜底的 AbortController + setTimeout 分支（同上面的写法）
        const orig = AbortSignal.timeout;
        // @ts-expect-error 模拟不支持的运行时
        delete AbortSignal.timeout;
        jest.useFakeTimers();
        try {
            let aborted = false;
            const slow = head((_u, init) => new Promise((_res, rej) => {
                init?.signal?.addEventListener('abort', () => { aborted = true; rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' })); });
            }));
            const p = slow.f.getCurrentTextHead(REL);
            await jest.advanceTimersByTimeAsync(2900);
            expect(aborted).toBe(false);
            await jest.advanceTimersByTimeAsync(200);
            expect(aborted).toBe(true);
            expect(await p).toBeNull();
        } finally {
            jest.useRealTimers();
            AbortSignal.timeout = orig;
        }
    });

    it('404：返回 null', async () => {
        const { f } = head(() => ({ status: 404, ok: false, body: null }));
        expect(await f.getCurrentTextHead(REL)).toBeNull();
        expect(console.warn).not.toHaveBeenCalled(); // 章没有正文不算故障
    });
});

describe('createItemFetcher：数据地址按书版本化（items/<书>/** 的 ?v= 用 bookVer）', () => {
    const BV = '0123456789abcdef';
    const SHARD = ID.slice(-2);

    function routes(shard: unknown, shardStatus = 200) {
        const calls: string[] = [];
        const fn = jest.fn(async (url: string) => {
            calls.push(url);
            if (url.startsWith(`${BASE}/latest.json`)) return { ok: true, status: 200, json: async () => ({ commitId: 'c1', cacheKey: 'G1' }) } as Response;
            if (url.includes('/vers/')) return { ok: shardStatus < 400, status: shardStatus, json: async () => shard } as Response;
            return { ok: true, status: 200, json: async () => ({ ok: 1 }), text: async () => 'txt' } as unknown as Response;
        });
        return { f: createItemFetcher({ base: BASE, fetch: fn as never, retryDelayMs: 0 }), calls };
    }

    it('书内文件用清单里的 bookVer；清单片带全局键做 ?v=，同一片只取一次；非书内文件仍用全局键', async () => {
        const { f, calls } = routes({ version: 1, books: { [ID]: { v: BV } } });
        await f.getCurrentJson(`items/${ID}/manifest.json`);
        expect(await f.currentUrl(`items/${ID}/default/003.char.json`)).toBe(`${BASE}/current/items/${ID}/default/003.char.json?v=${BV}`);
        expect(await f.currentUrl('promotions.json')).toBe(`${BASE}/current/promotions.json?v=G1`);
        expect(calls).toContain(`${BASE}/current/items/${ID}/manifest.json?v=${BV}`);
        expect(calls.filter((u) => u.includes('/vers/'))).toEqual([`${BASE}/current/vers/${SHARD}.json?v=G1`]);
        expect(await f.getBookVersion(ID)).toBe(BV);
    });

    it('章首片段：?v=<bookVer>&h=<字节数>', async () => {
        const { f, calls } = routes({ version: 1, books: { [ID]: { v: BV } } });
        await f.getCurrentTextHead(`items/${ID}/default/001.txt`, 1024).catch(() => null);
        expect(calls.some((u) => u.includes(`/001.txt?v=${BV}&h=1024`))).toBe(true);
    });

    it('清单 404（旧数据）、格式坏、书不在清单里：回退全局键，不抛错', async () => {
        for (const r of [routes({}, 404), routes({ nope: 1 }), routes({ version: 1, books: {} })]) {
            expect(await r.f.currentUrl(`items/${ID}/manifest.json`)).toBe(`${BASE}/current/items/${ID}/manifest.json?v=G1`);
            expect(await r.f.getBookVersion(ID)).toBeNull();
        }
    });

    it('清单 404 记一小会儿，不为每个文件重撞一次', async () => {
        const { f, calls } = routes({}, 404);
        await f.currentUrl(`items/${ID}/a.json`);
        await f.currentUrl(`items/${ID}/b.json`);
        expect(calls.filter((u) => u.includes('/vers/'))).toHaveLength(1);
    });
});

describe('createItemFetcher 条目包（packsBase）', () => {
    const PACKS = 'https://packs.example.com';
    const packRoutes = (): Routes => ({
        [`${PACKS}/packs-root.json`]: { version: 1, root: 'rootabc', shardKeyLength: 2, h1Root: 'r1.json' },
        [`${PACKS}/m/9c.json`]: { [ID]: 'd59f20aowb9c.aaaa1111' },
        [`${PACKS}/pk/d59f20aowb9c.aaaa1111.json`]: { [ID]: { ...ENTRY, title: '史記（包）' } },
    });
    const makeP = (routes: Routes) => {
        const { fn, calls } = mockFetch(routes);
        const f = createItemFetcher({ base: BASE, packsBase: `${PACKS}/`, fetch: fn as never, retryDelayMs: 0, now: () => 1_000_000 });
        return { f, calls };
    };

    it('包里有：指针 → 分片 → 包，三次请求取到，不碰 h1', async () => {
        const { f, calls } = makeP({ ...packRoutes(), ...h1Routes() });
        const r = await f.getItem(ID);
        expect(r?.entry.title).toBe('史記（包）');
        expect(r?.version).toBe('packs:r1.json'); // 与同一次发布的 h1 root 同名，item-cache-verify 才对得上
        expect(calls.filter((u) => u.startsWith(PACKS))).toHaveLength(3);
        expect(calls.some((u) => u.startsWith(BASE))).toBe(false);
    });

    it('同一个包里的另一条：只多读缓存，不再请求', async () => {
        const routes = packRoutes();
        routes[`${PACKS}/pk/d59f20aowb9c.aaaa1111.json`] = { [ID]: ENTRY, d59f20aowc9c: { ...ENTRY, id: 'd59f20aowc9c' } };
        routes[`${PACKS}/m/9c.json`] = { [ID]: 'd59f20aowb9c.aaaa1111', d59f20aowc9c: 'd59f20aowb9c.aaaa1111' };
        const { f, calls } = makeP({ ...routes, ...h1Routes() });
        await f.getItem(ID);
        const n = calls.length;
        const r2 = await f.getItem('d59f20aowc9c');
        expect(r2?.entry.id).toBe('d59f20aowc9c');
        expect(calls.length).toBe(n);
    });

    it('包取不到（404、网络错、分片里没有这个 id）一律回到 h1', async () => {
        for (const bad of [{ [`${PACKS}/pk/d59f20aowb9c.aaaa1111.json`]: 404 }, { [`${PACKS}/m/9c.json`]: 'THROW' }, { [`${PACKS}/m/9c.json`]: {} }]) {
            const { f } = makeP({ ...packRoutes(), ...bad, ...h1Routes() });
            const r = await f.getItem(ID);
            expect(r?.entry.title).toBe('史記');
            expect(r?.version).toBe('h1:r1.json');
        }
    });

    it('没配 packsBase：行为不变，不请求包', async () => {
        const { f, calls } = make({ ...packRoutes(), ...h1Routes() });
        await f.getItem(ID);
        expect(calls.some((u) => u.startsWith(PACKS))).toBe(false);
    });
});

describe('defaultItemDataPacksBase', () => {
    const keep = { a: process.env.KYG_ENTRY_PACKS_BASE, b: process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE };
    afterEach(() => {
        if (keep.a === undefined) delete process.env.KYG_ENTRY_PACKS_BASE; else process.env.KYG_ENTRY_PACKS_BASE = keep.a;
        if (keep.b === undefined) delete process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE; else process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE = keep.b;
    });
    it('都没设就不用条目包；运行时变量优先，其次构建时内联的 NEXT_PUBLIC_ 变量；空串当没设', () => {
        delete process.env.KYG_ENTRY_PACKS_BASE;
        delete process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE;
        expect(defaultItemDataPacksBase()).toBeUndefined();
        process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE = 'https://pages.example';
        expect(defaultItemDataPacksBase()).toBe('https://pages.example');
        process.env.KYG_ENTRY_PACKS_BASE = 'https://runtime.example';
        expect(defaultItemDataPacksBase()).toBe('https://runtime.example');
        process.env.KYG_ENTRY_PACKS_BASE = '';
        process.env.NEXT_PUBLIC_ENTRY_PACKS_BASE = '';
        expect(defaultItemDataPacksBase()).toBeUndefined();
    });
});
