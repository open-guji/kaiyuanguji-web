/**
 * md5-pool.test.mjs — 多线程 md5 与逐个同步算逐位相同（含超过一个批次、读不了的文件）。
 * 用法：node --test scripts/lib/md5-pool.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { md5Files, MIN_PARALLEL } from './md5-pool.mjs';

const ref = (s) => createHash('md5').update(s).digest('hex');

test('多线程结果与同步算的逐位相同，顺序不乱（文件数跨过多个批次）', async () => {
    const d = mkdtempSync(join(tmpdir(), 'md5p-'));
    const n = MIN_PARALLEL * 2 + 37;
    const paths = [];
    for (let i = 0; i < n; i++) { const p = join(d, `f${i}`); writeFileSync(p, i % 7 === 0 ? '' : `内容-${i}`); paths.push(p); }
    const got = await md5Files(paths, { workers: 3 });
    assert.equal(got.length, n);
    for (let i = 0; i < n; i++) assert.equal(got[i], ref(i % 7 === 0 ? '' : `内容-${i}`), `第 ${i} 个`);
});

test('小批量与 workers=1 走同步路径，结果相同', async () => {
    const d = mkdtempSync(join(tmpdir(), 'md5p-'));
    const p = join(d, 'a'); writeFileSync(p, 'hello');
    assert.deepEqual(await md5Files([p]), [ref('hello')]);
    assert.deepEqual(await md5Files([p], { workers: 1 }), [ref('hello')]);
    assert.deepEqual(await md5Files([]), []);
});

test('读不了的文件：抛出原始错误（不吞、不挂住线程池）', async () => {
    const d = mkdtempSync(join(tmpdir(), 'md5p-'));
    const paths = [];
    for (let i = 0; i < MIN_PARALLEL + 5; i++) { const p = join(d, `f${i}`); writeFileSync(p, 'x'); paths.push(p); }
    paths[MIN_PARALLEL + 1] = join(d, 'missing');
    await assert.rejects(md5Files(paths, { workers: 2 }), /ENOENT/);
});

test('md5AllWithCache：命中缓存的不重算，未命中的算好写回缓存；结果与逐个计算相同、顺序同 files', async () => {
    const { md5AllWithCache } = await import('./h1-sync-core.mjs');
    const d = mkdtempSync(join(tmpdir(), 'md5p-'));
    const files = [];
    for (let i = 0; i < 5; i++) { const p = join(d, `f${i}`); writeFileSync(p, `c${i}`); files.push({ full: p, relative: `r/${i}`, size: 2, mtimeMs: 1000 + i }); }
    const cache = new Map([['r/1', { size: 2, mtimeMs: 1001, md5: 'cached-1' }], ['r/2', { size: 2, mtimeMs: 9999, md5: 'stale-2' }]]);
    const { localMd5, cacheHits } = await md5AllWithCache(files, cache);
    assert.equal(cacheHits, 1);
    assert.deepEqual([...localMd5.keys()], files.map((f) => f.relative));
    assert.equal(localMd5.get('r/1'), 'cached-1');
    assert.equal(localMd5.get('r/2'), ref('c2'));
    assert.equal(localMd5.get('r/0'), ref('c0'));
    assert.equal(cache.get('r/2').md5, ref('c2'));
});
