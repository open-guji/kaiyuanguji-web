/** 用法：node --test ops/tests/text-changed-items.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, parseItemPath } from '../text-changed-items.mjs';

const mod = (filename, status = 'modified') => ({ filename, status });

test('parseItemPath：分片目录是单字符，id 是第一个长度≥6 的段', () => {
    assert.deepEqual(parseItemPath('Book/s/z/v/988g89tszv/default/01.char.json'), { top: 'Book', id: '988g89tszv', dir: 'Book/s/z/v/988g89tszv', rest: 'default/01.char.json' });
    assert.deepEqual(parseItemPath('Book/v/k/0/995ejelvk0/manifest.json'), { top: 'Book', id: '995ejelvk0', dir: 'Book/v/k/0/995ejelvk0', rest: 'manifest.json' });
    assert.equal(parseItemPath('scripts/cell_uid.py'), null);
    assert.equal(parseItemPath('Book/readme.md'), null);
});

test('只改章节文本：fast，集合是涉及的书', () => {
    const r = classify([mod('Book/s/z/v/988g89tszv/default/01.char.json'), mod('Book/s/z/v/988g89tszv/default/01.cord.json'), mod('Book/v/k/0/995ejelvk0/default/001.punct.json')]);
    assert.equal(r.mode, 'fast');
    assert.deepEqual(r.ids, ['988g89tszv', '995ejelvk0']);
    assert.deepEqual(r.dirs, { '988g89tszv': 'Book/s/z/v/988g89tszv', '995ejelvk0': 'Book/v/k/0/995ejelvk0' });
});

test('scripts／docs／.claude 不进数据包：忽略；只有它们时 none', () => {
    assert.equal(classify([mod('scripts/cell_uid.py'), mod('.claude/settings.json'), mod('README.md')]).mode, 'none');
    assert.equal(classify([mod('scripts/x.py'), mod('Book/v/k/0/995ejelvk0/default/001.punct.json')]).mode, 'fast');
});

test('必须全量：manifest 变、新增删除 index.json、改名、index/、不认识的路径、变动太多', () => {
    assert.equal(classify([mod('Book/v/k/0/995ejelvk0/manifest.json')]).mode, 'full');
    assert.equal(classify([mod('Book/v/k/0/995ejelvk0/v2/index.json', 'added')]).mode, 'full');
    assert.equal(classify([mod('Book/v/k/0/995ejelvk0/default/index.json', 'modified')]).mode, 'fast');
    assert.equal(classify([{ filename: 'Book/v/k/0/995ejelvk0/default/b.json', status: 'renamed', previous_filename: 'Book/v/k/0/995ejelvk0/default/a.json' }]).mode, 'full');
    assert.equal(classify([mod('index/texts/ab.json')]).mode, 'full');
    assert.equal(classify([mod('Mystery/x.json')]).mode, 'full');
    const many = Array.from({ length: 5 }, (_, i) => mod(`Book/v/k/0/id${String(i).padStart(8, '0')}/default/a.json`));
    assert.equal(classify(many, { maxIds: 3 }).mode, 'full');
    assert.equal(classify(many, { maxIds: 5 }).mode, 'fast');
});
