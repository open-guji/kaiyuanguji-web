/**
 * reader-files.test.mjs — 对读章阅读器瘦身副本（GUJI-700 P1-2）：
 * 副本经 book-index-ui 的读法（adaptCharCord／iiifVolumeOf／adaptPunctJson）得到的结果与原文件逐字段相同；
 * 打包时写副本、回写 index.json、删旧副本。
 * 用法：node --test scripts/lib/reader-files.test.mjs
 * 设了 READER_FILES_SAMPLE_DIR（含 002.char.json／002.cord.json／002.punct.json 的目录）时，再拿真样本章比一遍。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adaptCharCord, adaptEntityJson, adaptPunctJson, iiifVolumeOf } from 'book-index-ui';
import { buildItemReaderFiles, READER_CHAR_SUFFIX, READER_CORD_SUFFIX, READER_ENTITY_SUFFIX, READER_PUNCT_SUFFIX, slimChar, slimCord, slimEntity, slimPunct } from './reader-files.mjs';

const canvas = (n) => ({ id: `https://data.test/iiif/bk/canvas/02/${n}`, seq: n, width: 1000, height: 1400 });
const CHAR = {
    version: '1.0.1', book_id: 'bk', volume: 2,
    pages: [
        { page: 1, columns: [] },
        { page: 3, label: '三', columns: [{ col: 1, raised: 1, cells: [{ a: '3:1:1', c: '欽' }, { a: '3:1:2', c: '定', lane: 'left' }] }, { col: 2, kind: 'blank', cells: [] }] },
        { page: 4, columns: [{ col: 1, cells: [{ a: '4:1:1a', c: '四' }, { a: '4:1:1b', c: '庫' }] }] },
    ],
};
const CORD = {
    $schema: 'x', book_id: 'bk', volume: 2,
    pages: [
        { page: 1, canvas: canvas('0001'), image: { width: 1000, height: 1400, sha256: 'ab' }, producers: [{ x: 1 }], regions: [], columns: [], marks: [], cells: [] },
        { page: 2, canvas: canvas('0002'), cells: [] },
        { page: 3, canvas: { id: canvas('0003').id, seq: '0003' }, image: { width: 900, height: 1300 }, regions: [{ r: 1 }], cells: [{ a: '3:1:1', box: [1, 2, 3, 4], id: 'g1' }, { a: '3:1:2', box: [5, 6, 7, 8], id: 'g2' }, { id: 'noanchor', box: [0, 0, 1, 1] }] },
        { page: 4, canvas: canvas('0004'), cells: [{ a: '4:1:1a', box: [1, 1, 2, 2], id: 'g3' }, { a: '4:1:1b' }] },
    ],
};
const PUNCT = {
    version: '1.0.0', book_id: 'bk', metadata: { m: 1 }, stats: { n: 3 },
    punctuations: [
        { mark: '#', kind: 'heading', pos: 'before', char_offset: 0, anchor: '3:1:1', label: '卷一', source: 'claude' },
        { mark: '。', kind: 'point', pos: 'after', char_offset: 2, pre_char: '定', anchor: '3:1:2', source: 'rule' },
        { mark: '\n\n', kind: 'break', pos: 'after', anchor: '4:1:1a', id: 'p3' },
    ],
};

const ENTITY = {
    version: '1.10.0', text_version: '1.0.1', book_id: 'bk', volume: 2, metadata: { creator: 'x' }, stats: { total_entities: 3 },
    entities: [
        { id: 'e1', type: 'people', text: '王弼', anchor: { start: '3:1:1', end: '3:1:2' }, span: { start_offset: 0, end_offset: 2 },
          target: { status: 'matched', entity_id: 'hixhd2h9bne6', canonical_name: '王弼', href: 'book-index://Entity/hixhd2h9bne6' }, source: '补标:N8' },
        { id: 'e2', type: 'works', text: '庫', anchor: { start: '4:1:1b', end: '4:1:1b' }, span: { start_offset: 3, end_offset: 4 },
          target: { status: 'matched', href: 'book-index://Entity/abcdefgh1234' }, source: 'glm', group: 'g1' },
        { id: 'e3', type: 'places', text: '四', anchor: { start: '4:1:1a', end: '4:1:1a' }, span: { start_offset: 2, end_offset: 3 },
          target: { status: 'new_candidate', confidence: 0.4, note: 'n' }, source: 'glm' },
    ],
};

test('entity 副本：adaptEntityJson 结果相同；source／metadata／stats 去掉，有 entity_id 时去掉 href，顶层 version 留着', () => {
    const slim = slimEntity(ENTITY);
    assert.deepEqual(adaptEntityJson(slim), adaptEntityJson(ENTITY));
    assert.deepEqual(Object.keys(slim).sort(), ['book_id', 'entities', 'text_version', 'version', 'volume']);
    assert.ok(!JSON.stringify(slim).includes('source'));
    assert.equal(slim.entities[0].target.href, undefined);
    assert.equal(slim.entities[1].target.href, 'book-index://Entity/abcdefgh1234'); // 没有 entity_id 时靠 href 兜底
});

test('char 副本：内容与原文件相同', () => {
    assert.deepEqual(slimChar(CHAR), CHAR);
});

test('cord 副本：adaptCharCord 与 iiifVolumeOf 结果与原文件相同，用不到的字段都去掉', () => {
    const slim = slimCord(CORD);
    assert.deepEqual(adaptCharCord(CHAR, slim), adaptCharCord(CHAR, CORD));
    assert.deepEqual(iiifVolumeOf(slim), iiifVolumeOf(CORD));
    const text = JSON.stringify(slim);
    for (const gone of ['producers', 'regions', 'marks', 'sha256', '"id":"g1"', 'noanchor']) assert.ok(!text.includes(gone), gone);
    assert.deepEqual(slim.pages[2].image, { width: 900, height: 1300 }); // canvas 缺尺寸时要靠它
    assert.equal(slim.$schema, 'x');
});

test('cord 副本：保留框几何表与格上的 fr 下标（校对页擦框线用）', () => {
    const cord = { pages: [{ page: 1, canvas: { id: 'c', seq: '0001', width: 10, height: 10 }, frames: [{ k: 's', p: [1, 2] }],
        cells: [{ a: '1:1:1', box: [1, 2, 3, 4], fr: 0, id: 'x' }, { a: '1:1:2', box: [1, 2, 3, 4] }] }] };
    const slim = slimCord(cord);
    assert.deepEqual(slim.pages[0].frames, [{ k: 's', p: [1, 2] }]);
    assert.equal(slim.pages[0].cells[0].fr, 0);
    assert.ok(!('fr' in slim.pages[0].cells[1]));
});

test('cord 副本：保留校对页要的格 u、切缝 cut 与页 cells_sha（12-29：原来被删，校对页判不出过期、画不出折线）', () => {
    const cut = { t: [[1, 2], [3, 2.5]], b: [[1, 6], [3, 6]] };
    const cord = { pages: [{ page: 1, cells_sha: 'abc+def@alt1', canvas: { seq: '0001', width: 10, height: 10 },
        cells: [{ a: '1:1:1', box: [1, 2, 3, 4], u: 7, cut }, { a: '1:1:2', box: [1, 2, 3, 4], u: 'x', cut: null }] }] };
    const slim = slimCord(cord);
    assert.equal(slim.pages[0].cells_sha, 'abc+def@alt1');
    assert.deepEqual(slim.pages[0].cells[0], { a: '1:1:1', box: [1, 2, 3, 4], u: 7, cut });
    assert.deepEqual(slim.pages[0].cells[1], { a: '1:1:2', box: [1, 2, 3, 4] });
    assert.ok(!('cells_sha' in slimCord({ pages: [{ page: 2, cells: [] }] }).pages[0]));
});

test('punct 副本：adaptPunctJson 结果相同；source／char_offset／metadata／stats 去掉', () => {
    const slim = slimPunct(PUNCT);
    assert.deepEqual(adaptPunctJson(slim), adaptPunctJson(PUNCT));
    assert.deepEqual(Object.keys(slim).sort(), ['book_id', 'punctuations', 'version']);
    assert.ok(!JSON.stringify(slim).includes('source') && !JSON.stringify(slim).includes('char_offset'));
});

test('打包：对读章写副本并记进 index.json，非对读章不动；源里缺了的章删掉旧副本与字段', () => {
    const item = mkdtempSync(join(tmpdir(), 'rf-'));
    const dir = join(item, 'default');
    mkdirSync(dir);
    writeFileSync(join(dir, 'index.json'), JSON.stringify({ chapters: [
        { file: '002', char_file: '002.char.json', cord_file: '002.cord.json', punct_file: '002.punct.json', entity_file: '002.entity.json' },
        { file: '003', title: '非对读' },
        { file: '004', char_file: '004.char.json', cord_file: '004.cord.json', reader_cord_file: '004.cord.reader.json', reader_punct_file: 'x' },
    ] }));
    writeFileSync(join(dir, '002.cord.json'), JSON.stringify(CORD));
    writeFileSync(join(dir, '002.punct.json'), JSON.stringify(PUNCT));
    writeFileSync(join(dir, '002.entity.json'), JSON.stringify(ENTITY, null, 2));
    writeFileSync(join(dir, '002.char.json'), JSON.stringify(CHAR, null, 2));
    writeFileSync(join(dir, `007${READER_ENTITY_SUFFIX}`), 'stale');
    writeFileSync(join(dir, `004${READER_CORD_SUFFIX}`), 'stale'); // 004 的 cord 取不到
    writeFileSync(join(dir, `009${READER_PUNCT_SUFFIX}`), 'stale');
    assert.equal(buildItemReaderFiles(item), 4);
    const idx = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf-8'));
    assert.equal(idx.chapters[0].reader_cord_file, '002.cord.reader.json');
    assert.equal(idx.chapters[0].reader_punct_file, '002.punct.reader.json');
    assert.equal(idx.chapters[0].reader_entity_file, '002.entity.reader.json');
    assert.equal(idx.chapters[0].reader_char_file, '002.char.reader.json');
    assert.equal(readFileSync(join(dir, `002${READER_CHAR_SUFFIX}`), 'utf-8'), JSON.stringify(CHAR)); // 不带缩进
    assert.deepEqual(JSON.parse(readFileSync(join(dir, `002${READER_ENTITY_SUFFIX}`), 'utf-8')), slimEntity(ENTITY));
    assert.equal(existsSync(join(dir, `007${READER_ENTITY_SUFFIX}`)), false);
    assert.deepEqual(idx.chapters[1], { file: '003', title: '非对读' });
    assert.equal(idx.chapters[2].reader_cord_file, undefined);
    assert.equal(idx.chapters[2].reader_punct_file, undefined);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, `002${READER_CORD_SUFFIX}`), 'utf-8')), slimCord(CORD));
    assert.equal(existsSync(join(dir, `004${READER_CORD_SUFFIX}`)), false);
    assert.equal(existsSync(join(dir, `009${READER_PUNCT_SUFFIX}`)), false);
    // 再跑一遍：index.json 不再改动
    const before = readFileSync(join(dir, 'index.json'), 'utf-8');
    buildItemReaderFiles(item);
    assert.equal(readFileSync(join(dir, 'index.json'), 'utf-8'), before);
});

test('条目输出目录不存在（整个条目 internal，没拷）：返回 0，不抛错', () => {
    assert.equal(buildItemReaderFiles(join(tmpdir(), 'rf-nonexistent-dir')), 0);
});

test('真样本章（设 READER_FILES_SAMPLE_DIR 才跑）：读法结果逐字段相同', (t) => {
    const d = process.env.READER_FILES_SAMPLE_DIR;
    if (!d || !existsSync(join(d, '002.cord.json'))) return t.skip('没设 READER_FILES_SAMPLE_DIR');
    const read = (f) => JSON.parse(readFileSync(join(d, f), 'utf-8'));
    const [char, cord, punct] = ['002.char.json', '002.cord.json', '002.punct.json'].map(read);
    assert.deepEqual(adaptCharCord(char, slimCord(cord)), adaptCharCord(char, cord));
    assert.deepEqual(iiifVolumeOf(slimCord(cord)), iiifVolumeOf(cord));
    assert.deepEqual(adaptPunctJson(slimPunct(punct)), adaptPunctJson(punct));
    if (existsSync(join(d, '002.entity.json'))) {
        const entity = read('002.entity.json');
        assert.deepEqual(adaptEntityJson(slimEntity(entity)), adaptEntityJson(entity));
    }
});

test('cord 副本：插图块的框（marks.figure）留 fig＋box，别的 marks 与多余字段去掉；没有图的页不带 marks 键', () => {
    const cord = {
        pages: [
            { page: 1, canvas: canvas('0001'), cells: [], marks: [{ kind: 'blank', id: 'm1', col: 1, slot: 1, box: [1, 1, 2, 2] }, { kind: 'excluded', id: 'm2', box: [3, 3, 4, 4], note: 'x' }] },
            { page: 2, canvas: canvas('0002'), cells: [], marks: [
                { kind: 'figure', id: 'm3', fig: 'p2-fig1', col: 2, span: 4, box: [10, 20, 30, 40] },
                { kind: 'figure', id: 'm4', box: [1, 2, 3, 4] }, // 没有 fig：丢
                { kind: 'seal', id: 'm5', box: [5, 5, 6, 6] },
            ] },
        ],
    };
    const slim = slimCord(cord);
    assert.equal('marks' in slim.pages[0], false);
    assert.deepEqual(slim.pages[1].marks, [{ kind: 'figure', fig: 'p2-fig1', box: [10, 20, 30, 40] }]);
});

// ── book-text 格式瘦身 v0.3（punct／entity：default_source 提到文件头，条目可缺 source／char_offset／span）：新旧两种都认 ──
function toV03Punct(p) {
    const { source, char_offset: _o, ...rest } = p;
    return source === 'ds' ? rest : { ...rest, source };
}

test('v0.3 punct：文件头 default_source、条目无 source／char_offset，副本与旧格式逐字节相同', () => {
    const old = { ...PUNCT, punctuations: PUNCT.punctuations.map((p) => ({ ...p, source: p.source ?? 'ds', char_offset: p.char_offset ?? 0 })) };
    const neu = { ...old, default_source: 'ds', punctuations: old.punctuations.map(toV03Punct) };
    assert.deepEqual(slimPunct(neu), slimPunct(old));
    assert.deepEqual(adaptPunctJson(slimPunct(neu)), adaptPunctJson(old));
    assert.ok(!('default_source' in slimPunct(neu)));
});

test('v0.3 entity：default_source、无 span／source，anchor 仍对位；副本不带 default_source', () => {
    const old = { ...ENTITY, entities: ENTITY.entities.map((e) => ({ ...e, source: 'ds' })) };
    const neu = { ...old, default_source: 'ds', entities: old.entities.map(({ source: _s, span: _p, ...e }) => e) };
    const slim = slimEntity(neu);
    assert.ok(!('default_source' in slim));
    assert.deepEqual(slimEntity({ ...old, entities: old.entities.map(({ span: _p, ...e }) => e) }), slim);
    // 注意：有 span 时 adaptEntityJson 按偏移排序，没有 span 就保持文件顺序——按 anchor 比较，不比顺序
    const key = (list) => list.map((e) => `${e.anchor.start}~${e.anchor.end}`).sort();
    assert.deepEqual(key(adaptEntityJson(slim)), key(adaptEntityJson(ENTITY)));
    assert.equal(adaptEntityJson(slim).length, 3); // 没有 span 的条目照收
});

// 设了 READER_FILES_V03_PAIRS_DIR（含 <名>.{punct,entity}.{old,new}.json）时，拿真样本比旧／新格式
const PAIRS = process.env.READER_FILES_V03_PAIRS_DIR;
test('真样本：新旧格式的阅读器副本一致', { skip: !PAIRS }, async () => {
    const { readdirSync } = await import('node:fs');
    let n = 0;
    for (const f of readdirSync(PAIRS).filter((x) => x.endsWith('.old.json') && statSyncSize(join(PAIRS, x)) > 0)) {
        const kind = f.includes('.punct.') ? 'punct' : 'entity';
        const slim = kind === 'punct' ? slimPunct : slimEntity;
        const o = slim(JSON.parse(readFileSync(join(PAIRS, f), 'utf-8')));
        const nw = slim(JSON.parse(readFileSync(join(PAIRS, f.replace('.old.', '.new.')), 'utf-8')));
        if (kind === 'entity') for (const e of [...o.entities, ...nw.entities]) delete e.span; // 本批新格式仍带 span，旧格式也比对不带 span 的情形
        const strip = ({ $schema: _a, version: _v, text_version: _t, ...r }) => r;
        assert.deepEqual(strip(nw), strip(o), f);
        n++;
    }
    assert.ok(n > 0);
});
function statSyncSize(p) { return readFileSync(p).length; }
