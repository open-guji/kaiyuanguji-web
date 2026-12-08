/**
 * md5-pool.mjs — 多线程算一批文件的 md5。
 *
 * 同步环节里「算本地 md5」是单线程：current/ 约 199 万个文件、9 GB，实测 343 秒，4 核 runner 上另外 3 核闲着。
 * 这里把文件分批派给 worker_threads，结果与逐个 createHash('md5').update(readFileSync(p)) 逐位相同。
 * 小批量（< MIN_PARALLEL）不开线程，直接同步算（单测、本地小目录）。
 */
import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { availableParallelism, cpus } from 'node:os';

export const MIN_PARALLEL = 2000;
const BATCH = 2000;

export function defaultWorkers() {
    const env = Number(process.env.MD5_WORKERS);
    if (Number.isInteger(env) && env >= 0) return env;
    const n = typeof availableParallelism === 'function' ? availableParallelism() : cpus().length;
    return Math.max(1, Math.min(8, n));
}

function md5Sync(p) {
    return createHash('md5').update(readFileSync(p)).digest('hex');
}

/** @param paths 文件路径数组 @returns Promise<string[]> 同序的 md5 hex；任何一个读不了都抛原始错误 */
export async function md5Files(paths, { workers = defaultWorkers() } = {}) {
    if (workers <= 1 || paths.length < MIN_PARALLEL) return paths.map(md5Sync);
    const result = new Array(paths.length);
    const nBatches = Math.ceil(paths.length / BATCH);
    let next = 0;
    const pool = Array.from({ length: Math.min(workers, nBatches) }, () => new Worker(new URL('./md5-worker.mjs', import.meta.url)));
    try {
        await Promise.all(pool.map((w) => new Promise((resolve, reject) => {
            const feed = () => {
                if (next >= nBatches) return resolve();
                const id = next++;
                w.postMessage({ id, paths: paths.slice(id * BATCH, (id + 1) * BATCH) });
            };
            w.on('message', ({ id, out }) => {
                try {
                    for (let i = 0; i < out.length; i++) {
                        const p = id * BATCH + i;
                        // 线程里读不了的：回主线程同步重算，错误照原样抛出（reject，不能留成未捕获异常）
                        result[p] = out[i] ?? md5Sync(paths[p]);
                    }
                } catch (e) { return reject(e); }
                feed();
            });
            w.on('error', reject);
            feed();
        })));
    } finally {
        await Promise.all(pool.map((w) => w.terminate()));
    }
    return result;
}
