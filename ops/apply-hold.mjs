#!/usr/bin/env node
/**
 * apply-hold.mjs — 书文发布的「按册暂缓表」（12-23，GUJI-856）。
 *
 * 表：book-text 根目录 publish-hold.json，数组，每行 { book, vol, reason, since, until? }：
 *   book 书 id（Book/ 下），vol 册号（default/<册>.* 的前缀，如 "09"），reason 为什么，since 开始日期 YYYY-MM-DD，until 预计解除日期（可空）。
 *   加册：GM2、GM4、WYG 都可以；删册（解除）只由 GM2。——不做技术限制，规矩写在 docs/publish-hold.md。
 * 做法（钉住旧版）：发布前，表里的册在 book-text 工作树里整册换回「钉住提交」里的样子（该册全部文件：
 *   <版本>/<册>.* 与 <版本>/lineage/revisions/<册>-<哈希>.tsv；钉住提交里没有的文件删掉＝线上从没有过的新册整册不发），
 *   再把整书的 <版本>/index.json 的 chapters 里这一册那一项、manifest.json 的 chapters_total 一并按钉住版本配齐，
 *   打包／搜索渲染读到的就是和线上一致的整本书。钉住提交＝线上上次发出这一册时的 textCommitId：
 *   第一次见到某行时取线上 latest.json 的 textCommitId，之后沿用线上 latest.json.heldVolumes 里记的，直到该行被删。
 * 解除：线上 heldVolumes 里有、表里没有的行＝已解除，这些书被列进 released，调用方要把它们并进本趟的变动集合（整书按 main 重做），
 *   不靠两个提交的差异——textCommitId 在暂缓期间照常前进，差异里看不到这些册了。
 * 表读不到：文件不存在（且 git 里也没有）＝没有暂缓；文件在但 JSON 或字段不对、钉住提交取不到＝退出 2（册在 main 和钉住提交里都没有只记警告，不停），整趟发布停下，不当空表。
 * 超过 7 天没解除：stale 列表，调用方写日志并开（或续）一张单。
 *
 * 用法：node ops/apply-hold.mjs --text-dir <book-text 检出> [--latest-json <文件> | --latest-url <地址>] [--table <文件>] [--state-out <文件>]
 *        [--summary <md 文件>] [--today YYYY-MM-DD] [--fast-list <变动书清单 json>] [--from-live]   （--from-live：表取线上 heldVolumes，不看 book-text 里的表；index 流程钉住旧提交时用）
 * 输出（stdout 一行 JSON，同 --state-out）：{ held:[{book,vol,pin,reason,since,until}], released:[书 id], heldBooks:[书 id], stale:[…], changed:bool }
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const HOLD_FILE = 'publish-hold.json';
export const STALE_DAYS = 7;
const ROW_KEYS = new Set(['book', 'vol', 'reason', 'since', 'until']);

export class HoldError extends Error {}

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** 表文本 → 校验过的行；任何不对都抛 HoldError（不当空表） */
export function parseHoldTable(text) {
    let rows;
    try { rows = JSON.parse(text); } catch (e) { throw new HoldError(`${HOLD_FILE} 不是合法 JSON：${e.message}`); }
    if (!Array.isArray(rows)) throw new HoldError(`${HOLD_FILE} 要是数组`);
    const seen = new Set();
    return rows.map((r, i) => {
        const at = `${HOLD_FILE} 第 ${i + 1} 行`;
        if (!r || typeof r !== 'object' || Array.isArray(r)) throw new HoldError(`${at} 不是对象`);
        for (const k of Object.keys(r)) if (!ROW_KEYS.has(k)) throw new HoldError(`${at} 有不认识的字段 ${k}（只认 book、vol、reason、since、until）`);
        if (typeof r.book !== 'string' || !/^[0-9a-z]{6,}$/.test(r.book)) throw new HoldError(`${at} 的 book 不是书 id`);
        if (typeof r.vol !== 'string' || !/^[0-9A-Za-z_-]+$/.test(r.vol)) throw new HoldError(`${at} 的 vol 不是册号`);
        if (typeof r.reason !== 'string' || !r.reason.trim()) throw new HoldError(`${at} 缺 reason`);
        if (!isDate(r.since)) throw new HoldError(`${at} 的 since 要是 YYYY-MM-DD`);
        if (r.until != null && r.until !== '' && !isDate(r.until)) throw new HoldError(`${at} 的 until 要是 YYYY-MM-DD 或留空`);
        const key = `${r.book}/${r.vol}`;
        if (seen.has(key)) throw new HoldError(`${at} 重复：${key}`);
        seen.add(key);
        return { book: r.book, vol: r.vol, reason: r.reason.trim(), since: r.since, until: r.until || '' };
    });
}

/** 书 id → 在 book-text 里的相对目录（尾三字符逐位分片，storage.shard_dirs 同一规则） */
export function bookDir(id) {
    return `Book/${id.slice(-3).split('').join('/')}/${id}`;
}

/** 相对书目录的路径是不是这一册的文件：<版本>/<册>.…（册号后紧跟点，所以 09 不会配到 090）与 <版本>/lineage/revisions/<册>-<十六进制>.tsv */
export function isVolFile(rel, vol) {
    const parts = rel.split('/');
    const name = parts[parts.length - 1];
    if (parts.length === 2) return name.startsWith(`${vol}.`);
    if (parts.length === 4 && parts[1] === 'lineage' && parts[2] === 'revisions') {
        return name.startsWith(`${vol}-`) && /^[0-9a-f]+\.tsv$/.test(name.slice(vol.length + 1));
    }
    return false;
}

/** index.json 的 chapters 里这一册那一项（file 字段＝册号）换成钉住版本的；钉住版本没有就去掉；total_chapters 随数量变化 */
export function mergeIndexJson(headIdx, pinIdx, vol) {
    const out = JSON.parse(JSON.stringify(headIdx));
    if (!Array.isArray(out.chapters)) return { idx: out, delta: 0 };
    const before = out.chapters.length;
    const pinEntry = pinIdx && Array.isArray(pinIdx.chapters) ? pinIdx.chapters.find((c) => c && c.file === vol) : null;
    const at = out.chapters.findIndex((c) => c && c.file === vol);
    if (pinEntry) {
        if (at >= 0) out.chapters[at] = pinEntry;
        else {
            out.chapters.push(pinEntry);
            out.chapters.sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
        }
    } else if (at >= 0) {
        out.chapters.splice(at, 1);
    }
    const delta = out.chapters.length - before;
    if (delta !== 0 && typeof out.total_chapters === 'number') out.total_chapters += delta;
    return { idx: out, delta };
}

function git(dir, args, opts = {}) {
    return execFileSync('git', ['-C', dir, ...args], { encoding: opts.buffer ? null : 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function ensureCommit(dir, sha) {
    try { git(dir, ['cat-file', '-e', `${sha}^{commit}`]); return; } catch { /* 取一下 */ }
    try { git(dir, ['fetch', '-q', '--depth=1', 'origin', sha]); git(dir, ['cat-file', '-e', `${sha}^{commit}`]); } catch (e) {
        throw new HoldError(`钉住提交 ${sha.slice(0, 12)} 在 book-text 里取不到：${String(e.message).split('\n')[0]}`);
    }
}

function listFilesAt(dir, commit, rel) {
    const out = git(dir, ['ls-tree', '-r', '--name-only', commit, '--', rel]);
    return out.split('\n').filter(Boolean);
}

function walk(root, rel = '') {
    const abs = join(root, rel);
    if (!existsSync(abs)) return [];
    const out = [];
    for (const name of readdirSync(abs)) {
        const r = rel ? `${rel}/${name}` : name;
        if (statSync(join(root, r)).isDirectory()) out.push(...walk(root, r));
        else out.push(r);
    }
    return out;
}

function readJson(path) {
    return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJsonLike(path, obj, original) {
    writeFileSync(path, JSON.stringify(obj, null, 2) + (original && original.endsWith('\n') ? '\n' : ''));
}

/**
 * 给「不能动原目录」的读者（搜索渲染：服务器上 book-text 是常驻检出）造一个视图目录：除暂缓的几本书是真拷贝外，
 * 其余全是指回原目录的符号链接（含 .git，所以 git rev-parse 照常）。返回视图根目录；用完 rmSync 即可。
 */
export function buildView(realRoot, viewRoot, bookRels) {
    const trie = {};
    for (const rel of bookRels) { let n = trie; for (const part of rel.split('/')) n = n[part] ??= {}; }
    const rec = (real, view, node) => {
        mkdirSync(view, { recursive: true });
        for (const name of readdirSync(real)) {
            const child = node[name];
            if (!child) symlinkSync(join(real, name), join(view, name));
            else if (Object.keys(child).length === 0) cpSync(join(real, name), join(view, name), { recursive: true });
            else rec(join(real, name), join(view, name), child);
        }
    };
    rec(realRoot, viewRoot, trie);
    return viewRoot;
}

/**
 * 搜索渲染用：按暂缓表得到一个读起来和线上一致的 book-text 视图。表是空的（或没有这张表）＝原目录，不取线上、不造视图。
 * 表写坏了／线上取不到＝抛 HoldError。返回 { dir, cleanup, held }。
 */
export async function holdView(textDir, { latestUrl } = {}) {
    const table = readTable(textDir);
    if (!table.length) return { dir: textDir, cleanup() {}, held: [] };
    const origin = process.env.DATA_ORIGIN || process.env.HOST_DATA;   // 域名不写死（ops/tests/hosts.test.mjs），由环境给
    const url = latestUrl || (origin ? `${origin}/latest.json` : '');
    if (!url) throw new HoldError('暂缓表非空，但没有线上 latest.json 的地址（设 HOLD_LATEST_URL，或 DATA_ORIGIN／HOST_DATA）');
    const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}cb=${Date.now()}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new HoldError(`取线上 latest.json 失败：HTTP ${r.status}（暂缓表非空，不能退回读 main）`);
    const live = await r.json();
    const root = mkdtempSync(join(tmpdir(), 'text-hold-view-'));
    try {
        buildView(textDir, root, [...new Set(table.map((t) => bookDir(t.book)))]);
        const res = applyHold({ textDir: root, repoDir: textDir, table, live });
        return { dir: root, cleanup() { rmSync(root, { recursive: true, force: true }); }, held: res.held };
    } catch (e) {
        rmSync(root, { recursive: true, force: true });
        throw e;
    }
}

/** 读 book-text 里的表。不存在（工作树和 git 里都没有）＝空；git 里有而读不到＝报错 */
export function readTable(textDir, tablePath) {
    const p = tablePath || join(textDir, HOLD_FILE);
    if (existsSync(p)) return parseHoldTable(readFileSync(p, 'utf8'));
    if (tablePath) throw new HoldError(`表文件 ${tablePath} 不存在`);
    let inGit = true;
    try { git(textDir, ['cat-file', '-e', `HEAD:${HOLD_FILE}`]); } catch { inGit = false; }
    if (inGit) throw new HoldError(`${HOLD_FILE} 在 book-text 里有，但工作树里读不到`);
    return [];
}

/**
 * 主逻辑。table＝校验过的行；live＝线上 latest.json（至少 textCommitId、heldVolumes）。
 * 返回 { held, released, heldBooks, stale, changed, notes }，并按钉住版本改写 textDir 里的文件。
 */
export function applyHold({ textDir, repoDir = textDir, table, live, today = new Date().toISOString().slice(0, 10) }) {
    const liveHeld = Array.isArray(live?.heldVolumes) ? live.heldVolumes : [];
    const liveKey = (r) => `${r.book}/${r.vol}`;
    const livePin = new Map(liveHeld.map((r) => [liveKey(r), r.pin]));
    const liveText = live?.textCommitId;
    const held = [];
    const notes = [];
    const byBook = new Map();
    for (const row of table) {
        const pin = livePin.get(liveKey(row)) || liveText;
        if (!/^[0-9a-f]{40}$/.test(pin || '')) throw new HoldError(`${liveKey(row)} 没有可钉住的提交：线上 latest.json 缺 textCommitId`);
        held.push({ ...row, pin });
        if (!byBook.has(row.book)) byBook.set(row.book, []);
        byBook.get(row.book).push({ ...row, pin });
    }
    for (const [book, rows] of byBook) {
        const rel = bookDir(book);
        const abs = join(textDir, rel);
        for (const row of rows) ensureCommit(repoDir, row.pin);
        const versionDirs = new Set();
        for (const f of walk(abs)) versionDirs.add(f.split('/')[0]);
        for (const row of rows) for (const f of listFilesAt(repoDir, row.pin, rel)) versionDirs.add(f.slice(rel.length + 1).split('/')[0]);
        for (const row of rows) {
            const here = walk(abs).filter((f) => isVolFile(f, row.vol));
            const atPin = listFilesAt(repoDir, row.pin, rel).map((f) => f.slice(rel.length + 1)).filter((f) => isVolFile(f, row.vol));
            if (!here.length && !atPin.length) {
                // 12-28：暂缓的册 main 里还没有（被拦在 main 之外）、线上也没发布过：没有东西可换回也没有东西要拦，记警告、继续。
                // 册存在而没拦住（here 有文件）走下面的整册换回／整册不发，保护不变；册号写错会在这条警告里看到。
                notes.push(`⚠ ${liveKey(row)}：main 和钉住提交里都没有这一册（还没进 main？册号写错？），按没有处理，暂缓行保留`);
                continue;
            }
            for (const f of here) rmSync(join(abs, f), { force: true });
            for (const f of atPin) {
                const dest = join(abs, f);
                mkdirSync(dirname(dest), { recursive: true });
                writeFileSync(dest, git(repoDir, ['cat-file', 'blob', `${row.pin}:${rel}/${f}`], { buffer: true }));
            }
            notes.push(`${liveKey(row)}：钉住 ${row.pin.slice(0, 12)}，${atPin.length ? `换回旧版 ${atPin.length} 个文件` : '线上没有这一册，整册不发'}${here.length ? `（main 上 ${here.length} 个文件不用）` : ''}`);
            for (const ver of versionDirs) {
                const idxPath = join(abs, ver, 'index.json');
                let pinIdx = null;
                try { pinIdx = JSON.parse(git(repoDir, ['cat-file', 'blob', `${row.pin}:${rel}/${ver}/index.json`])); } catch { /* 钉住提交里没有 */ }
                if (!existsSync(idxPath)) continue;
                const raw = readFileSync(idxPath, 'utf8');
                const { idx, delta } = mergeIndexJson(JSON.parse(raw), pinIdx, row.vol);
                writeJsonLike(idxPath, idx, raw);
                const mPath = join(abs, 'manifest.json');
                if (delta !== 0 && existsSync(mPath)) {
                    const mRaw = readFileSync(mPath, 'utf8');
                    const m = JSON.parse(mRaw);
                    const v = Array.isArray(m.versions) ? m.versions.find((x) => x && x.key === ver) : null;
                    if (v && typeof v.chapters_total === 'number') { v.chapters_total += delta; writeJsonLike(mPath, m, mRaw); }
                }
            }
        }
    }
    const tableKeys = new Set(table.map(liveKey));
    const released = [...new Set(liveHeld.filter((r) => !tableKeys.has(liveKey(r))).map((r) => r.book))].sort();
    const heldBooks = [...byBook.keys()].sort();
    const stale = held.filter((r) => (Date.parse(today) - Date.parse(r.since)) / 86400000 > STALE_DAYS);
    const sameState = (a, b) => JSON.stringify(a.map((r) => [r.book, r.vol, r.pin]).sort()) === JSON.stringify(b.map((r) => [r.book, r.vol, r.pin]).sort());
    return { held, released, heldBooks, stale, changed: !sameState(held, liveHeld), notes };
}

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : '';
}

async function loadLive() {
    const f = arg('latest-json');
    if (f) return readJson(f);
    const url = arg('latest-url');
    if (url) {
        const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}cb=${Date.now()}`, { signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new HoldError(`取线上 latest.json 失败：HTTP ${r.status}`);
        return r.json();
    }
    return {};
}

async function main() {
    const textDir = arg('text-dir');
    if (!textDir) throw new HoldError('缺 --text-dir');
    const live = await loadLive();
    const table = process.argv.includes('--from-live')
        ? (Array.isArray(live.heldVolumes) ? live.heldVolumes.map(({ book, vol, reason, since, until }) => ({ book, vol, reason, since, until: until || '' })) : [])
        : readTable(textDir, arg('table') || '');
    const res = applyHold({ textDir, table, live, today: arg('today') || undefined });
    const out = { held: res.held, released: res.released, heldBooks: res.heldBooks, stale: res.stale, changed: res.changed };
    // --fast-list：快路径的变动书清单（[{id,dir}]），把已解除的书并进去，整书按 main 重做
    const fl = arg('fast-list');
    if (fl && res.released.length) {
        const list = readJson(fl);
        for (const id of res.released) if (!list.some((x) => x.id === id)) list.push({ id, dir: bookDir(id) });
        writeFileSync(fl, JSON.stringify(list));
        console.error(`· 已解除的书并进快路径变动清单：${res.released.join('、')}`);
    }
    const line = JSON.stringify(out);
    if (arg('state-out')) writeFileSync(arg('state-out'), line);
    console.log(line);
    const sum = arg('summary');
    const md = ['### 书文暂缓表'];
    if (!res.held.length && !res.released.length) md.push('- 表是空的（或没有这张表），按现状发布');
    for (const n of res.notes) md.push(`- 暂缓：${n}`);
    if (res.released.length) md.push(`- 已解除，本趟整书补发：${res.released.join('、')}`);
    for (const r of res.stale) md.push(`- ⚠ 暂缓超过 ${STALE_DAYS} 天未解除：${r.book}/${r.vol}（自 ${r.since}，原因：${r.reason}）`);
    console.error(md.join('\n'));
    if (sum) appendFileSync(sum, md.join('\n') + '\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    main().catch((e) => {
        console.error(`❌ 暂缓表：${e.message}`);
        process.exit(e instanceof HoldError ? 2 : 1);
    });
}
