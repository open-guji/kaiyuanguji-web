import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import {
    collatedChapterJsons, chapterMdFile, isExtraPath, chapterTxtFile, filterTextsShard, firstChapterOf, isTextKey, buildTextInfo, hasPublicText, newStructureReadable, publicKeys, publicManifest, publicVersions, readManifest,
} from './text-layout.mjs';

function item(files) {
    const root = mkdtempSync(join(tmpdir(), 'text-layout-'));
    for (const [rel, data] of Object.entries(files)) {
        const p = join(root, rel);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
    }
    return root;
}
const ver = (key, extra = {}) => ({ key, kind: 'transcription', label: key, source: key, ...extra });
const idx = (...files) => ({ chapters: files.map((f, i) => ({ n: i + 1, file: f, title: `卷${i + 1}`, has_json: false })) });

test('isExtraPath：顶层 extra/、已登记版本目录下的 extra/ 是工作档；其它路径不算', () => {
    const keys = new Set(['default', 'wikisource']);
    for (const p of ['extra/a.md', 'extra', 'default/extra/source/1册.md', 'wikisource/extra/x.json', 'default/extra']) assert.equal(isExtraPath(p, keys), true, p);
    for (const p of ['default/001.md', 'default/index.json', 'manifest.json', 'fragments/extra/a.json', 'default/sub/extra/a.md', 'default/extra.md', 'default/extras/a.md', 'unlisted/extra/a.md']) assert.equal(isExtraPath(p, keys), false, p);
    assert.equal(isExtraPath('default/extra/a.md', ['default']), true); // 数组也行
    assert.equal(isExtraPath('default/extra/a.md'), false); // 没给版本集：只认顶层
    assert.equal(isExtraPath(undefined, keys), false);
});

test('isTextKey：default 与 [a-z0-9-] 字母开头的非保留字', () => {
    for (const k of ['default', 'collated', 'wikisource', 'wikisource-2', 'open-guji', 'shidian']) assert.equal(isTextKey(k), true, k);
    for (const k of ['manifest', 'fragments', 'sources', 'extra', '001', '3d', 'Wiki', 'a_b', '', 'a/b', '..', undefined, 5]) assert.equal(isTextKey(k), false, String(k));
});

test('章文件名：新结构 file 不带扩展名，md／txt 换算；不再容忍带扩展名的（带了得到明显错误的名字，由构建期核对报出）', () => {
    assert.equal(chapterMdFile('001'), '001.md');
    assert.equal(chapterTxtFile('001'), '001.txt');
    assert.equal(chapterMdFile('001.md'), '001.md.md');
    assert.equal(chapterTxtFile('001.md'), '001.md.txt');
    assert.deepEqual(firstChapterOf({ chapters: [{ n: 1, file: '001', has_json: true }] }), { file: '001', hasJson: true });
    assert.deepEqual(firstChapterOf({ chapters: [{ n: 2, file: '002', char_file: '002.char.json' }] }), { file: '002', hasJson: false, charFile: '002.char.json' });
    assert.equal(firstChapterOf({ chapters: [] }), null);
    assert.equal(firstChapterOf({}), null);
});

test('readManifest：没有文件＝旧结构（null）；有但坏 JSON／没有 versions 抛错（fail closed，不当旧结构）', () => {
    const r = item({ 'a/manifest.json': { id: 'a', versions: [ver('default')] }, 'b/manifest.json': '{oops', 'c/manifest.json': { id: 'c' } });
    try {
        assert.equal(readManifest(join(r, 'a')).versions.length, 1);
        assert.throws(() => readManifest(join(r, 'b')), /不是合法的 manifest/);
        assert.throws(() => readManifest(join(r, 'c')), /b\/manifest\.json|c\/manifest\.json/);
        assert.equal(readManifest(join(r, 'none')), null);
    } finally { rmSync(r, { recursive: true, force: true }); }
});

test('publicVersions／publicManifest：internal 与不合法 key 不公开；无变化原样返回同一对象', () => {
    const m = { id: 'x', versions: [ver('default'), ver('shidian', { visibility: 'internal' }), ver('manifest'), ver('wikisource')] };
    assert.deepEqual(publicVersions(m).map((v) => v.key), ['default', 'wikisource']);
    assert.deepEqual(publicManifest(m).versions.map((v) => v.key), ['default', 'wikisource']);
    const clean = { id: 'y', versions: [ver('default')] };
    assert.equal(publicManifest(clean), clean);
    assert.deepEqual(publicVersions({ id: 'z', visibility: 'internal', versions: [ver('default')] }), []);
    assert.equal(publicManifest({ id: 'z', visibility: 'internal', versions: [ver('default', { visibility: 'internal' })] }), null);
    assert.equal(publicManifest(null), null);
});

test('newStructureReadable：每个公开版本要章目录非空；整理本标记；主版本首章', () => {
    const r = item({
        'w/manifest.json': { id: 'w', versions: [ver('default', { kind: 'collated' }), ver('wikisource'), ver('kanripo'), ver('shidian', { visibility: 'internal' })] },
        'w/default/index.json': idx('001', '002'),
        'w/wikisource/index.json': idx('001'),
        'w/kanripo/index.json': { chapters: [] }, // 空目录：这份不算
        'w/shidian/index.json': idx('001'), // 内部：不算
        'e/manifest.json': { id: 'e', versions: [ver('default')] },
        'e/default/index.json': { chapters: [] },
        'n/default/index.json': idx('001'), // 没有 manifest：旧结构，这里不认
        'p/manifest.json': { id: 'p', visibility: 'internal', versions: [ver('default')] },
        'p/default/index.json': idx('001'),
    });
    try {
        const w = newStructureReadable(join(r, 'w'));
        assert.deepEqual(w.versions.map((v) => v.key), ['default', 'wikisource']);
        assert.equal(w.collated, true);
        assert.deepEqual(w.defaultFirst, { file: '001', hasJson: false });
        assert.equal(newStructureReadable(join(r, 'e')), null);
        assert.equal(newStructureReadable(join(r, 'n')), null);
        assert.equal(newStructureReadable(join(r, 'p')), null);
        assert.deepEqual(publicKeys(join(r, 'w')), ['default', 'wikisource', 'kanripo']);
        // 只有非主版本可读：defaultFirst 为 null，但条目仍可读
        const o = item({ 'o/manifest.json': { id: 'o', versions: [ver('default'), ver('wikisource')] }, 'o/default/index.json': { chapters: [] }, 'o/wikisource/index.json': idx('001') });
        try {
            const x = newStructureReadable(join(o, 'o'));
            assert.equal(x.defaultFirst, null);
            assert.equal(x.versions.length, 1);
        } finally { rmSync(o, { recursive: true, force: true }); }
    } finally { rmSync(r, { recursive: true, force: true }); }
});

test('filterTextsShard：用条目 manifest 的公开 key 集合滤（顶层 internal 的条目即使清单里没标 visibility 也整条丢）', () => {
    const shard = { a: [{ key: 'default' }, { key: 'shidian' }], b: [{ key: 'default' }], c: [{ key: 'default' }] };
    const pk = (id) => ({ a: new Set(['default']), b: new Set() }[id] ?? null); // b：顶层 internal；c：没有 manifest（旧结构）
    assert.deepEqual(filterTextsShard(shard, pk), { a: [{ key: 'default' }], c: [{ key: 'default' }] });
    assert.equal(filterTextsShard({ c: [{ key: 'default' }] }, pk), null);
});

test('filterTextsShard：无内部版本返回 null（原样拷字节）；有则去掉，去空的条目整条丢', () => {
    assert.equal(filterTextsShard({ a: [{ key: 'default' }], b: [] }), null);
    const out = filterTextsShard({ a: [{ key: 'default' }, { key: 'shidian', visibility: 'internal' }], b: [{ key: 'default', visibility: 'internal' }], c: [{ key: 'default' }] });
    assert.deepEqual(out, { a: [{ key: 'default' }], c: [{ key: 'default' }] });
    assert.equal(filterTextsShard(null), null);
});

test('collatedChapterJsons：只取可公开的整理本版本里 has_json 且文件在的章', () => {
    const r = item({
        'w/manifest.json': { id: 'w', versions: [ver('default', { kind: 'collated' }), ver('wikisource'), ver('shidian', { kind: 'collated', visibility: 'internal' })] },
        'w/default/index.json': { chapters: [{ n: 1, file: '001', has_json: true }, { n: 2, file: '002', has_json: false }, { n: 3, file: '003', has_json: true }] },
        'w/default/001.json': {},
        // 003.json 登记了但文件不在：不取
        'w/wikisource/index.json': { chapters: [{ n: 1, file: '001', has_json: true }] }, // 不是整理本：不取
        'w/wikisource/001.json': {},
        'w/shidian/index.json': { chapters: [{ n: 1, file: '001', has_json: true }] }, // internal：不取
        'w/shidian/001.json': {},
    });
    try {
        const got = collatedChapterJsons(join(r, 'w'));
        assert.deepEqual(got.map((c) => `${c.key}/${c.stem}`), ['default/001']);
        assert.ok(got[0].jsonPath.endsWith(join('default', '001.json')));
        assert.deepEqual(collatedChapterJsons(join(r, 'none')), []);
    } finally { rmSync(r, { recursive: true, force: true }); }
});

test('buildTextInfo：只记 book-text 里的可读文本；来源去重、original 看 is_original；没有文本明确写 readable:false', () => {
    const r = item({
        'a/manifest.json': { id: 'a', versions: [
            ver('default', { kind: 'self_collated', source: 'original', is_original: true }),
            ver('wikisource', { kind: 'transcription', source: 'wikisource' }),
            ver('kanripo', { kind: 'transcription', source: 'kanripo' }),
            ver('empty', { kind: 'transcription', source: 'daizhige-wyg' }),
            ver('hidden', { kind: 'transcription', source: 'x', visibility: 'internal' }),
        ] },
        'a/default/index.json': idx('001'),
        'a/wikisource/index.json': idx('001'),
        'a/kanripo/index.json': idx('001'),
        'a/empty/index.json': { chapters: [] },
        'a/hidden/index.json': idx('001'),
        'b/manifest.json': { id: 'b', versions: [ver('default', { kind: 'transcription', source: 'wikisource' })] },
        'b/default/index.json': idx('001'),
        'c/manifest.json': { id: 'c', versions: [ver('default')] },
        'c/default/index.json': { chapters: [] },
    });
    try {
        assert.deepEqual(buildTextInfo(join(r, 'a')), {
            readable: true, count: 3, kinds: ['self_collated', 'transcription'], sources: ['kanripo', 'original', 'wikisource'], original: true,
        });
        assert.deepEqual(buildTextInfo(join(r, 'b')), { readable: true, count: 1, kinds: ['transcription'], sources: ['wikisource'], original: false });
        assert.deepEqual(buildTextInfo(join(r, 'c')), { readable: false }); // 章目录为空：不可读
        assert.deepEqual(buildTextInfo(join(r, 'zzz')), { readable: false }); // 没有这个目录
    } finally { rmSync(r, { recursive: true, force: true }); }
});

test('hasPublicText：有公开版本才算有文本；无目录、无 manifest、全内部都是 false', () => {
    const r = item({
        'a/manifest.json': { versions: [ver('default')] },
        'b/manifest.json': { versions: [ver('default', { visibility: 'internal' })] },
    });
    try {
        assert.equal(hasPublicText(join(r, 'a')), true);
        assert.equal(hasPublicText(join(r, 'b')), false);
        assert.equal(hasPublicText(join(r, 'nope')), false);
    } finally { rmSync(r, { recursive: true, force: true }); }
});
