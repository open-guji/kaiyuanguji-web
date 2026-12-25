#!/usr/bin/env node
/**
 * backfill-br.mjs — 给打开压缩开关之前就在桶里的对象补 `_br/` 压缩版（范围同 cos-client.mjs 的 VARIANT_SCOPE）。
 * 可重复跑：已有压缩版的跳过。跑的过程中原文又被发布改过的，第二遍按最新原文重压一次。
 *
 * 环境变量：COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET、COS_REGION（默认 ap-shanghai）、COS_UPLOAD_ACCELERATE=1（走全球加速）、
 * MODE=check（只数缺多少，缺就退出码 1；默认）｜run（补）。
 */
import { createCos, putVariant, variantKey, VARIANT_PREFIX } from './lib/cos-client.mjs';
import { cosUploadClientOptions } from './lib/cos-domain.mjs';

const { COS_BUCKET: Bucket, MODE = 'check' } = process.env;
const Region = process.env.COS_REGION || 'ap-shanghai';
const PREFIXES = ['current/items/', 'v/'];
const CONCURRENCY = 24;

const cos = createCos({ Timeout: 120 * 1000, FileParallelLimit: 4, ChunkParallelLimit: 4, ...cosUploadClientOptions() });
const call = (method, params) => new Promise((ok, ng) => cos[method]({ Bucket, Region, ...params }, (e, d) => (e ? ng(e) : ok(d))));

async function retry(fn, times = 4) {
    for (let i = 1; ; i++) {
        try {
            return await fn();
        } catch (e) {
            if (i >= times || e?.statusCode === 404) throw e;
            await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
        }
    }
}

async function list(prefix) {
    const out = [];
    for (let Marker = ''; ;) {
        const res = await retry(() => call('getBucket', { Prefix: prefix, Marker, MaxKeys: 1000 }));
        for (const o of res.Contents || []) out.push({ key: o.Key, at: Date.parse(o.LastModified) });
        if (String(res.IsTruncated) !== 'true') return out;
        Marker = res.NextMarker || res.Contents.at(-1).Key;
    }
}

const listRaw = async () => (await Promise.all(PREFIXES.map(list))).flat().filter((o) => variantKey(o.key));

async function compressOne(key) {
    try {
        const got = await retry(() => call('getObject', { Key: key }));
        await retry(() => putVariant(cos, { Bucket, Region, ContentType: got.headers?.['content-type'], CacheControl: got.headers?.['cache-control'] }, variantKey(key), got.Body));
        return got.Body.length;
    } catch (e) {
        if (e?.statusCode === 404) return 0; // 这中间被删了
        throw e;
    }
}

async function runAll(label, keys) {
    let next = 0, done = 0, bytes = 0;
    const failed = [];
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (next < keys.length) {
            const key = keys[next++];
            try {
                bytes += await compressOne(key);
            } catch (e) {
                failed.push(`${key}：${e?.code || e?.statusCode || e?.message}`);
            }
            if (++done % 2000 === 0) console.log(`  ${label} ${done}/${keys.length}，原文 ${(bytes / 1e9).toFixed(2)}GB`);
        }
    }));
    console.log(`${label}：${done} 个，原文 ${(bytes / 1e9).toFixed(2)}GB，失败 ${failed.length}`);
    for (const f of failed.slice(0, 10)) console.log(`  ✗ ${f}`);
    return failed.length;
}

if (!Bucket) { console.error('❌ 缺 COS_BUCKET'); process.exit(1); }
const started = Date.now();
const raw = await listRaw();
const have = new Set((await Promise.all(PREFIXES.map((p) => list(VARIANT_PREFIX + p)))).flat().map((o) => o.key));
const missing = raw.filter((o) => !have.has(variantKey(o.key))).map((o) => o.key);
console.log(`范围内原文 ${raw.length} 个，已有压缩版 ${raw.length - missing.length}，缺 ${missing.length}`);
if (MODE !== 'run') process.exit(missing.length ? 1 : 0);

let failures = await runAll('补', missing);
// 第二遍：这次开跑以后被改过的原文，可能被第一遍拿旧内容盖了压缩版
const changed = (await listRaw()).filter((o) => o.at >= started - 60 * 1000).map((o) => o.key);
failures += await runAll('重压跑动期间改过的', changed);
process.exit(failures ? 1 : 0);
