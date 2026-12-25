/**
 * cos-client.mjs — 往数据桶写东西的唯一入口：建客户端，以及（打开开关后）给 JSON 多存一份 br 压缩版。
 *
 * 为什么：COS 里的 JSON 是原样存的，缓存层回源走全球加速按字节收钱（12-25 实测一个 21MB 的文件 br 后 6.7MB），
 * 而 COS 不会按 Accept-Encoding 现场压缩。做法：`current/`、`v/` 下的 .json 同时写一份到 `_br/<原 key>`
 * （带 Content-Encoding: br），缓存层规则只把带 br 的请求改回源到这份；不支持 br 的客户端照旧拿原文，读取方一行不改。
 *
 * 不能出错的两条：
 *   - **先写压缩版、再写原文**：原文没变就不会重传（按 ETag 判断），反过来写一旦压缩版失败就永远是旧的。
 *   - **规则开着时，所有改 `current/`、`v/` 的写、删、复制都得经过这里**，否则 br 客户端读到旧内容或 404。
 *     所以开关是代码里的常量，不是各 workflow 各自设的环境变量。打开前要先给存量文件补压缩版。
 */
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

const require = createRequire(import.meta.url);
const compress = promisify(brotliCompress);

/** 总开关。打开它要和缓存层的回源改写规则一起做（见文件头）。 */
export const PRECOMPRESS = false;
export const VARIANT_PREFIX = '_br/';
/** 和缓存层规则的匹配范围一致；改这里要同时改规则。 */
export const VARIANT_SCOPE = /^(current|v)\/.+\.json$/;
const MULTIPART = 1024 * 1024;

export const variantKey = (key) => (VARIANT_SCOPE.test(key) ? VARIANT_PREFIX + key : null);

export const brotli = (body) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    return compress(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length } });
};

const isNotFound = (e) => e?.statusCode === 404 || /NoSuchKey/i.test(`${e?.code || ''} ${e?.error?.Code || ''}`);

/** 把一个 COS SDK 实例包成「写、删、复制时顺带维护压缩版」的客户端；其余方法原样透传。开关关着时原样返回。 */
export function withVariants(cos, { enabled = PRECOMPRESS } = {}) {
    if (!enabled) return cos;
    const call = (method, params) => new Promise((ok, ng) => cos[method](params, (e, d) => (e ? ng(e) : ok(d))));
    const at = (p) => ({ Bucket: p.Bucket, Region: p.Region });

    async function putVariant(params, Key, raw) {
        const Body = await brotli(raw);
        const head = { ...at(params), Key, ContentType: params.ContentType, CacheControl: params.CacheControl, ContentEncoding: 'br' };
        if (Body.length <= MULTIPART) return call('putObject', { ...head, Body });
        const dir = mkdtempSync(join(tmpdir(), 'cos-br-'));
        try {
            const FilePath = join(dir, 'body');
            writeFileSync(FilePath, Body);
            return await call('uploadFile', { ...head, FilePath, SliceSize: MULTIPART, ChunkSize: MULTIPART, ChunkRetryTimes: 4, onProgress: () => {} });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }

    const writer = (method, bodyOf) => async (params) => {
        const key = variantKey(params.Key);
        if (key) await putVariant(params, key, bodyOf(params));
        return call(method, params);
    };

    async function deleteObject(params) {
        const key = variantKey(params.Key);
        if (key) await call('deleteObject', { ...params, Key: key });
        return call('deleteObject', params);
    }

    async function deleteMultipleObject(params) {
        const extra = (params.Objects || []).map((o) => variantKey(o.Key)).filter(Boolean).map((Key) => ({ Key }));
        if (extra.length) {
            // 一次最多 1000 个，压缩版单独发一批
            const res = await call('deleteMultipleObject', { ...params, Objects: extra });
            if (res?.Error?.length) throw new Error(`压缩版有 ${res.Error.length} 个没删掉：${res.Error[0].Key}`);
        }
        return call('deleteMultipleObject', params);
    }

    async function putObjectCopy(params) {
        const key = variantKey(params.Key);
        if (key) {
            const slash = params.CopySource.indexOf('/');
            const host = params.CopySource.slice(0, slash);
            const source = decodeURIComponent(params.CopySource.slice(slash + 1));
            const from = variantKey(source);
            let copied = false;
            if (from) {
                try {
                    await call('putObjectCopy', { ...params, Key: key, CopySource: `${host}/${encodeURI(from)}` });
                    copied = true;
                } catch (e) {
                    if (!isNotFound(e)) throw e;
                }
            }
            if (!copied) {
                // 源没有压缩版（不在范围内，或是开开关之前的旧对象）：读原文现压
                const got = await call('getObject', { ...at(params), Key: source });
                await putVariant({ ...params, ContentType: got.headers?.['content-type'], CacheControl: got.headers?.['cache-control'] }, key, got.Body);
            }
        }
        return call('putObjectCopy', params);
    }

    const wrapped = {
        putObject: writer('putObject', (p) => p.Body),
        uploadFile: writer('uploadFile', (p) => readFileSync(p.FilePath)),
        sliceUploadFile: writer('sliceUploadFile', (p) => readFileSync(p.FilePath)),
        deleteObject,
        deleteMultipleObject,
        putObjectCopy,
    };
    // SDK 的调用约定是 (params, callback)
    const callbackStyle = Object.fromEntries(Object.entries(wrapped).map(([name, fn]) => [name, (params, cb) => {
        const p = fn(params);
        if (!cb) return p;
        p.then((d) => cb(null, d), (e) => cb(e));
        return undefined;
    }]));
    return new Proxy(cos, {
        get(target, prop) {
            if (Object.hasOwn(callbackStyle, prop)) return callbackStyle[prop];
            const v = target[prop];
            return typeof v === 'function' ? v.bind(target) : v;
        },
    });
}

/** 建数据桶客户端。options 原样传给 SDK（超时、并发、加速域名等）；凭据默认取 COS_SECRET_ID／COS_SECRET_KEY。 */
export function createCos(options = {}, env = process.env) {
    let COS;
    try {
        COS = require('cos-nodejs-sdk-v5');
    } catch {
        console.error('❌ cos-nodejs-sdk-v5 not installed. Run: npm i -D cos-nodejs-sdk-v5');
        process.exit(1);
    }
    return withVariants(new COS({ SecretId: env.COS_SECRET_ID, SecretKey: env.COS_SECRET_KEY, ...options }));
}
