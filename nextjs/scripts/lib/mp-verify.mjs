/**
 * mp-verify.mjs — 分块上传（>1MB）的对象怎么判断「内容有没有变」。
 *
 * 背景：COS 对分块上传的对象，ETag 形如 "<hash>-<块数>"，不是文件 MD5，本地也算不出同一个值（12-28 实测，任何块大小都对不上）。
 * 从 COS 列表重建 state 时这类对象只能记成 `mp:<字节数>`。原来的做法是「大小一样就当没变」，同大小的改动
 * （一两个字的替换，字节数不变）因此永远传不上去（12-28：殿本 66、全唐文 52、汉书 5、史記 1 个文件线上是旧内容）。
 *
 * 现在：上传 >1MB 的文件时，把本地 MD5 存进对象的自定义元数据 x-cos-meta-md5；重建 state 后，对「大小相同」的分块对象
 *   1. HEAD 读 x-cos-meta-md5：有就直接比；
 *   2. 没有（早先上传的存量）：下载整个对象算 MD5 比，不同就重传。内容相同的存量也重传一次补上元数据（有额度，分几次发布补完）。
 * 下载与补传都有字节额度，超了的先按没变处理并在日志里写明数量，下次发布接着做。
 */
import { createHash } from 'node:crypto';

export const META_MD5 = 'x-cos-meta-md5';

/** state 里这一项是不是「分块对象、大小与本地相同」，需要进一步核对内容 */
export function needsMpVerify(stateValue, size) {
    return typeof stateValue === 'string' && stateValue === `mp:${size}`;
}

const md5Hex = (buf) => createHash('md5').update(buf).digest('hex');

/**
 * 核对一批分块对象。io = { head(key) → {meta}, get(key) → Buffer }，纯逻辑方便单测。
 * items：[{ key, size, md5 }]（md5 是本地 MD5）。
 * 返回 { upload: [key], same: [key], skipped: [key], backfill: [key] }
 *   upload  内容不同，要重传；
 *   backfill 内容相同但对象没有元数据，额度内顺带重传补元数据（也在 upload 里）；
 *   skipped  超了额度没核对，暂按没变；
 */
export async function verifyMpObjects(items, io, { downloadBudget = Infinity, backfillBudget = 0, concurrency = 16 } = {}) {
    const out = { upload: [], same: [], skipped: [], backfill: [] };
    let downloaded = 0, backfilled = 0, next = 0;
    const worker = async () => {
        while (next < items.length) {
            const it = items[next++];
            const { meta } = await io.head(it.key);
            if (meta) {
                (meta === it.md5 ? out.same : out.upload).push(it.key);
                continue;
            }
            if (downloaded + it.size > downloadBudget) { out.skipped.push(it.key); continue; }
            downloaded += it.size;
            const remote = md5Hex(await io.get(it.key));
            if (remote !== it.md5) { out.upload.push(it.key); continue; }
            if (backfilled + it.size <= backfillBudget) {
                backfilled += it.size;
                out.upload.push(it.key);
                out.backfill.push(it.key);
            } else {
                out.same.push(it.key);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length || 1) }, worker));
    for (const k of Object.keys(out)) out[k].sort();
    return out;
}

/**
 * 核对发现「内容不同、已重传」的对象所在的目录（以 / 结尾，去重排序）。
 * 这些对象的地址没变而内容变了，节点上按 immutable 缓存的旧内容要按目录清掉（data.yml 的「清已修复目录缓存」一步读它）。
 * 内容相同只是补元数据重传的不算。
 */
export function repairedDirs(result) {
    const back = new Set(result.backfill);
    const dirs = new Set();
    for (const key of result.upload) {
        if (back.has(key)) continue;
        const i = key.lastIndexOf('/');
        if (i > 0) dirs.add(key.slice(0, i + 1));
    }
    return [...dirs].sort();
}
