#!/usr/bin/env node
/**
 * zi-region-fonts.mjs — 字典页「地区字形」的思源宋体分片（说明见 scripts/lib/zi-region-fonts.mjs）。
 *
 *   node scripts/zi-region-fonts.mjs gen    换包版本或数据域名后跑：下包、校验，重写 src/app/zi/region-fonts.css
 *                                           与 src/lib/zi/region-coverage.generated.ts（两个都入库）。
 *   node scripts/zi-region-fonts.mjs sync   部署时跑（deploy.yml）：CSS 列的块 COS 上都有就什么也不做；缺了才下包、
 *                                           校验 sha512、与入库 CSS 对账，再传缺的块（font/woff2，1 年 immutable）。
 *                                           要 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET（COS_REGION 缺省 ap-shanghai）。
 *
 * 本地已有包时可设 SOURCE_HAN_VF_TGZ=<tgz 路径>，省得再下（同样校验 sha512）。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    IMMUTABLE_CACHE, PKG_INTEGRITY, PKG_TARBALL, SOURCE_CSS,
    parseCss, parseSourceCss, planSync, renderCoverageTs, renderCss,
} from './lib/zi-region-fonts.mjs';
import { createCosOps, requireCosSdk, runQueue } from './lib/h1-sync-core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const CSS_FILE = join(ROOT, 'nextjs/src/app/zi/region-fonts.css');
const COVERAGE_FILE = join(ROOT, 'nextjs/src/lib/zi/region-coverage.generated.ts');
const DATA_ORIGIN = JSON.parse(readFileSync(join(ROOT, 'config/hosts.json'), 'utf-8')).data;

/** 取包（下载或本地）、校验 sha512、解到临时目录；返回解包目录（内含 package/） */
async function fetchPackage() {
    let buf;
    if (process.env.SOURCE_HAN_VF_TGZ) buf = readFileSync(process.env.SOURCE_HAN_VF_TGZ);
    else {
        const res = await fetch(PKG_TARBALL);
        if (!res.ok) throw new Error(`下载 ${PKG_TARBALL} 失败：HTTP ${res.status}`);
        buf = Buffer.from(await res.arrayBuffer());
    }
    const got = `sha512-${createHash('sha512').update(buf).digest('base64')}`;
    if (got !== PKG_INTEGRITY) throw new Error(`包校验不对：${got}，应为 ${PKG_INTEGRITY}`);
    const dir = mkdtempSync(join(tmpdir(), 'zi-region-fonts-'));
    writeFileSync(join(dir, 'pkg.tgz'), buf);
    const r = spawnSync('tar', ['-xzf', 'pkg.tgz', '--no-same-owner', 'package/fonts', SOURCE_CSS], { cwd: dir, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`解包失败（退出码 ${r.status}）`);
    return dir;
}

function readFaces(dir) {
    const faces = parseSourceCss(readFileSync(join(dir, SOURCE_CSS), 'utf-8'));
    for (const f of faces) if (!existsSync(join(dir, 'package/fonts', f.file))) throw new Error(`包里没有 ${f.file}`);
    return faces;
}

async function gen() {
    const faces = readFaces(await fetchPackage());
    writeFileSync(CSS_FILE, renderCss(faces, DATA_ORIGIN));
    writeFileSync(COVERAGE_FILE, renderCoverageTs(faces));
    console.log(`✔ ${faces.length} 块；已写 ${CSS_FILE}、${COVERAGE_FILE}`);
}

async function sync() {
    const cssParts = parseCss(readFileSync(CSS_FILE, 'utf-8'));
    for (const k of ['COS_SECRET_ID', 'COS_SECRET_KEY', 'COS_BUCKET']) if (!process.env[k]) throw new Error(`缺 ${k}`);
    const COS = requireCosSdk();
    const cos = new COS({ SecretId: process.env.COS_SECRET_ID, SecretKey: process.env.COS_SECRET_KEY, Timeout: 60 * 1000 });
    const ops = createCosOps({ cos, bucket: process.env.COS_BUCKET, region: process.env.COS_REGION || 'ap-shanghai' });
    const { dir: prefix } = planSync(cssParts, new Set(), DATA_ORIGIN); // 先校验地址
    const remote = await ops.listPrefixEtags(prefix);
    const { missing } = planSync(cssParts, new Set(remote.keys()), DATA_ORIGIN);
    console.log(`· zi-region-fonts：CSS ${cssParts.length} 块，COS ${prefix} 已有 ${remote.size}，缺 ${missing.length}`);
    if (!missing.length) return;

    const dir = await fetchPackage();
    const expect = parseCss(renderCss(readFaces(dir), DATA_ORIGIN));
    if (JSON.stringify(expect) !== JSON.stringify(cssParts)) throw new Error('包里的分片与入库 region-fonts.css 对不上：重跑 gen 并提交');
    let failed = 0;
    await runQueue(missing, 8, async (file) => {
        try {
            await ops.uploadOne({ full: join(dir, 'package/fonts', file) }, prefix + file, IMMUTABLE_CACHE, 'font/woff2');
        } catch (e) {
            failed++; console.error(`::error::上传失败 ${file}：${e?.message || e}`);
        }
    }, 'zi-region-fonts');
    if (failed) throw new Error(`${failed} 块没传上`);
    console.log(`✔ zi-region-fonts：传了 ${missing.length} 块`);
}

const cmd = process.argv[2];
try {
    if (cmd === 'gen') await gen();
    else if (cmd === 'sync') await sync();
    else { console.error('用法：node scripts/zi-region-fonts.mjs gen|sync'); process.exit(2); }
} catch (e) {
    console.error(`❌ ${e.message}`);
    process.exit(1);
}
