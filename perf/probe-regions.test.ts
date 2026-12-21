import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore .mjs 无类型声明
import { toRow, summarize, median, targets } from './probe-regions.mjs';

const T = { id: 'item', host: 'h', path: '/' };
const ok = (cc: string, firstByte: number, cache: string) => ({
    probe: { country: cc, city: 'x', asn: 1 },
    result: { status: 'finished', statusCode: 200, timings: { firstByte, total: firstByte + 10 }, headers: { 'eo-cache-status': cache } },
});

test('toRow：成功、HTTP 错误、探针自己失败都有行', () => {
    assert.deepEqual(toRow(T, ok('CN', 2000, 'Cache Miss')), { t: 'item', cc: 'CN', city: 'x', asn: 1, ok: true, status: 200, ttfb: 2000, total: 2010, cache: 'Cache Miss', err: null });
    const e522 = toRow(T, { probe: { country: 'US' }, result: { status: 'finished', statusCode: 522, timings: { firstByte: 10000 }, headers: {} } });
    assert.equal(e522.ok, false);
    assert.equal(e522.status, 522);
    const failed = toRow(T, { probe: { country: 'DE' }, result: { status: 'failed', rawOutput: 'connect ETIMEDOUT' } });
    assert.equal(failed.ok, false);
    assert.equal(failed.err, 'connect ETIMEDOUT');
});

test('summarize：按 目标×国家 汇总中位首字节、失败、未命中、5xx', () => {
    const rows = [toRow(T, ok('CN', 1000, 'Cache Miss')), toRow(T, ok('CN', 3000, 'Cache Hit')), toRow(T, { probe: { country: 'CN' }, result: { status: 'finished', statusCode: 522, timings: { firstByte: 9000 }, headers: {} } })];
    const [s] = summarize(rows);
    assert.equal(s.n, 3);
    assert.equal(s.fail, 1);
    assert.equal(s.s5xx, 1);
    assert.equal(s.miss, 1);
    assert.equal(s.hit, 1);
    assert.equal(s.ttfbMedian, 3000);
});

test('median 与 targets', () => {
    assert.equal(median([]), null);
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(targets('https://example.com').find((t: any) => t.id === 'home').host, 'example.com');
});
