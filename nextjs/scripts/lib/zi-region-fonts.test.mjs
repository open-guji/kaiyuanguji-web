import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FONT_DIR, mergeRanges, packRanges, parseCss, parseSourceCss, planSync, renderCoverageTs, renderCss, unpackRanges } from './zi-region-fonts.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../../..');
const ORIGIN = 'https://data.test';
const SRC = [
    '@font-face{font-family:"Source Han Serif VF";src:url(fonts/SourceHanSerif-VF-Basic-Latin-0.woff2) format("woff2");unicode-range:u+20-7e}',
    '@font-face{font-family:"Source Han Serif VF";src:url(fonts/SourceHanSerif-VF-CJK-Unified-Ideographs-17.woff2) format("woff2");unicode-range:u+56fe,u+56f3,u+56f4-56f5}',
    '@font-face{font-family:"Source Han Serif VF";src:url("./fonts/SourceHanSerif-VF-CJK-Unified-Ideographs-Extension-A-0.woff2") format("woff2");unicode-range:U+340?}',
    '@font-face{font-family:"Source Han Serif VF";src:url(fonts/SourceHanSerif-VF-Hangul-Syllables-0.woff2) format("woff2");unicode-range:u+ac00}',
].join('');

test('parseSourceCss：只留汉字块，合并段、认 ? 通配', () => {
    const faces = parseSourceCss(SRC);
    assert.deepEqual(faces.map((f) => f.file), [
        'SourceHanSerif-VF-CJK-Unified-Ideographs-17.woff2',
        'SourceHanSerif-VF-CJK-Unified-Ideographs-Extension-A-0.woff2',
    ]);
    assert.deepEqual(faces[0].ranges, [[0x56f3, 0x56f5], [0x56fe, 0x56fe]]);
    assert.deepEqual(faces[1].ranges, [[0x3400, 0x340f]]);
});

test('renderCss → parseCss → planSync：地址在数据域名的版本目录下，只列缺的', () => {
    const css = renderCss(parseSourceCss(SRC), ORIGIN);
    assert.match(css, /font-family:"KygRegion"/);
    const parts = parseCss(css);
    assert.equal(parts[0].url, `${ORIGIN}/${FONT_DIR}SourceHanSerif-VF-CJK-Unified-Ideographs-17.woff2`);
    assert.equal(parts[0].range, 'U+56F3-56F5,U+56FE');
    assert.deepEqual(planSync(parts, new Set([parts[0].file]), ORIGIN).missing, [parts[1].file]);
    assert.throws(() => planSync(parts, new Set(), 'https://data.other'), /重跑/);
});

test('覆盖表打包往返', () => {
    const r = [[0x3400, 0x4db5], [0x4e00, 0x9fef], [0x2000b, 0x2000b]];
    assert.deepEqual(unpackRanges(packRanges(r)), r);
    assert.deepEqual(mergeRanges([[5, 6], [1, 4]]), [[1, 6]]);
});

test('入库的 region-fonts.css 与覆盖表一致、指向数据域名', () => {
    const origin = JSON.parse(readFileSync(join(ROOT, 'config/hosts.json'), 'utf-8')).data;
    const css = readFileSync(join(ROOT, 'nextjs/src/app/zi/region-fonts.css'), 'utf-8');
    const parts = parseCss(css);
    assert.ok(parts.length > 200);
    assert.deepEqual(planSync(parts, new Set(), origin).missing.length, parts.length);
    const faces = parts.map((p) => ({ file: p.file, ranges: p.range.split(',').map((s) => s.slice(2).split('-').map((x) => parseInt(x, 16))).map(([a, b = a]) => [a, b]) }));
    const ts = readFileSync(join(ROOT, 'nextjs/src/lib/zi/region-coverage.generated.ts'), 'utf-8');
    assert.equal(ts, renderCoverageTs(faces), '覆盖表与 CSS 对不上：重跑 node scripts/zi-region-fonts.mjs gen');
});
