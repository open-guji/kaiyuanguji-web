#!/usr/bin/env node
/**
 * text-changed-items.mjs — book-text 两个提交之间，哪些书（条目 id）的文本变了；能不能走增量快路径。
 *
 * 增量更新方案 P2（docs 见项目文件 data-yml-speedup/增量更新方案）：先只算、只报告，不改发布行为。
 * 判定（classify，纯函数）：
 *   · 变动文件路径形如 Book/<分片目录…>/<10 位 id>/…（分片目录都是单字符，id 是第一个长度 ≥ 6 的段）→ 该 id 在变动集合里；
 *   · 下面任一项出现 → 必须全量（fullReasons）：
 *       manifest.json 变（版本可见性／目录集合可能变）、新增或删除了某本书的 index.json／manifest.json（书或版本集合变）、
 *       文件改名、index/（文本索引，影响 has_text 等聚合）、不认识的顶层目录；
 *   · scripts/、docs/、proof/、.claude*、.github/ 和根目录文件不进数据包，忽略；
 *   · 变动书超过 MAX_IDS（默认 300）也走全量：改动太大，增量没有优势。
 * 用法：node ops/text-changed-items.mjs --base <sha> --head <sha> [--repo open-guji/book-text] [--summary <md 文件>]
 *   通过 gh api 取 compare（分页），stdout 输出 JSON：{ mode: 'fast'|'full'|'none', ids, reasons, files }。
 *   取不到比对（base 不是完整 commit、API 失败）→ mode=full，reasons 说明；永远退出 0（只报告）。
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_IDS = 300;
/** GitHub compare 接口的 files 最多给 300 个（12-22 实测：改了 619 个文件只给回 300 个、第 2 页起全空，悄悄漏了 3 部书） */
export const API_FILE_CAP = 300;
const DATA_TOPS = new Set(['Book', 'Work', 'Collection', 'Entity']);
const IGNORED_TOPS = new Set(['scripts', 'docs', 'proof', '.claude', '.claude-inbox', '.github', 'tests']);

/** 路径 → { top, id, rest }；不是条目目录下的文件返回 null */
export function parseItemPath(path) {
    const parts = path.split('/');
    if (!DATA_TOPS.has(parts[0])) return null;
    for (let i = 1; i < parts.length - 1; i++) {
        if (parts[i].length >= 6) return { top: parts[0], id: parts[i], dir: parts.slice(0, i + 1).join('/'), rest: parts.slice(i + 1).join('/') };
        if (parts[i].length !== 1) return null;
    }
    return null;
}

/** files: [{ filename, status, previous_filename? }] */
export function classify(files, { maxIds = MAX_IDS } = {}) {
    const ids = new Set();
    const dirs = {};
    const reasons = [];
    const why = (r) => { if (!reasons.includes(r)) reasons.push(r); };
    for (const f of files) {
        const path = f.filename;
        const top = path.split('/')[0];
        const names = [path, ...(f.previous_filename ? [f.previous_filename] : [])];
        if (f.status === 'renamed') why(`文件改名：${f.previous_filename} → ${path}`);
        for (const p of names) {
            const t = p.split('/')[0];
            if (IGNORED_TOPS.has(t) || !p.includes('/')) continue;
            if (t === 'index') { why(`文本索引有变：${p}`); continue; }
            const it = parseItemPath(p);
            if (!it) { why(`不认识的路径：${p}`); continue; }
            ids.add(it.id);
            dirs[it.id] = it.dir;
            const base = it.rest.split('/').pop();
            if (base === 'manifest.json') why(`manifest.json 变：${it.id}`);
            else if ((f.status === 'added' || f.status === 'removed') && base === 'index.json') why(`新增／删除 index.json（书或版本集合变）：${it.id}/${it.rest}`);
        }
        void top;
    }
    if (ids.size > maxIds) why(`变动的书 ${ids.size} 本，超过 ${maxIds}`);
    const sorted = [...ids].sort();
    if (reasons.length) return { mode: 'full', ids: sorted, dirs, reasons, files: files.length };
    if (!sorted.length) return { mode: 'none', ids: [], dirs: {}, reasons: ['没有影响数据包的文件变动'], files: files.length };
    return { mode: 'fast', ids: sorted, dirs, reasons: [], files: files.length };
}

/**
 * 接口兜底拿到的文件数达到上限就不可信（可能被截断）：判走全量。纯函数，可单测。
 * 正路是 gitFiles（用 git diff 列，没有上限）；只有 git 路取不到时才会走接口。
 */
export function guardTruncated(files, res, cap = API_FILE_CAP) {
    if (files.length < cap) return res;
    const why = `compare 接口最多给 ${cap} 个文件，这次正好 ${files.length} 个，可能被截断（漏书），走全量`;
    return { ...res, mode: 'full', reasons: [why, ...res.reasons] };
}

/** git diff --name-status -z -M 的输出 → [{ filename, status, previous_filename? }]。纯函数，可单测 */
export function parseNameStatusZ(out) {
    const t = out.split('\0');
    const files = [];
    for (let i = 0; i < t.length;) {
        const st = t[i++];
        if (!st) continue;
        const c = st[0];
        if (c === 'R' || c === 'C') {
            const from = t[i++], to = t[i++];
            files.push(c === 'R' ? { filename: to, status: 'renamed', previous_filename: from } : { filename: to, status: 'added' });
        } else {
            const path = t[i++];
            files.push({ filename: path, status: c === 'A' ? 'added' : c === 'D' ? 'removed' : 'modified' });
        }
    }
    return files;
}

/**
 * 正路：只拉历史不拉文件内容（treeless 裸克隆，几十秒），在里面 git diff 列出两个提交之间所有变动文件，没有 300 个的上限。
 * base／head 都得在 main 的历史里，否则抛错（调用方退回接口兜底）。
 */
function gitFiles(repo, base, head) {
    const dir = mkdtempSync(join(tmpdir(), 'text-changed-'));
    try {
        execFileSync('git', ['clone', '-q', '--bare', '--filter=blob:none', '--no-tags', '--single-branch', '-b', 'main', `https://github.com/${repo}.git`, dir], { stdio: ['ignore', 'ignore', 'pipe'] });
        for (const c of [base, head]) execFileSync('git', ['-C', dir, 'cat-file', '-e', `${c}^{commit}`], { stdio: 'ignore' });
        const out = execFileSync('git', ['-C', dir, 'diff', '--name-status', '-z', '-M', base, head], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
        return parseNameStatusZ(out);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function compareFiles(repo, base, head) {
    const out = [];
    for (let page = 1; page <= 30; page++) {
        const raw = execFileSync('gh', ['api', '-X', 'GET', `repos/${repo}/compare/${base}...${head}`, '-f', 'per_page=100', '-f', `page=${page}`, '--jq', '{n:.total_commits,files:[(.files//[])[]|{filename,status,previous_filename}]}'], { encoding: 'utf-8', maxBuffer: 64 << 20 });
        const j = JSON.parse(raw);
        out.push(...j.files);
        if (j.files.length < 100) return out;
    }
    throw new Error('变动文件超过 3000 个');
}

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : '';
}

function main() {
    const repo = arg('repo') || 'open-guji/book-text';
    const base = arg('base');
    const head = arg('head');
    let res;
    try {
        if (!/^[0-9a-f]{40}$/.test(base) || !/^[0-9a-f]{40}$/.test(head)) throw new Error(`base／head 不是完整 commit：'${base.slice(0, 12)}'／'${head.slice(0, 12)}'`);
        let files;
        try {
            files = gitFiles(repo, base, head);
        } catch (e) {
            console.error(`git diff 取不到（${String(e.message).split('\n')[0].slice(0, 120)}），退回 compare 接口`);
            files = compareFiles(repo, base, head);
            res = guardTruncated(files, classify(files));
        }
        res = res || classify(files);
    } catch (e) {
        res = { mode: 'full', ids: [], dirs: {}, reasons: [`取不到比对：${e.message}`], files: 0 };
    }
    console.log(JSON.stringify(res));
    const sum = arg('summary');
    if (sum) {
        const lines = ['### 增量快路径判定（只报告）', `- 模式：\`${res.mode}\`，变动文件 ${res.files} 个，涉及 ${res.ids.length} 本书`];
        if (res.reasons.length) lines.push(...res.reasons.slice(0, 8).map((r) => `- ${r}`));
        appendFileSync(sum, lines.join('\n') + '\n');
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
