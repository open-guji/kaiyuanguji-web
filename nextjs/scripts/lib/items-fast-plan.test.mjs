/** 用法：node --test scripts/lib/items-fast-plan.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { planBookSync, mergeVersShard, groupByShard, fastCacheKey, fastLatest } from './items-fast-plan.mjs';
import { buildBookVersionShards } from './book-versions.mjs';

const m = (o) => new Map(Object.entries(o));
const A = 'a'.repeat(32), B = 'b'.repeat(32);

test('planBookSync：md5 相同跳过；不同、远端没有、远端是分块（无法确认）都传；远端多出的删', () => {
    const local = m({ 'manifest.json': { md5: A }, 'default/001.txt': { md5: B }, 'default/002.txt': { md5: A }, 'big.json': { md5: A }, 'new.json': { md5: A } });
    const remote = m({ 'manifest.json': A, 'default/001.txt': A, 'default/002.txt': A, 'big.json': 'mp:2000000', 'old.json': A });
    const r = planBookSync(local, remote);
    assert.deepEqual(r.upload, ['big.json', 'default/001.txt', 'new.json']);
    assert.deepEqual(r.remove, ['old.json']);
});

test('planBookSync：远端一个都没有 → 全传；本地一个都没有（整本撤下）→ 全删', () => {
    assert.deepEqual(planBookSync(m({ 'a': { md5: A } }), m({})).upload, ['a']);
    assert.deepEqual(planBookSync(m({}), m({ 'a': A, 'b': B })).remove, ['a', 'b']);
});

test('mergeVersShard：与全量的 buildBookVersionShards 逐字节同格式；改、增、删', () => {
    const full = buildBookVersionShards(new Map([['aaaaaaaa01', 'v1'], ['bbbbbbbb01', 'v2'], ['cccccccc01', 'v3']])).get('01');
    // 从只有 a、c 的旧分片出发，快路径加上 b、把 c 换版本
    const old = buildBookVersionShards(new Map([['aaaaaaaa01', 'v1'], ['cccccccc01', 'old']])).get('01');
    assert.equal(mergeVersShard(old, m({ bbbbbbbb01: 'v2', cccccccc01: 'v3' })), full);
    assert.equal(mergeVersShard(null, m({ aaaaaaaa01: 'v1' })), buildBookVersionShards(new Map([['aaaaaaaa01', 'v1']])).get('01'));
    assert.equal(mergeVersShard(full, m({ bbbbbbbb01: null })), buildBookVersionShards(new Map([['aaaaaaaa01', 'v1'], ['cccccccc01', 'v3']])).get('01'));
    assert.equal(mergeVersShard(full, m({ aaaaaaaa01: null, bbbbbbbb01: null, cccccccc01: null })), null);
    assert.throws(() => mergeVersShard('{"version":9,"books":{}}', m({})), /格式/);
});

test('groupByShard：按 id 末 2 位分组；太短的 id 单列', () => {
    const { groups, unshardable } = groupByShard(m({ aaaaaaaa01: 'x', bbbbbbbb01: null, cccccccc02: 'y', z: 'q' }));
    assert.deepEqual([...groups.keys()].sort(), ['01', '02']);
    assert.equal(groups.get('01').size, 2);
    assert.deepEqual(unshardable, ['z']);
});

test('fastCacheKey：同输入同输出、与输入顺序无关；旧键、commit、任一书的版本变了键就变', () => {
    const c1 = m({ a: 'v1', b: null });
    const k = fastCacheKey('old', 'T'.repeat(40), c1);
    assert.match(k, /^[0-9a-f]{16}$/);
    assert.equal(k, fastCacheKey('old', 'T'.repeat(40), m({ b: null, a: 'v1' })));
    assert.notEqual(k, fastCacheKey('old2', 'T'.repeat(40), c1));
    assert.notEqual(k, fastCacheKey('old', 'U'.repeat(40), c1));
    assert.notEqual(k, fastCacheKey('old', 'T'.repeat(40), m({ a: 'v2', b: null })));
});

test('fastLatest：只推进 textCommitId／cacheKey／时间，其余不动，contentDigest 去掉，记 fastFrom', () => {
    const old = { commitId: 'abc', fullCommitId: 'abc'.repeat(13).slice(0, 40), productionCommitId: 'p', textCommitId: 'old', cacheKey: 'K0', contentDigest: 'd', bundleDate: 'x' };
    const n = fastLatest(old, { cacheKey: 'K1', textCommit: 'new', now: new Date('2026-12-08T00:00:00Z') });
    assert.deepEqual(n, { commitId: 'abc', fullCommitId: old.fullCommitId, productionCommitId: 'p', textCommitId: 'new', cacheKey: 'K1', bundleDate: '2026-12-08T00:00:00.000Z', fastFrom: 'K0' });
    assert.equal(old.cacheKey, 'K0');
});

test('fastLatest：heldVolumes 给了就写（含空数组＝全部解除），不给就沿用线上的', () => {
    const old = { cacheKey: 'K0', textCommitId: 'old', heldVolumes: [{ book: 'b1', vol: '09', pin: 'p' }] };
    assert.deepEqual(fastLatest(old, { cacheKey: 'K1', textCommit: 'n' }).heldVolumes, old.heldVolumes);
    assert.deepEqual(fastLatest(old, { cacheKey: 'K1', textCommit: 'n', heldVolumes: [] }).heldVolumes, []);
    const held = [{ book: 'b2', vol: '12', pin: 'q' }];
    assert.deepEqual(fastLatest(old, { cacheKey: 'K1', textCommit: 'n', heldVolumes: held }).heldVolumes, held);
});
