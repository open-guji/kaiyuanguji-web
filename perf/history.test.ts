import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRow, percentile } from './history.ts';

test('percentile', () => {
    assert.equal(percentile([], 90), null);
    assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
    assert.equal(percentile([175, 174, 2251, 1918, 5889, 3538, 176, 1877], 90), 5889);
});

test('buildRow：只取 fast 档，带 CLS、字节、首字节分位与阅读页', () => {
    const run = (profileName: string, lcp: number) => ({
        scenarioId: 'A1-home', profileName,
        timing: { lcp, fcp: 500, cls: 0.01, load: 2000 },
        requests: [{ encodedBytes: 1000, failed: false }, { encodedBytes: 500, failed: true }],
        errors: [],
    });
    const row = buildRow('https://x', new Date('2026-12-21T08:00:00Z'), [run('fast', 1800), run('slow-4g', 9000)], {
        ok: false,
        ttfb: { hits: 3, samples: 4, medianMs: 1000, values: [100, 1000, 2000] },
        reader: [{ probe: 'a-fast', charInViewMs: 6000, maxLongTaskMs: 100 }],
    });
    assert.equal(row.date, '2026-12-21');
    assert.deepEqual(row.scenarios['A1-home'], { lcp: 1800, fcp: 500, cls: 0.01, load: 2000, bytes: 1000, requests: 2, errors: 0 });
    assert.deepEqual(row.itemTtfb, { hits: 3, samples: 4, medianMs: 1000, p90Ms: 2000, values: [100, 1000, 2000] });
    assert.deepEqual(row.reader['a-fast'], { charInViewMs: 6000, maxLongTaskMs: 100 });
    assert.equal(row.gateOk, false);
});

test('没有 gate.json 也能出行', () => {
    const row = buildRow('https://x', new Date('2026-12-21T08:00:00Z'), [], null);
    assert.equal(row.gateOk, null);
    assert.equal(row.itemTtfb, null);
});
