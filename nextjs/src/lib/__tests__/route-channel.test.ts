import { describe, it, expect, jest } from '@jest/globals';
import { createChannel, guessOutsideMainland, guessMainland } from '../route-channel';

function mem() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
const routes = [
    { id: 'cos' },
    { id: 'cf', probeUrl: 'https://cf.example/__ping', guess: guessOutsideMainland },
];
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('route-channel', () => {
    it('首次访问按时区猜：境外先 cf，大陆先 cos', () => {
        const o = { storage: mem(), tz: 'America/New_York', canProbe: false };
        expect(createChannel({ name: 'a', routes }, o).order()).toEqual(['cf', 'cos']);
        const c = { storage: mem(), tz: 'Asia/Shanghai', canProbe: false };
        expect(createChannel({ name: 'a', routes }, c).order()).toEqual(['cos', 'cf']);
        expect(createChannel({ name: 'a', routes: [{ id: 'x', guess: guessMainland }, { id: 'y' }] }, c).order()[0]).toBe('x');
    });

    it('基线线路（无探测无猜测）：猜不中的探测线路排它后面，猜得中的排它前面', () => {
        const r = [{ id: 'cf', probeUrl: 'https://x/ping', guess: guessOutsideMainland }, { id: 'cos' }];
        expect(createChannel({ name: 'a', routes: r }, { storage: mem(), tz: 'Asia/Shanghai', canProbe: false }).order()).toEqual(['cos', 'cf']);
        expect(createChannel({ name: 'a', routes: r }, { storage: mem(), tz: 'Europe/Paris', canProbe: false }).order()).toEqual(['cf', 'cos']);
    });

    it('失败的线路排最后但仍在列表里，并且记住（新实例读存储）', () => {
        const storage = mem();
        const env = { storage, tz: 'America/New_York', canProbe: false };
        const ch = createChannel({ name: 'a', routes }, env);
        ch.fail('cf');
        expect(ch.order()).toEqual(['cos', 'cf']);
        expect(createChannel({ name: 'a', routes }, env).order()).toEqual(['cos', 'cf']);
    });

    it('各通道互相独立', () => {
        const env = { storage: mem(), tz: 'America/New_York', canProbe: false };
        createChannel({ name: 'text', routes }, env).fail('cf');
        expect(createChannel({ name: 'image', routes }, env).order()[0]).toBe('cf');
    });

    it('没有 probeUrl 的线路失败后过 downTtl 当没有结论', () => {
        let t = 0;
        const env = { storage: mem(), tz: 'Asia/Shanghai', canProbe: false, now: () => t };
        const ch = createChannel({ name: 'a', routes, downTtlMs: 1000 }, env);
        ch.fail('cos');
        expect(ch.order()[0]).toBe('cf');
        t = 2000;
        expect(ch.order()[0]).toBe('cos');
    });

    it('探测：通了记可用并回调；超时或慢记不可用；结论一直保留到下次探测改写', async () => {
        const storage = mem();
        const seen: string[] = [];
        const base = { storage, tz: 'Asia/Shanghai', canProbe: true };
        const ok = createChannel({ name: 'a', routes, onProbe: (i, r) => seen.push(`${i}:${r}`) },
            { ...base, fetch: async () => ({ ok: true }) });
        ok.startProbe();
        ok.startProbe();
        await tick(); await tick();
        expect(seen).toEqual(['cf:ok']);
        expect(ok.order()).toEqual(['cf', 'cos']);

        const bad = createChannel({ name: 'a', routes, onProbe: (i, r) => seen.push(`${i}:${r}`) },
            { ...base, fetch: async () => { throw new Error('x'); } });
        bad.startProbe();
        await tick(); await tick();
        expect(seen).toContain('cf:fail');
        expect(createChannel({ name: 'a', routes }, { ...base, canProbe: false }).order()).toEqual(['cos', 'cf']);
    });

    it('慢（超过 okRttMs）算不可用', async () => {
        let t = 0;
        const ch = createChannel({ name: 'a', routes, okRttMs: 100 }, {
            storage: mem(), tz: 'America/New_York', canProbe: true, now: () => t,
            fetch: async () => { t += 500; return { ok: true }; },
        });
        ch.startProbe();
        await tick(); await tick();
        expect(ch.status('cf')).toBe(false);
    });

    it('读者强制：排第一，失败也不改', () => {
        const storage = mem();
        storage.setItem('kyg_route_a_force', 'cos');
        const ch = createChannel({ name: 'a', routes }, { storage, tz: 'America/New_York', canProbe: false });
        expect(ch.order()[0]).toBe('cos');
        ch.fail('cos');
        expect(ch.order()[0]).toBe('cos');
    });

    it('可用线路里往返短的在前', () => {
        const ch = createChannel({ name: 'a', routes: [{ id: 'p' }, { id: 'q' }] }, { storage: mem(), canProbe: false });
        ch.succeed('p', 900);
        ch.succeed('q', 100);
        expect(ch.order()).toEqual(['q', 'p']);
    });
});
