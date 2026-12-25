/**
 * cos-client.test.mjs — 压缩版的写、删、复制。假 SDK 记下调用顺序。
 * 用法：node --test scripts/lib/cos-client.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { withVariants, variantKey } from './cos-client.mjs';

function fakeCos({ fail = () => null, objects = {} } = {}) {
    const log = [];
    const rec = (method) => function (args, cb) {
        log.push({ method, ...args });
        const err = fail(method, args);
        if (err) return cb(err);
        if (method === 'getObject') return cb(null, objects[args.Key]);
        return cb(null, { ok: method });
    };
    const names = ['putObject', 'uploadFile', 'sliceUploadFile', 'deleteObject', 'deleteMultipleObject', 'putObjectCopy', 'getObject', 'headObject'];
    return { log, cos: Object.fromEntries(names.map((n) => [n, rec(n)])) };
}
const run = (cos, method, args) => new Promise((ok, ng) => cos[method](args, (e, d) => (e ? ng(e) : ok(d))));
const where = { Bucket: 'b', Region: 'r' };

test('范围：只有 current/items/、v/ 下的 json', () => {
    assert.equal(variantKey('current/items/a.json'), '_br/current/items/a.json');
    assert.equal(variantKey('v/abc/search/x.json'), '_br/v/abc/search/x.json');
    for (const k of ['latest.json', 'h1/roots/a.json', 'staging/current/items/a.json', 'current/items/a.webp', 'current/entry/a.json', '_br/current/items/a.json']) assert.equal(variantKey(k), null);
});

test('开关关着：原样返回 SDK 实例', () => {
    const { cos } = fakeCos();
    assert.equal(withVariants(cos, { enabled: false }), cos);
});

test('写：先压缩版后原文，内容可解回；范围外只写原文', async () => {
    const { cos, log } = fakeCos();
    const c = withVariants(cos, { enabled: true });
    await run(c, 'putObject', { ...where, Key: 'current/items/a.json', Body: '{"甲":1}', ContentType: 'application/json', CacheControl: 'x' });
    assert.deepEqual(log.map((l) => l.Key), ['_br/current/items/a.json', 'current/items/a.json']);
    assert.equal(log[0].ContentEncoding, 'br');
    assert.equal(log[0].CacheControl, 'x');
    assert.equal(brotliDecompressSync(log[0].Body).toString(), '{"甲":1}');
    log.length = 0;
    await run(c, 'putObject', { ...where, Key: 'latest.json', Body: '{}' });
    assert.deepEqual(log.map((l) => l.Key), ['latest.json']);
});

test('压缩版写失败：原文不写，下次还会重传', async () => {
    const { cos, log } = fakeCos({ fail: (m, a) => (a.Key.startsWith('_br/') ? new Error('boom') : null) });
    const c = withVariants(cos, { enabled: true });
    await assert.rejects(run(c, 'putObject', { ...where, Key: 'current/items/a.json', Body: '{}' }), /boom/);
    assert.equal(log.length, 1);
});

test('大文件：压缩版超过 1MB 走分块', async () => {
    const { cos, log } = fakeCos();
    const c = withVariants(cos, { enabled: true });
    const FilePath = join(mkdtempSync(join(tmpdir(), 't-')), 'f');
    writeFileSync(FilePath, randomBytes(3 * 1024 * 1024));
    await run(c, 'uploadFile', { ...where, Key: 'v/1/big.json', FilePath });
    assert.deepEqual(log.map((l) => [l.method, l.Key]), [['uploadFile', '_br/v/1/big.json'], ['uploadFile', 'v/1/big.json']]);
});

test('删：连压缩版一起删，批量时单独一批', async () => {
    const { cos, log } = fakeCos();
    const c = withVariants(cos, { enabled: true });
    await run(c, 'deleteObject', { ...where, Key: 'current/items/a.json' });
    await run(c, 'deleteMultipleObject', { ...where, Objects: [{ Key: 'current/items/b.json' }, { Key: 'h1/c.json' }] });
    assert.deepEqual(log.map((l) => l.Key ?? l.Objects.map((o) => o.Key)),
        ['_br/current/items/a.json', 'current/items/a.json', ['_br/current/items/b.json'], ['current/items/b.json', 'h1/c.json']]);
});

test('复制：有压缩版就复制；没有就读原文现压', async () => {
    const src = 'b.cos.r.myqcloud.com/' + encodeURI('current/items/旧.json');
    const a = fakeCos();
    await run(withVariants(a.cos, { enabled: true }), 'putObjectCopy', { ...where, Key: 'v/2/x.json', CopySource: src });
    assert.deepEqual(a.log.map((l) => [l.method, l.Key]), [['putObjectCopy', '_br/v/2/x.json'], ['putObjectCopy', 'v/2/x.json']]);
    assert.equal(a.log[0].CopySource, 'b.cos.r.myqcloud.com/' + encodeURI('_br/current/items/旧.json'));

    const b = fakeCos({
        fail: (m, args) => (m === 'putObjectCopy' && args.Key.startsWith('_br/') ? Object.assign(new Error('nf'), { statusCode: 404 }) : null),
        objects: { 'current/items/旧.json': { Body: Buffer.from('[1]'), headers: { 'content-type': 'application/json' } } },
    });
    await run(withVariants(b.cos, { enabled: true }), 'putObjectCopy', { ...where, Key: 'v/2/x.json', CopySource: src });
    assert.deepEqual(b.log.map((l) => l.method), ['putObjectCopy', 'getObject', 'putObject', 'putObjectCopy']);
    assert.equal(brotliDecompressSync(b.log[2].Body).toString(), '[1]');
});

test('其余方法原样透传', async () => {
    const { cos, log } = fakeCos();
    await run(withVariants(cos, { enabled: true }), 'headObject', { ...where, Key: 'current/items/a.json' });
    assert.equal(log[0].method, 'headObject');
});
