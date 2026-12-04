import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runProofingSmoke } from './proofing-smoke.mjs';

const doc = { cells: [{ cell: '1:1:1' }] };

const mk = (files) => async (url) => {
    const body = files[url];
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404 };
};

test('冒烟：待审格取不到报出来；空章不看；不查图', async () => {
    const files = {
        'B/proof/index.json': { books: { bk: { '004': { n: 1 }, '005': { n: 10 }, '001': { n: 0 } } } },
        'S/api/pending?book=bk&vol=004': doc,
    };
    const seen = [];
    const fetchFn = async (url, o) => { seen.push(url); return mk(files)(url, o); };
    const r = await runProofingSmoke({ base: 'B', site: 'S', fetchFn });
    assert.equal(r.lists, 1);
    assert.deepEqual(r.problems, ['bk/005 待审格 404']);
    assert.ok(seen.every((u) => !u.includes('.webp')));
});

test('冒烟 only：范围外章节只告警、不算失败', async () => {
    const files = {
        'B/proof/index.json': { books: { bk: { '004': { n: 1 }, '005': { n: 10 } } } },
        'S/api/pending?book=bk&vol=004': doc,
    };
    const r = await runProofingSmoke({ base: 'B', site: 'S', fetchFn: mk(files), only: (e) => e.chap === '004' });
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.warnings, ['bk/005 待审格 404']);
});

test('冒烟：index.json 取不到就是问题', async () => {
    const r = await runProofingSmoke({ base: 'B', site: 'S', fetchFn: mk({}) });
    assert.deepEqual(r.problems, ['proof/index.json 404']);
});
