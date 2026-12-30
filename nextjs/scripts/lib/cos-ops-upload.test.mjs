import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCosOps } from './h1-sync-core.mjs';
import { META_MD5 } from './mp-verify.mjs';

/** 上传一个给定大小的文件，返回 SDK 收到的方法名和参数 */
async function upload(body) {
    const dir = mkdtempSync(join(tmpdir(), 'cos-ops-'));
    const full = join(dir, 'f.json');
    writeFileSync(full, body);
    const calls = [];
    const rec = (name) => (params, cb) => { calls.push([name, params]); cb(null, {}); };
    try {
        await createCosOps({ cos: { uploadFile: rec('uploadFile'), putObject: rec('putObject') }, bucket: 'b', region: 'r' })
            .uploadOne({ full }, 'k', 'c', 'application/json');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(calls.length, 1);
    return calls[0];
}

test('超过 1MB 走分块，带上内容 MD5 元数据（不带的话全量发布重建 state 时要整个下载来比）', async () => {
    const body = Buffer.alloc(1024 * 1024 + 1, 'a');
    const [method, params] = await upload(body);
    assert.equal(method, 'uploadFile');
    assert.equal(params.Headers[META_MD5], createHash('md5').update(body).digest('hex'));
});

test('1MB 以内单次上传，ETag 就是 MD5，不另带元数据', async () => {
    const [method, params] = await upload('{}');
    assert.equal(method, 'putObject');
    assert.equal(params.Headers, undefined);
});
