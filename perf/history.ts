/**
 * 夜间性能历史（性能监控方案 层 2）：把一晚的结果压成一行 JSON（out/history-row.json），
 * CI 再把它追加到仓库 perf-data 分支的 history/<日期>.json，长期留存、画趋势、做「比近 7 晚恶化」的相对门槛。
 * 工件只留 30 天，所以不能只靠工件。
 *
 * 用法：tsx history.ts [--out=out] [--target=…]
 * 输入：out/latest.json（runner）、out/gate.json（gate.ts，可缺）、out/reader/*.json（reader-probe，可缺）
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface HistoryRow {
    date: string; // UTC 日期
    at: string;
    target: string;
    /** 场景 → fast 档指标；没跑出来的字段为 null */
    scenarios: Record<string, { lcp: number | null; fcp: number | null; cls: number | null; load: number | null; bytes: number; requests: number; errors: number }>;
    itemTtfb: { hits: number; samples: number; medianMs: number | null; p90Ms: number | null; values: number[] } | null;
    reader: Record<string, { charInViewMs: number | null; maxLongTaskMs: number | null }>;
    gateOk: boolean | null;
}

export function percentile(xs: number[], p: number): number | null {
    if (xs.length === 0) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

interface RunIn {
    scenarioId: string;
    profileName: string;
    timing: { lcp: number | null; fcp: number | null; cls?: number | null; load: number | null };
    requests: { encodedBytes: number; failed: boolean }[];
    errors: string[];
}
interface GateIn {
    ok: boolean;
    ttfb: { hits: number; samples: number; medianMs: number | null; values: number[] } | null;
    reader?: { probe: string; charInViewMs: number | null; maxLongTaskMs: number | null }[];
}

export function buildRow(target: string, at: Date, runs: RunIn[], gate: GateIn | null): HistoryRow {
    const scenarios: HistoryRow['scenarios'] = {};
    for (const r of runs.filter((x) => x.profileName === 'fast')) {
        scenarios[r.scenarioId] = {
            lcp: r.timing.lcp, fcp: r.timing.fcp, cls: r.timing.cls ?? null, load: r.timing.load,
            bytes: r.requests.filter((q) => !q.failed).reduce((s, q) => s + q.encodedBytes, 0),
            requests: r.requests.length, errors: r.errors.length,
        };
    }
    const reader: HistoryRow['reader'] = {};
    for (const x of gate?.reader ?? []) reader[x.probe] = { charInViewMs: x.charInViewMs, maxLongTaskMs: x.maxLongTaskMs };
    return {
        date: at.toISOString().slice(0, 10),
        at: at.toISOString(),
        target,
        scenarios,
        itemTtfb: gate?.ttfb ? { hits: gate.ttfb.hits, samples: gate.ttfb.samples, medianMs: gate.ttfb.medianMs, p90Ms: percentile(gate.ttfb.values, 90), values: gate.ttfb.values } : null,
        reader,
        gateOk: gate ? gate.ok : null,
    };
}

async function readJson<T>(path: string): Promise<T | null> {
    try { return JSON.parse(await readFile(path, 'utf-8')) as T; } catch { return null; }
}

async function main() {
    const here = dirname(fileURLToPath(import.meta.url));
    const arg = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;
    const outDir = resolve(arg('out', resolve(here, 'out')));
    const report = await readJson<{ target: string; runs: RunIn[] }>(resolve(outDir, 'latest.json'));
    if (!report) throw new Error('没有 out/latest.json：runner 没跑成');
    const gate = await readJson<GateIn>(resolve(outDir, 'gate.json'));
    const row = buildRow(arg('target', report.target), new Date(), report.runs, gate);
    await writeFile(resolve(outDir, 'history-row.json'), JSON.stringify(row) + '\n', 'utf-8');
    console.log(`✓ ${resolve(outDir, 'history-row.json')}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    main().catch((e) => { console.error(e); process.exit(1); });
}
