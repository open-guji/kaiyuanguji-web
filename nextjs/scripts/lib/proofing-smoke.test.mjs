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

test('sample：只取 sample 章，按 rotate 轮转，连续几轮覆盖全部章', async () => {
    const idx = { books: { bk: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`00${i + 1}`, { n: 1 }])) } };
    const seen = [];
    const fetchFn = async (url) => {
        if (url.endsWith('/proof/index.json')) return { ok: true, status: 200, json: async () => idx };
        seen.push(new URL(url).searchParams.get('vol'));
        return { ok: true, status: 200 };
    };
    const all = new Set();
    for (let rotate = 0; rotate < 3; rotate++) {
        seen.length = 0;
        const r = await runProofingSmoke({ base: 'http://b', site: 'http://s', fetchFn, concurrency: 2, sample: 3, rotate });
        assert.equal(r.lists, 3);
        assert.equal(seen.length, 3);
        seen.forEach((v) => all.add(v));
    }
    assert.equal(all.size, 7);
});
