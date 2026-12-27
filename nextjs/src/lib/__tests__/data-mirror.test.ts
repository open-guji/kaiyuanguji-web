/**
 * @jest-environment jsdom
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';

const KEY = 'kyg_data_mirror_state';
const load = async () => {
    jest.resetModules();
    return await import('../data-mirror');
};

describe('data-mirror 探测结论', () => {
    beforeEach(() => { window.localStorage.clear(); });

    it('没存过结论：按时区猜（大陆时区先走主源）', async () => {
        const m = await load();
        const tz = jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Asia/Shanghai' } as Intl.ResolvedDateTimeFormatOptions);
        expect(m.preferMirror()).toBe(false);
        tz.mockReturnValue({ timeZone: 'America/New_York' } as Intl.ResolvedDateTimeFormatOptions);
        const m2 = await load();
        expect(m2.preferMirror()).toBe(true);
        tz.mockRestore();
    });

    it('存过「可用」：大陆时区也走镜像（探测结论优先于时区）', async () => {
        window.localStorage.setItem(KEY, JSON.stringify({ ok: true, at: Date.now() }));
        const m = await load();
        const tz = jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Asia/Shanghai' } as Intl.ResolvedDateTimeFormatOptions);
        expect(m.preferMirror()).toBe(true);
        tz.mockRestore();
    });

    it('请求失败后改记「不可用」并存下来，下次加载仍走主源', async () => {
        window.localStorage.setItem(KEY, JSON.stringify({ ok: true, at: Date.now() }));
        const m = await load();
        expect(m.preferMirror()).toBe(true);
        m.reportMirrorFailure();
        expect(m.preferMirror()).toBe(false);
        expect(JSON.parse(window.localStorage.getItem(KEY) as string).ok).toBe(false);
        const m2 = await load();
        expect(m2.preferMirror()).toBe(false);
    });

    it('读者手动开关优先：kyg_data_mirror=off／on', async () => {
        window.localStorage.setItem(KEY, JSON.stringify({ ok: true, at: Date.now() }));
        window.localStorage.setItem('kyg_data_mirror', 'off');
        expect((await load()).preferMirror()).toBe(false);
        window.localStorage.setItem('kyg_data_mirror', 'on');
        window.localStorage.setItem(KEY, JSON.stringify({ ok: false, at: Date.now() }));
        expect((await load()).preferMirror()).toBe(true);
    });

    it('探测：往返快且成功记可用；超时或失败记不可用', async () => {
        const orig = globalThis.fetch;
        try {
            globalThis.fetch = jest.fn(async () => ({ ok: true, status: 204 }) as Response) as unknown as typeof fetch;
            const m = await load();
            m.startMirrorProbe();
            await new Promise(r => setTimeout(r, 20));
            expect(JSON.parse(window.localStorage.getItem(KEY) as string).ok).toBe(true);

            globalThis.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
            const m2 = await load();
            m2.startMirrorProbe();
            await new Promise(r => setTimeout(r, 20));
            expect(JSON.parse(window.localStorage.getItem(KEY) as string).ok).toBe(false);
        } finally { globalThis.fetch = orig; }
    });
});

describe('data-mirror 连通性上报（reportReach）', () => {
    beforeEach(() => { window.localStorage.clear(); });
    const env = process.env as Record<string, string | undefined>;
    const withProd = async (fn: (m: typeof import('../data-mirror'), f: jest.Mock) => void) => {
        const old = env.NODE_ENV;
        env.NODE_ENV = 'production';
        const f = jest.fn(() => Promise.resolve(new Response(null)));
        const oldFetch = globalThis.fetch;
        globalThis.fetch = f as unknown as typeof fetch;
        try { fn(await load(), f as unknown as jest.Mock); } finally { env.NODE_ENV = old; globalThis.fetch = oldFetch; }
    };

    it('取固定小文件 /_p/m-<结果>.json，不带参数；7 天内同一浏览器只报一次', async () => {
        const rnd = jest.spyOn(Math, 'random').mockReturnValue(0);
        await withProd((m, f) => {
            m.reportReach('fail');
            m.reportReach('ok');
            expect(f).toHaveBeenCalledTimes(1);
            const url = String((f.mock.calls[0] as unknown[])[0]);
            expect(url).toMatch(/\/_p\/m-fail\.json$/);
            expect(url).not.toContain('?');
        });
        rnd.mockRestore();
    });

    it('没抽中（随机数 ≥ 抽样率）不报，也不占 7 天的名额', async () => {
        const rnd = jest.spyOn(Math, 'random').mockReturnValue(0.99);
        await withProd((m, f) => { m.reportReach('ok'); expect(f).not.toHaveBeenCalled(); });
        expect(window.localStorage.getItem('kyg_mirror_reach_at')).toBeNull();
        rnd.mockRestore();
    });

    it('超过 7 天再报；测试环境（NODE_ENV=test）不报', async () => {
        const rnd = jest.spyOn(Math, 'random').mockReturnValue(0);
        window.localStorage.setItem('kyg_mirror_reach_at', String(Date.now() - 8 * 24 * 3600_000));
        await withProd((m, f) => { m.reportReach('slow'); expect(f).toHaveBeenCalledTimes(1); });
        const m = await load();
        const f = jest.fn();
        const old = globalThis.fetch; globalThis.fetch = f as unknown as typeof fetch;
        m.reportReach('ok');
        globalThis.fetch = old;
        rnd.mockRestore();
        expect(f).not.toHaveBeenCalled();
    });
    it('镜像停用时只做连通性统计：preferMirror 恒为 false，抽中才探测 /__ping 并报结果', async () => {
        const rnd = jest.spyOn(Math, 'random').mockReturnValue(0);
        const old = env.NODE_ENV;
        env.NODE_ENV = 'production';
        const oldMirror = env.NEXT_PUBLIC_DATA_MIRROR;
        env.NEXT_PUBLIC_DATA_MIRROR = '0';
        const f = jest.fn(() => Promise.resolve({ ok: true, status: 204 }));
        const oldFetch = globalThis.fetch;
        globalThis.fetch = f as unknown as typeof fetch;
        try {
            const m = await load();
            expect(m.preferMirror()).toBe(false);
            expect(m.preferMirror()).toBe(false);
            await new Promise((r) => setTimeout(r, 20));
            const urls = f.mock.calls.map((c) => String((c as unknown[])[0]));
            expect(urls[0]).toMatch(/\/__ping\?t=/);
            expect(urls.filter((u) => u.includes('/_p/m-')).length).toBe(1);
            expect(urls.length).toBe(2);
        } finally {
            env.NODE_ENV = old; env.NEXT_PUBLIC_DATA_MIRROR = oldMirror; globalThis.fetch = oldFetch; rnd.mockRestore();
        }
    });
});
