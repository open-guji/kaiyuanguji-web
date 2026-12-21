import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeLcp, judgeReader, judgeTtfb, median, renderMarkdown, type ReaderLimit, type ReaderProbeLite, type RunLite, type Thresholds } from './gate.ts';

const T: Thresholds = { lcpMs: { 'A1-home': 6000, 'I1-item-page': 10000 }, itemTtfb: { path: '/item/x', samples: 5, minHits: 3, medianMs: 3000 } };
const run = (scenarioId: string, lcp: number | null, errors: string[] = [], profileName = 'fast'): RunLite => ({ scenarioId, profileName, timing: { lcp }, errors });

test('median', () => {
    assert.equal(median([]), null);
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
});

test('judgeLcp：都在门槛内 → 无超标', () => {
    const r = judgeLcp([run('A1-home', 3400), run('I1-item-page', 6700)], T);
    assert.deepEqual(r.breaches, []);
    assert.deepEqual(r.lcp.map((x) => x.lcpMs), [3400, 6700]);
});

test('judgeLcp：超标、场景出错、没观测到 LCP、没跑，都算超标；非 fast 档不算', () => {
    assert.equal(judgeLcp([run('A1-home', 6001), run('I1-item-page', 100)], T).breaches[0].kind, 'lcp');
    assert.equal(judgeLcp([run('A1-home', 100, ['networkidle timeout']), run('I1-item-page', 100)], T).breaches[0].kind, 'run-error');
    assert.equal(judgeLcp([run('A1-home', null), run('I1-item-page', 100)], T).breaches[0].kind, 'run-error');
    assert.equal(judgeLcp([run('A1-home', 100)], T).breaches.length, 1); // I1 没跑
    assert.equal(judgeLcp([run('A1-home', 99999, [], '4g'), run('A1-home', 100), run('I1-item-page', 100)], T).breaches.length, 0);
});

const s = (ms: number, cacheStatus: string | null = 'Cache Hit', status = 200) => ({ ms, cacheStatus, status });

test('judgeTtfb：只算 Cache Hit 的中位数', () => {
    const ok = judgeTtfb([s(9000, 'Cache Miss'), s(500), s(900), s(700), s(800)], T.itemTtfb);
    assert.equal(ok.breach, null);
    assert.equal(ok.info.hits, 4);
    assert.equal(ok.info.medianMs, 750);
    const bad = judgeTtfb([s(3500), s(4000), s(3200), s(100, 'Cache Miss'), s(3100)], T.itemTtfb);
    assert.equal(bad.breach?.kind, 'ttfb');
    assert.equal(bad.info.medianMs, 3350);
});

test('judgeTtfb：命中样本不足只警告；全非 200 算超标；Cache Refresh Hit 也算命中', () => {
    const few = judgeTtfb([s(9000, 'Cache Miss'), s(9000, 'Cache Miss'), s(500), s(500), s(500, null)], T.itemTtfb);
    assert.equal(few.breach, null);
    assert.match(few.warning ?? '', /只有 2 次 Cache Hit/);
    assert.equal(judgeTtfb([s(100, 'Cache Hit', 502), s(100, 'Cache Hit', 502)], T.itemTtfb).breach?.kind, 'ttfb');
    assert.equal(judgeTtfb([s(100, 'Cache Refresh Hit'), s(100, 'Cache Refresh Hit'), s(100, 'Cache Hit')], T.itemTtfb).info.hits, 3);
});

test('renderMarkdown：未通过时列出超标项', () => {
    const md = renderMarkdown('https://x', { ok: false, breaches: [{ kind: 'lcp', subject: 'A1-home', actual: 7000, limit: 6000, message: 'A1-home：LCP 7000ms 超过 6000ms' }], warnings: ['w1'], lcp: [{ scenarioId: 'A1-home', lcpMs: 7000, limitMs: 6000 }], ttfb: null });
    assert.match(md, /未通过/);
    assert.match(md, /A1-home：LCP 7000ms/);
    assert.match(md, /w1/);
});

const RL: ReaderLimit[] = [
    { probe: 'a-fast', charInViewMs: 20000, maxLongTaskMs: 400 },
    { probe: 'c-mobile-cpu6', charInViewMs: 25000, maxLongTaskMs: 2000, forbidRequests: ['\\.cord(\\.reader)?\\.json'] },
];
const probe = (inView: number | null, lts: number[], urls: string[] = []): ReaderProbeLite => ({ timing: { charInView: inView }, longTasksLoad: { top: lts.map((d) => ({ d })) }, requests: urls.map((url) => ({ url })) });

test('judgeReader：都在门槛内 → 无超标；行里记下实测值', () => {
    const r = judgeReader({ 'a-fast': probe(7000, [140, 90]), 'c-mobile-cpu6': probe(10800, [800], ['https://d/x/002.char.json?v=1']) }, RL);
    assert.deepEqual(r.breaches, []);
    assert.deepEqual(r.rows.map((x) => [x.probe, x.charInViewMs, x.maxLongTaskMs]), [['a-fast', 7000, 140], ['c-mobile-cpu6', 10800, 800]]);
});

test('judgeReader：最长任务、正文进入视口超标；手机档取了 cord（原文件或瘦身副本）；没跑出来、没量到正文都算超标', () => {
    const r = judgeReader({ 'a-fast': probe(21000, [1500]), 'c-mobile-cpu6': probe(9000, [500], ['https://d/x/002.cord.reader.json?v=1']) }, RL);
    assert.deepEqual(r.breaches.map((b) => b.kind), ['reader', 'reader', 'reader']);
    assert.match(r.breaches[2].message, /不该有的请求.*cord\.reader\.json/);
    const missing = judgeReader({ 'a-fast': probe(null, []), 'c-mobile-cpu6': null }, RL);
    assert.deepEqual(missing.breaches.map((b) => b.kind), ['run-error', 'run-error']);
});

test('renderMarkdown：有阅读页结果时出阅读页表', () => {
    const rows = judgeReader({ 'a-fast': probe(7000, [140]), 'c-mobile-cpu6': probe(10800, [800]) }, RL).rows;
    const md = renderMarkdown('https://x', { ok: true, breaches: [], warnings: [], lcp: [], ttfb: null, reader: rows });
    assert.match(md, /\| `c-mobile-cpu6` \| 10800 ms \| 25000 ms \| 800 ms \| 2000 ms \|/);
});

test('clsWarnings：只看 fast 档与门槛表里的场景，超 0.25 才警告', async () => {
    const { clsWarnings } = await import('./gate.ts');
    const t = { lcpMs: { 'A1-home': 4500 }, itemTtfb: { path: '/', samples: 1, minHits: 1, medianMs: 1 } };
    const run = (scenarioId: string, profileName: string, cls: number | null) => ({ scenarioId, profileName, timing: { lcp: 1, cls }, errors: [] });
    assert.deepEqual(clsWarnings([run('A1-home', 'fast', 0.1), run('B1', 'fast', 0.9), run('A1-home', 'slow-4g', 0.9)], t), []);
    assert.equal(clsWarnings([run('A1-home', 'fast', 0.8)], t).length, 1);
    assert.deepEqual(clsWarnings([run('A1-home', 'fast', null)], t), []);
});
