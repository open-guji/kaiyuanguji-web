import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { needsMpVerify, verifyMpObjects } from './mp-verify.mjs';

const md5 = (s) => createHash('md5').update(s).digest('hex');

test('只有「mp:大小」且与本地大小相同才需要核对', () => {
    assert.equal(needsMpVerify('mp:100', 100), true);
    assert.equal(needsMpVerify('mp:100', 101), false);
    assert.equal(needsMpVerify(md5('x'), 1), false);
    assert.equal(needsMpVerify(undefined, 1), false);
});

function io(remote) {
    return {
        head: async (key) => ({ meta: remote[key]?.meta }),
        get: async (key) => Buffer.from(remote[key].body),
    };
}

test('有元数据：相同跳过、不同重传，不下载', async () => {
    const r = await verifyMpObjects(
        [{ key: 'a', size: 3, md5: md5('aaa') }, { key: 'b', size: 3, md5: md5('bbb') }],
        { head: async (k) => ({ meta: k === 'a' ? md5('aaa') : md5('XXX') }), get: async () => { throw new Error('不该下载'); } });
    assert.deepEqual(r.same, ['a']);
    assert.deepEqual(r.upload, ['b']);
});

test('没元数据：下载比对，同大小不同内容重传（12-28 的事故场景）', async () => {
    const r = await verifyMpObjects(
        [{ key: 'old', size: 3, md5: md5('新字x') }],
        io({ old: { body: '旧字x' } }));
    assert.deepEqual(r.upload, ['old']);
    assert.deepEqual(r.backfill, []);
});

test('没元数据且内容相同：额度内补传元数据，额度外按没变', async () => {
    const items = [{ key: 'p', size: 10, md5: md5('p') }, { key: 'q', size: 10, md5: md5('q') }];
    const remote = { p: { body: 'p' }, q: { body: 'q' } };
    const r = await verifyMpObjects(items, io(remote), { backfillBudget: 10, concurrency: 1 });
    assert.deepEqual(r.upload, ['p']);
    assert.deepEqual(r.backfill, ['p']);
    assert.deepEqual(r.same, ['q']);
});

test('下载额度用完的跳过并记下', async () => {
    const items = [{ key: 'p', size: 10, md5: md5('p') }, { key: 'q', size: 10, md5: md5('q') }];
    const r = await verifyMpObjects(items, io({ p: { body: 'p' }, q: { body: 'q' } }), { downloadBudget: 10, concurrency: 1 });
    assert.equal(r.skipped.length, 1);
});

test('repairedDirs：只列内容不同的对象所在目录，补元数据重传的不算', async () => {
    const { repairedDirs } = await import('./mp-verify.mjs');
    const r = { upload: ['current/items/b1/x.json', 'current/items/b1/y.json', 'current/items/b2/z.json', 'current/items/b3/w.json'], backfill: ['current/items/b3/w.json'], same: [], skipped: [] };
    assert.deepEqual(repairedDirs(r), ['current/items/b1/', 'current/items/b2/']);
    assert.deepEqual(repairedDirs({ upload: [], backfill: [], same: [], skipped: [] }), []);
});
