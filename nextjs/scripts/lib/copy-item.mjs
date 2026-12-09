/**
 * copy-item.mjs — 把 book-text 里一本书的目录拷进产物 items/<id>/（公开口径：私有版本、extra、旁路档不拷）。
 *
 * 原在 bundle-data.mjs 里；抽出来是为了增量快路径（bundle-items-fast.mjs，只重做变动的书）与全量打包用同一份代码，
 * 逐字节同口径（scripts/bundle-items-fast.test.mjs 对拍）。行为一字未改。
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isExtraPath, isInternal, isSideFile, isTextKey, publicManifest, readManifest } from './text-layout.mjs';

/**
 * 写文件：若已存在且字节完全相同则跳过（mtime 不刷新）。
 * 配合 sync-to-cos.mjs 的 mtime-based hash cache 使用：
 * 未变文件 mtime 不变 → cache hit → 跳过 MD5 计算 → sync 提速 90%。
 */
export function writeIfChanged(path, data, encoding = 'utf-8') {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding);
    if (existsSync(path)) {
        const old = readFileSync(path);
        if (old.length === buf.length && old.equals(buf)) return false;
    }
    writeFileSync(path, buf);
    return true;
}


// 复制 items/{id}/ 到 public/data/items/{id}/，并把章的 *.md 重命名为 *.txt
// （EdgeOne 默认只对 text/plain 等做 wire-gzip，不对 text/markdown 压缩，
// 1MB+ 的章文本不压缩会拖慢国内移动网络的加载）。
// 源仓库 book-text 仍保留 .md 后缀，仅打包产物改名。
// skip(relPath)：可选，相对 src 的路径（'/' 分隔）返回 true 就不拷（内部版本，见 copyItemDir）。
export function copyDirRecursive(src, dest, skip = null, rel = '') {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) {
        const relPath = rel ? `${rel}/${name}` : name;
        if (skip && skip(relPath)) continue;
        const srcPath = join(src, name);
        const stat = statSync(srcPath);
        if (stat.isDirectory()) {
            copyDirRecursive(srcPath, join(dest, name), skip, relPath);
        } else {
            const destName = name.endsWith('.md') ? name.slice(0, -3) + '.txt' : name;
            const destPath = join(dest, destName);
            // 与 writeIfChanged 同效：内容相同则不动 mtime（sync 端 cache 用）
            const buf = readFileSync(srcPath);
            if (existsSync(destPath)) {
                const old = readFileSync(destPath);
                if (old.length === buf.length && old.equals(buf)) continue;
            }
            writeFileSync(destPath, buf);
        }
    }
}

/**
 * 把文本仓里一个条目的目录拷进 items/<id>/。
 * 没有 manifest.json 的目录（只有 fragments／sources／lineage_graph.json 这类非文本资产）：整个目录原样拷。
 * 有 manifest.json（overview#307）：同样整体拷，但私有的不进公开产物——
 *   manifest 顶层 visibility:internal → 整个条目目录都不拷；
 *   某个 version 标 internal → 不拷它的目录，公开版 manifest.json 里也去掉这一项（没去掉任何版本则原样拷字节）；
 *   manifest 没列的文本版本目录（顶层目录里直接有 index.json、名字像版本 key）→ 不拷；
 *   extra/（顶层或任何版本目录下，如 default/extra/source/）是手编源／工作档 → 不拷；
 *   manifest.json 存在但不合法 → 抛错，构建失败。
 * 返回 { internalSkipped: 被挡在外面的版本数 }，供日志。
 */
export function copyItemDir(itemDir, destDir) {
    const manifest = readManifest(itemDir); // manifest.json 存在但不合法会抛错：构建失败，不当旧结构放过
    if (!manifest) {
        copyDirRecursive(itemDir, destDir);
        return { internalSkipped: 0 };
    }
    // 顶层 internal：整个条目目录都不进公开产物
    if (isInternal(manifest)) return { internalSkipped: manifest.versions.length };
    const pub = publicManifest(manifest);
    const listed = new Set(manifest.versions.map((v) => v?.key));
    const blocked = new Set(manifest.versions
        .filter((v) => typeof v?.key === 'string' && (isInternal(v) || !pub?.versions.includes(v)))
        .map((v) => v.key));
    // manifest 没列的文本版本目录（顶层目录里直接有 index.json、名字又像版本 key）不公开：没登记就当没有，
    // 免得未声明可见性的文本混进来。fragments／sources／lineage_graph.json 等非文本资产照旧公开。
    for (const name of readdirSync(itemDir)) {
        if (!listed.has(name) && isTextKey(name) && existsSync(join(itemDir, name, 'index.json'))) blocked.add(name);
    }
    // extra/ 是手编源／工作档（default/extra/source/…），任何版本目录下的都不进公开产物；`*.char-edits.json` 旁路文件同理
    copyDirRecursive(itemDir, destDir, (rel) => rel === 'manifest.json' || blocked.has(rel.split('/')[0]) || isExtraPath(rel, listed) || isSideFile(rel));
    if (pub) {
        const dest = join(destDir, 'manifest.json');
        if (pub === manifest) writeIfChanged(dest, readFileSync(join(itemDir, 'manifest.json')));
        else writeIfChanged(dest, JSON.stringify(pub));
    }
    return { internalSkipped: blocked.size };
}
