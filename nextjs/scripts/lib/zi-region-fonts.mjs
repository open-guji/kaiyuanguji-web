/**
 * zi-region-fonts.mjs — 字典页（/zi）「地区字形」用的思源宋体可变字体分片：生成 CSS、覆盖表，部署时对账与上传计划。
 *
 * 同一个码位，大陆、香港、台湾、日本、韩国的规范写法常不同（骨、述、令……）。思源宋体是泛中日韩字体，
 * 各地写法都在一个字体里，靠 OpenType `locl` 按元素的 `lang` 选；所以页面上给每一列设 lang，就能并排看到各地字形。
 *
 * 字体来源：npm 包 source-han-vf 0.1.1（Source Han Serif VF 按使用频率切的 woff2，OFL-1.1；GitHub edward-martyr/source-han-vf）。
 * 包里的分片原样转存到本站数据域名 `font/source-han-serif-vf-0.1.1/`，只取汉字块（基本区、扩 A–F、兼容区，241 块、约 21MB），
 * 字族 REGION_FAMILY 只给 /zi 的地区字形用，不进全站字体栈。分片文件名就是包里的名字：版本号写在目录名里，包的 tgz 按 sha512 校验，
 * 版本不变内容就不变，1 年 immutable。
 *
 * `src/app/zi/region-fonts.css` 与 `src/lib/zi/region-coverage.generated.ts` 由 `node scripts/zi-region-fonts.mjs gen` 生成并入库；
 * 部署时 `node scripts/zi-region-fonts.mjs sync` 先查 COS，缺块才下包、校验、传缺的块。
 */

export const REGION_FAMILY = 'KygRegion';
export const PKG = { name: 'source-han-vf', version: '0.1.1' };
export const PKG_TARBALL = `https://registry.npmjs.org/${PKG.name}/-/${PKG.name}-${PKG.version}.tgz`;
/** registry 给的 dist.integrity（2026-12-11 取）：下载的 tgz 必须一致 */
export const PKG_INTEGRITY = 'sha512-gqRgdJxgCqryjrx8NCzObyvzSuim2N+MJtYUH68Cb40Dl30c9z+nDSoj6ICsLA1uar06CsuSkYyGuYgIJf4FaA==';
export const SOURCE_CSS = 'package/source-han-serif-vf.min.css';
export const FONT_DIR = `font/source-han-serif-vf-${PKG.version}/`;
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/** 只取汉字块：基本区、扩 A–F、兼容区及其补充 */
const KEEP_RE = /^SourceHanSerif-VF-CJK-(?:Unified-Ideographs(?:-Extension-[A-F])?|Compatibility-Ideographs(?:-Supplement)?)-\d+\.woff2$/;
const FILE_RE = /^SourceHanSerif-VF-[A-Za-z-]+-\d+\.woff2$/;
const RANGE_RE = /^U\+[0-9A-F]{4,6}(?:-[0-9A-F]{4,6})?(?:,U\+[0-9A-F]{4,6}(?:-[0-9A-F]{4,6})?)*$/;

/** unicode-range 的一段（可带 ? 通配）→ [lo, hi] */
function rangePart(s) {
    const [a, b = a] = s.trim().replace(/^u\+/i, '').split('-');
    return [parseInt(a.replace(/\?/g, '0'), 16), parseInt(b.replace(/\?/g, 'f'), 16)];
}

/** 合并相邻、重叠的段，按起点排 */
export function mergeRanges(ranges) {
    const sorted = ranges.map((r) => [...r]).sort((x, y) => x[0] - y[0]);
    const merged = [];
    for (const r of sorted) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
        else merged.push(r);
    }
    return merged;
}

const fmt = ([a, b]) => (a === b ? `U+${a.toString(16).toUpperCase()}` : `U+${a.toString(16).toUpperCase()}-${b.toString(16).toUpperCase()}`);

/**
 * 读包里的 source-han-serif-vf(.min).css → 汉字块 [{file, ranges: [[lo, hi], …]}]，按文件名排。
 * 只认 `src:url(…/<文件>)` 与 `unicode-range:`；别的块（拉丁、谚文、符号）丢掉。
 */
export function parseSourceCss(css) {
    const out = [];
    for (const blk of css.split('@font-face').slice(1)) {
        const url = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(blk)?.[1];
        const range = /unicode-range:\s*([^;}]+)/.exec(blk)?.[1];
        if (!url || !range) continue;
        const file = url.slice(url.lastIndexOf('/') + 1);
        if (!KEEP_RE.test(file)) continue;
        out.push({ file, ranges: mergeRanges(range.split(',').map(rangePart)) });
    }
    return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** 一块的 @font-face（一行一条，便于 diff）。可变字体：字重 200–900 */
function faceCss(base, { file, ranges }) {
    const range = ranges.map(fmt).join(',');
    if (!FILE_RE.test(file) || !RANGE_RE.test(range)) throw new Error(`zi-region-fonts：块不合规 ${file} ${range.slice(0, 60)}`);
    return `@font-face{font-family:"${REGION_FAMILY}";font-style:normal;font-weight:200 900;font-display:swap;src:url("${base}${file}") format("woff2");unicode-range:${range}}`;
}

export function renderCss(faces, dataOrigin) {
    const base = `${dataOrigin}/${FONT_DIR}`;
    return [
        `/* 由 scripts/zi-region-fonts.mjs gen 生成，勿手改。字典页「地区字形」：思源宋体可变字体（${PKG.name} ${PKG.version}，OFL-1.1）`,
        `   的 ${faces.length} 块汉字分片，托管在本站数据域名。字族 "${REGION_FAMILY}" 只在 /zi 用，各列按 lang 出各地写法（locl）。 */`,
        ...faces.map((f) => faceCss(base, f)),
        '',
    ].join('\n');
}

/** 从生成的 CSS 读回各块 [{url, file, range}]（部署对账、单测用） */
export function parseCss(css) {
    const out = [];
    for (const m of css.matchAll(/src:url\("([^"]+)"\) format\("woff2"\);unicode-range:([^}]+)\}/g)) {
        out.push({ url: m[1], file: m[1].slice(m[1].lastIndexOf('/') + 1), range: m[2] });
    }
    return out;
}

/**
 * 覆盖表打包成一串：各段「与上段末尾的间隔,段长-1」用 36 进制、逗号分隔（1800 多段约 9KB，比数组字面量小五倍）。
 * 读法见 src/lib/zi/region.ts 的 unpackRanges。
 */
export function packRanges(ranges) {
    let prev = -1;
    const out = [];
    for (const [a, b] of mergeRanges(ranges)) {
        out.push(`${(a - prev - 1).toString(36)}.${(b - a).toString(36)}`);
        prev = b;
    }
    return out.join(',');
}

export function unpackRanges(packed) {
    let prev = -1;
    return packed.split(',').map((s) => {
        const [gap, len] = s.split('.').map((x) => parseInt(x, 36));
        const a = prev + 1 + gap;
        prev = a + len;
        return [a, prev];
    });
}

export function renderCoverageTs(faces) {
    const merged = mergeRanges(faces.flatMap((f) => f.ranges));
    return [
        `// 由 scripts/zi-region-fonts.mjs gen 生成，勿手改：src/app/zi/region-fonts.css 各块 unicode-range 的并集（思源宋体 ${PKG.name} ${PKG.version} 收的汉字，`,
        `// ${merged.length} 段）。打包格式见 scripts/lib/zi-region-fonts.mjs 的 packRanges。`,
        `export const REGION_FONT_RANGES_PACKED = '${packRanges(merged)}';`,
        '',
    ].join('\n');
}

/** 部署对账：CSS 各块必须都在数据域名的 FONT_DIR 下；返回要传的文件名 */
export function planSync(cssParts, remoteNames, dataOrigin) {
    const prefix = `${dataOrigin}/${FONT_DIR}`;
    if (!cssParts.length || cssParts.some((p) => p.url !== prefix + p.file || !FILE_RE.test(p.file))) {
        throw new Error(`region-fonts.css 的地址不全在 ${prefix} 下：改了域名或版本请重跑 node scripts/zi-region-fonts.mjs gen`);
    }
    return { dir: FONT_DIR, missing: cssParts.map((p) => p.file).filter((f) => !remoteNames.has(f)) };
}
