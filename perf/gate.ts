/**
 * 夜间性能门槛（overview#280 T2）：读 runner 产出的 out/latest.json，按 thresholds.json 判定；
 * 另外单独量「条目页缓存命中首字节」。超标退出码 1，并写 out/gate.json、out/gate.md
 * （CI 里再据此开单，见 .github/workflows/test.yml 的 perf-prod）。
 *
 * 用法：tsx gate.ts [--target=<站点，默认正式站>] [--out=out] [--thresholds=thresholds.json]
 *
 * 阅读页（GUJI-628 防退化）：先由 reader-probe.mjs 跑出 out/reader/<档>-r1.json（a＝桌面不节流、c＝手机＋CPU6x），
 * 这里按 thresholds.json 的 reader 段判「正文进入视口」「最长任务」与「禁止的请求」（如手机档取 cord）。
 * 探针结果缺失或没量到正文算超标：门槛失效比慢更糟。
 *
 * 首字节：GET 同一个干净条目地址若干次（Node fetch，取到响应头的时刻），只统计响应头
 * `EO-Cache-Status: Cache Hit` 的样本，取中位数。命中样本不足（缓存没热起来、被别的层挡了）不算超标，
 * 报「样本不足」为警告：门槛判的是命中路径的速度，不是命中率。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_ORIGIN } from '../config/hosts.mjs';

export interface ReaderLimit {
    /** 探针档的文件名前缀（reader-probe.mjs 的 prof.name），如 a-fast、c-mobile-cpu6 */
    probe: string;
    charInViewMs: number;
    maxLongTaskMs: number;
    /** 这些正则命中任何一个请求地址就算超标 */
    forbidRequests?: string[];
}

export interface Thresholds {
    lcpMs: Record<string, number>;
    itemTtfb: { path: string; samples: number; minHits: number; medianMs: number };
    reader?: { url: string; limits: ReaderLimit[] };
}

/** reader-probe.mjs 结果里门槛用得到的字段 */
export interface ReaderProbeLite {
    timing: { charInView: number | null };
    longTasksLoad: { top: { d: number }[] };
    requests: { url: string }[];
}

export interface RunLite {
    scenarioId: string;
    profileName: string;
    timing: { lcp: number | null; cls?: number | null };
    errors: string[];
}

export interface Breach {
    kind: 'lcp' | 'ttfb' | 'run-error' | 'reader';
    subject: string;
    actual: number | null;
    limit: number | null;
    message: string;
}

export interface GateResult {
    ok: boolean;
    breaches: Breach[];
    warnings: string[];
    lcp: { scenarioId: string; lcpMs: number | null; limitMs: number }[];
    ttfb: { hits: number; samples: number; medianMs: number | null; limitMs: number; values: number[] } | null;
    reader?: { probe: string; charInViewMs: number | null; maxLongTaskMs: number | null; limit: ReaderLimit }[];
}

export function median(xs: number[]): number | null {
    if (xs.length === 0) return null;
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** LCP 判定：只看 fast 档；场景没跑成（有错误、没观测到 LCP）算超标——门槛失效比慢更糟 */
export function judgeLcp(runs: RunLite[], t: Thresholds): Pick<GateResult, 'breaches' | 'warnings' | 'lcp'> {
    const breaches: Breach[] = [];
    const warnings: string[] = [];
    const lcp: GateResult['lcp'] = [];
    for (const [id, limit] of Object.entries(t.lcpMs)) {
        const run = runs.find((r) => r.scenarioId === id && r.profileName === 'fast');
        if (!run) {
            breaches.push({ kind: 'run-error', subject: id, actual: null, limit, message: `${id}：报告里没有 fast 档的这个场景（没跑？）` });
            lcp.push({ scenarioId: id, lcpMs: null, limitMs: limit });
            continue;
        }
        lcp.push({ scenarioId: id, lcpMs: run.timing.lcp, limitMs: limit });
        if (run.errors.length > 0) {
            breaches.push({ kind: 'run-error', subject: id, actual: null, limit, message: `${id}：场景出错：${run.errors.join('; ')}` });
        } else if (run.timing.lcp == null) {
            breaches.push({ kind: 'run-error', subject: id, actual: null, limit, message: `${id}：没有观测到 LCP` });
        } else if (run.timing.lcp > limit) {
            breaches.push({ kind: 'lcp', subject: id, actual: run.timing.lcp, limit, message: `${id}：LCP ${Math.round(run.timing.lcp)}ms 超过 ${limit}ms` });
        }
    }
    return { breaches, warnings, lcp };
}

/** 布局抖动（CLS）：先只警告不判红。Google 的「差」线是 0.25；只看 fast 档、门槛表里列出的场景 */
export const CLS_POOR = 0.25;
export function clsWarnings(runs: RunLite[], t: Thresholds): string[] {
    const out: string[] = [];
    for (const id of Object.keys(t.lcpMs)) {
        const cls = runs.find((r) => r.scenarioId === id && r.profileName === 'fast')?.timing.cls;
        if (cls != null && cls > CLS_POOR) out.push(`${id}：CLS ${cls} 超过 ${CLS_POOR}（Google 的「差」线；暂只警告）`);
    }
    return out;
}

/** 阅读页判定：每档一个探针结果（null＝没跑出来） */
export function judgeReader(results: Record<string, ReaderProbeLite | null>, limits: ReaderLimit[]): { breaches: Breach[]; rows: NonNullable<GateResult['reader']> } {
    const breaches: Breach[] = [];
    const rows: NonNullable<GateResult['reader']> = [];
    for (const limit of limits) {
        const r = results[limit.probe] ?? null;
        const inView = r?.timing?.charInView ?? null;
        const maxLt = r ? Math.max(0, ...(r.longTasksLoad?.top ?? []).map((t) => t.d)) : null;
        rows.push({ probe: limit.probe, charInViewMs: inView, maxLongTaskMs: maxLt, limit });
        const sub = `reader:${limit.probe}`;
        if (!r) { breaches.push({ kind: 'run-error', subject: sub, actual: null, limit: null, message: `阅读页 ${limit.probe}：没有探针结果（reader-probe.mjs 没跑成？）` }); continue; }
        if (inView == null) breaches.push({ kind: 'run-error', subject: sub, actual: null, limit: limit.charInViewMs, message: `阅读页 ${limit.probe}：没量到正文进入视口` });
        else if (inView > limit.charInViewMs) breaches.push({ kind: 'reader', subject: sub, actual: inView, limit: limit.charInViewMs, message: `阅读页 ${limit.probe}：正文进入视口 ${Math.round(inView)}ms 超过 ${limit.charInViewMs}ms` });
        if (maxLt != null && maxLt > limit.maxLongTaskMs) breaches.push({ kind: 'reader', subject: sub, actual: maxLt, limit: limit.maxLongTaskMs, message: `阅读页 ${limit.probe}：最长任务 ${Math.round(maxLt)}ms 超过 ${limit.maxLongTaskMs}ms` });
        for (const pat of limit.forbidRequests ?? []) {
            const re = new RegExp(pat);
            const hit = (r.requests ?? []).find((q) => re.test(q.url));
            if (hit) breaches.push({ kind: 'reader', subject: sub, actual: null, limit: null, message: `阅读页 ${limit.probe}：不该有的请求 ${hit.url}（规则 /${pat}/）` });
        }
    }
    return { breaches, rows };
}

export interface TtfbSample {
    ms: number;
    cacheStatus: string | null;
    status: number;
}

/** 首字节判定：只算 Cache Hit 样本的中位数 */
export function judgeTtfb(samples: TtfbSample[], t: Thresholds['itemTtfb']): { breach: Breach | null; warning: string | null; info: NonNullable<GateResult['ttfb']> } {
    const hits = samples.filter((s) => s.status === 200 && /hit/i.test(s.cacheStatus ?? '') && !/miss/i.test(s.cacheStatus ?? ''));
    const values = hits.map((h) => Math.round(h.ms));
    const med = median(values);
    const info = { hits: hits.length, samples: samples.length, medianMs: med, limitMs: t.medianMs, values };
    const bad = samples.filter((s) => s.status !== 200);
    if (bad.length === samples.length) {
        return { breach: { kind: 'ttfb', subject: t.path, actual: null, limit: t.medianMs, message: `${t.path}：全部 ${samples.length} 次请求都不是 200（${[...new Set(bad.map((b) => b.status))].join('/')}）` }, warning: null, info };
    }
    if (hits.length < t.minHits) {
        return { breach: null, warning: `${t.path}：${samples.length} 次里只有 ${hits.length} 次 Cache Hit（要 ≥${t.minHits}），首字节门槛本次未判`, info };
    }
    if (med !== null && med > t.medianMs) {
        return { breach: { kind: 'ttfb', subject: t.path, actual: med, limit: t.medianMs, message: `${t.path}：缓存命中首字节中位数 ${med}ms 超过 ${t.medianMs}ms（${values.join('/')}）` }, warning: null, info };
    }
    return { breach: null, warning: null, info };
}

async function probeTtfb(target: string, t: Thresholds['itemTtfb']): Promise<TtfbSample[]> {
    const out: TtfbSample[] = [];
    const url = new URL(t.path, target).toString();
    for (let i = 0; i < t.samples; i++) {
        const t0 = performance.now();
        const res = await fetch(url, { headers: { 'accept-encoding': 'gzip, br', 'user-agent': 'kyg-perf-gate/1' }, redirect: 'manual' });
        const ms = performance.now() - t0; // fetch 在收到响应头时 resolve
        out.push({ ms, cacheStatus: res.headers.get('eo-cache-status'), status: res.status });
        await res.arrayBuffer().catch(() => {});
        await new Promise((r) => setTimeout(r, 300));
    }
    return out;
}

export function renderMarkdown(target: string, r: GateResult): string {
    const L: string[] = [`# 夜间性能门槛 — ${target}`, '', r.ok ? '**通过**' : `**未通过**（${r.breaches.length} 项）`, ''];
    L.push('| 场景（fast 档） | LCP | 门槛 |', '|---|---|---|');
    for (const x of r.lcp) L.push(`| \`${x.scenarioId}\` | ${x.lcpMs == null ? '—' : `${Math.round(x.lcpMs)} ms`} | ${x.limitMs} ms |`);
    if (r.ttfb) {
        L.push('', `条目页缓存命中首字节：${r.ttfb.hits}/${r.ttfb.samples} 次命中，中位数 ${r.ttfb.medianMs == null ? '—' : `${r.ttfb.medianMs} ms`}（门槛 ${r.ttfb.limitMs} ms）；样本 ${r.ttfb.values.join('/') || '—'}`);
    }
    if (r.reader?.length) {
        L.push('', '| 阅读页档 | 正文进入视口 | 门槛 | 最长任务 | 门槛 |', '|---|---|---|---|---|');
        const ms = (v: number | null) => (v == null ? '—' : `${Math.round(v)} ms`);
        for (const x of r.reader) L.push(`| \`${x.probe}\` | ${ms(x.charInViewMs)} | ${x.limit.charInViewMs} ms | ${ms(x.maxLongTaskMs)} | ${x.limit.maxLongTaskMs} ms |`);
    }
    if (r.breaches.length) L.push('', '## 超标', '', ...r.breaches.map((b) => `- ${b.message}`));
    if (r.warnings.length) L.push('', '## 警告', '', ...r.warnings.map((w) => `- ${w}`));
    return L.join('\n') + '\n';
}

async function main() {
    const here = dirname(fileURLToPath(import.meta.url));
    const arg = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;
    const target = arg('target', SITE_ORIGIN);
    const outDir = resolve(arg('out', resolve(here, 'out')));
    const thresholds: Thresholds = JSON.parse(await readFile(resolve(arg('thresholds', resolve(here, 'thresholds.json'))), 'utf-8'));
    const report = JSON.parse(await readFile(resolve(outDir, 'latest.json'), 'utf-8')) as { runs: RunLite[] };

    const lcp = judgeLcp(report.runs, thresholds);
    const breaches = [...lcp.breaches];
    const warnings = [...lcp.warnings, ...clsWarnings(report.runs, thresholds)];
    let ttfbInfo: GateResult['ttfb'] = null;
    try {
        const j = judgeTtfb(await probeTtfb(target, thresholds.itemTtfb), thresholds.itemTtfb);
        ttfbInfo = j.info;
        if (j.breach) breaches.push(j.breach);
        if (j.warning) warnings.push(j.warning);
    } catch (e: any) {
        breaches.push({ kind: 'ttfb', subject: thresholds.itemTtfb.path, actual: null, limit: thresholds.itemTtfb.medianMs, message: `首字节探测失败：${e?.message ?? e}` });
    }

    let readerRows: GateResult['reader'];
    if (thresholds.reader) {
        const results: Record<string, ReaderProbeLite | null> = {};
        for (const l of thresholds.reader.limits) {
            results[l.probe] = await readFile(resolve(outDir, 'reader', `${l.probe}-r1.json`), 'utf-8').then((t) => JSON.parse(t) as ReaderProbeLite).catch(() => null);
        }
        const j = judgeReader(results, thresholds.reader.limits);
        breaches.push(...j.breaches);
        readerRows = j.rows;
    }

    const result: GateResult = { ok: breaches.length === 0, breaches, warnings, lcp: lcp.lcp, ttfb: ttfbInfo, ...(readerRows ? { reader: readerRows } : {}) };
    await mkdir(outDir, { recursive: true });
    await writeFile(resolve(outDir, 'gate.json'), JSON.stringify(result, null, 2));
    const md = renderMarkdown(target, result);
    await writeFile(resolve(outDir, 'gate.md'), md);
    console.log(md);
    process.exit(result.ok ? 0 : 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((e) => { console.error(e); process.exit(2); });
