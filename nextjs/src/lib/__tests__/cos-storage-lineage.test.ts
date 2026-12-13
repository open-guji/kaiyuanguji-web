/**
 * cos-storage：getLineageGraph——详情里没有 version_graph 的作品不取 lineage_graph.json（省一次必然的 404）；
 * 有 version_graph 的照常取；详情取不到时照旧取（不因判断失败丢图）。
 */
import { jest } from '@jest/globals';

jest.mock('../error-report', () => ({ reportError: jest.fn(), setRelease: jest.fn() }));

const COS_BASE = 'https://data.example.com';
const GRAPH = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [] };

function jsonResponse(body: unknown, ok = true, status = 200) {
    return { ok, status, json: async () => body, text: async () => JSON.stringify(body) } as Response;
}

async function freshCosStorage() {
    const prevLayout = process.env.NEXT_PUBLIC_DATA_LAYOUT;
    const prevBase = process.env.NEXT_PUBLIC_COS_BASE;
    delete process.env.NEXT_PUBLIC_DATA_LAYOUT;
    process.env.NEXT_PUBLIC_COS_BASE = COS_BASE;
    let mod!: typeof import('../cos-storage');
    await jest.isolateModulesAsync(async () => { mod = await import('../cos-storage'); });
    if (prevLayout === undefined) delete process.env.NEXT_PUBLIC_DATA_LAYOUT; else process.env.NEXT_PUBLIC_DATA_LAYOUT = prevLayout;
    if (prevBase === undefined) delete process.env.NEXT_PUBLIC_COS_BASE; else process.env.NEXT_PUBLIC_COS_BASE = prevBase;
    return mod;
}

type WithLineage = { getLineageGraph?: (id: string) => Promise<unknown> };

describe('cos-storage：getLineageGraph', () => {
    let originalFetch: typeof fetch;
    const hadTimeout = typeof AbortSignal.timeout === 'function';
    beforeEach(() => {
        originalFetch = global.fetch;
        // book-index-ui 的 fetchJson 用 AbortSignal.timeout；jsdom 里没有，缺了会被它的 catch 吞成 null
        if (!hadTimeout) (AbortSignal as unknown as { timeout: () => AbortSignal }).timeout = () => new AbortController().signal;
    });
    afterEach(() => {
        global.fetch = originalFetch;
        if (!hadTimeout) delete (AbortSignal as unknown as { timeout?: unknown }).timeout;
    });

    function mockFetch(detail: (url: string) => Response) {
        const calls: string[] = [];
        global.fetch = jest.fn().mockImplementation(async (url: string) => {
            calls.push(url);
            if (url.includes('/latest.json')) return jsonResponse({ commitId: 'abc123def456789' });
            if (url.includes('/lineage_graph.json')) return jsonResponse(GRAPH);
            if (url.includes('/entry/')) return detail(url);
            return jsonResponse({}, false, 404);
        }) as unknown as typeof fetch;
        return calls;
    }

    it('详情没有 version_graph：不取 lineage_graph.json，返回 null', async () => {
        const calls = mockFetch(() => jsonResponse({ id: 'd59f20aowb9c', type: 'work' }));
        const { createCosStorage } = await freshCosStorage();
        const storage = createCosStorage() as unknown as WithLineage;
        expect(await storage.getLineageGraph!('d59f20aowb9c')).toBeNull();
        expect(calls.filter((u) => u.includes('lineage_graph.json'))).toHaveLength(0);
    });

    it('详情有 version_graph：照常取谱系图', async () => {
        const calls = mockFetch(() => jsonResponse({ id: 'd59f20aowb9c', type: 'work', version_graph: { enabled: true } }));
        const { createCosStorage } = await freshCosStorage();
        const storage = createCosStorage() as unknown as WithLineage;
        const g = await storage.getLineageGraph!('d59f20aowb9c'); expect(g).toEqual(GRAPH);
        expect(calls.filter((u) => u.includes('lineage_graph.json'))).toHaveLength(1);
    });

    it('打包写了 has_lineage_graph：以它为准（false 不取，true 即使没有 version_graph 也取）', async () => {
        for (const [flag, expected] of [[false, 0], [true, 1]] as const) {
            const calls = mockFetch(() => jsonResponse({ id: 'd59f20aowb9c', type: 'work', has_lineage_graph: flag, ...(flag ? {} : { version_graph: { enabled: true } }) }));
            const { createCosStorage } = await freshCosStorage();
            const storage = createCosStorage() as unknown as WithLineage;
            await storage.getLineageGraph!('d59f20aowb9c');
            expect(calls.filter((u) => u.includes('lineage_graph.json'))).toHaveLength(expected);
        }
    });

    it('详情取不到（404）：照旧去取谱系图，不因判断失败丢图', async () => {
        const calls = mockFetch(() => jsonResponse({}, false, 404));
        const { createCosStorage } = await freshCosStorage();
        const storage = createCosStorage() as unknown as WithLineage;
        const g = await storage.getLineageGraph!('d59f20aowb9c'); expect(g).toEqual(GRAPH);
        expect(calls.filter((u) => u.includes('lineage_graph.json'))).toHaveLength(1);
    });
});
