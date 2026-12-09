/** md5-worker.mjs — md5-pool.mjs 的工作线程：收一批文件路径，回同序的 md5（hex）。读不了的文件回 null，由主线程按原来的同步路径重算并抛出原错误。 */
import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

parentPort.on('message', ({ id, paths }) => {
    const out = new Array(paths.length);
    for (let i = 0; i < paths.length; i++) {
        try { out[i] = createHash('md5').update(readFileSync(paths[i])).digest('hex'); } catch { out[i] = null; }
    }
    parentPort.postMessage({ id, out });
});
