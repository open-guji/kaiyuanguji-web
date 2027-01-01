#!/usr/bin/env node
/** build-site-stats.test.mjs — site-stats.json 的脚本单测（不进 jest）。用法：node --test scripts/build-site-stats.test.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSiteStats, catalogStats, countIndex } from './build-site-stats.mjs';
import { isBookWork } from './lib/work-kind.mjs';

const index = {
    works: {
        a: { id: 'a', has_text: true },
        b: { id: 'b', subtype: 'book', has_image: true },
        c: { id: 'c', subtype: 'poem' },
        d: { id: 'd', subtype: 'article', has_text: true },
        e: { id: 'e', subtype: ' ' },
    },
    books: { x: {}, y: {} },
    collections: { k: {} },
    entities: { p: {}, q: {}, r: {} },
};

test('isBookWork：subtype 缺省、空白、book 是书；其余是单篇', () => {
    assert.deepEqual(['', 'book', undefined, ' '].map((s) => isBookWork({ subtype: s })), [true, true, true, true]);
    assert.deepEqual(['article', 'poem'].map((s) => isBookWork({ subtype: s })), [false, false]);
    assert.equal(isBookWork(null), true);
});

test('countIndex：书与单篇分开数，有文本／有书影，四类总数', () => {
    assert.deepEqual(countIndex(index), {
        works: { books: 3, pieces: 2, total: 5, bySubtype: { poem: 1, article: 1 } },
        editions: 2, collections: 1, entities: 3,
        resources: { hasText: 2, hasImage: 1 },
    });
});

test('countIndex：传了 hasText 判定就以它为准，不看条目上的 has_text 源标志', () => {
    const r = countIndex(index, (w) => w.id === 'b');
    assert.equal(r.resources.hasText, 1);
    assert.equal(countIndex(index, () => false).resources.hasText, 0);
});

test('catalogStats：四部书数／总数／二级类数，未分类单列；空树给空', () => {
    const tree = [
        { id: 'j', label: '經部', count: 10, books: 4, children: [{ id: 'j1' }, { id: 'j2' }] },
        { id: 'unclassified', label: '未分類', count: 5, books: 1 },
    ];
    assert.deepEqual(catalogStats(tree), { bu: [{ id: 'j', label: '經部', books: 4, total: 10, classes: 2 }], unclassified: 1 });
    assert.deepEqual(catalogStats(null), { bu: [], unclassified: 0 });
});

test('buildSiteStats：上游 stats.json 有就以它为准，没有用索引；text 缺省为 null', () => {
    const base = buildSiteStats({ index, upstream: null, tree: null, loss: null, text: null });
    assert.equal(base.works.books, 3);
    assert.equal(base.editions, 2);
    assert.equal(base.text, null);
    assert.equal(base.loss, null);
    const up = buildSiteStats({
        index, tree: null, loss: { extant: 1, partially_extant: 0, lost: 0, unknown: 0 },
        upstream: { work: 911812, work_by_subtype: { book: 259023, poem: 424860 }, book: 428776, collection: 3000, entity: 177362 },
        text: { text_book: 7, text_char: 5537641 },
    });
    assert.deepEqual(up.works, { books: 259023, pieces: 652789, total: 911812, bySubtype: { poem: 424860 } });
    assert.deepEqual([up.editions, up.collections, up.entities], [428776, 3000, 177362]);
    assert.deepEqual(up.text, { books: 7, chars: 5537641 });
});

test('countIndex：现代研究著作（modern_study）不进作品数、单篇数、subtype 直方图、有文本／有书影', () => {
    const withModern = { ...index, works: { ...index.works, m: { id: 'm', subtype: 'modern_study', has_text: true, has_image: true } } };
    assert.deepEqual(countIndex(withModern), countIndex(index));
});
