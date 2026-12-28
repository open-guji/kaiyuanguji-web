import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyHold, bookDir, HoldError, isVolFile, mergeIndexJson, parseHoldTable, readTable } from '../apply-hold.mjs';

const ID = '988g89tszv';
const REL = bookDir(ID);
const sh = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, rel, content) => { const p = join(dir, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); };
const chap = (file, n, extra = {}) => ({ n, file, title: `卷${file}`, char_file: `${file}.char.json`, pages: '1-9', ...extra });
const idx = (chs) => JSON.stringify({ book_id: ID, total_chapters: chs.length, chapters: chs }, null, 2) + '\n';
const manifest = (n) => JSON.stringify({ id: ID, versions: [{ key: 'default', chapters_total: n }] }, null, 2) + '\n';

/** 旧版（线上）：册 01、09（含 lineage 一份），目录 2 项；main：09 改了、新增册 10、090 是另一册、目录 4 项 */
function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'hold-'));
    sh(dir, 'init', '-q');
    put(dir, `${REL}/default/01.char.json`, 'c01');
    put(dir, `${REL}/default/09.char.json`, 'c09-old');
    put(dir, `${REL}/default/09.cord.json`, 'cord09-old');
    put(dir, `${REL}/default/lineage/revisions/09-aaaa11.tsv`, 'rev-old');
    put(dir, `${REL}/default/index.json`, idx([chap('01', 1), chap('09', 9, { text_version: '0.1.0' })]));
    put(dir, `${REL}/manifest.json`, manifest(2));
    sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'old');
    const pin = sh(dir, 'rev-parse', 'HEAD');
    put(dir, `${REL}/default/09.char.json`, 'c09-NEW');
    put(dir, `${REL}/default/09.cord.json`, 'cord09-NEW');
    put(dir, `${REL}/default/09.entity.json`, 'ent09-NEW'); // main 上新增的同册文件
    put(dir, `${REL}/default/lineage/revisions/09-bbbb22.tsv`, 'rev-new');
    put(dir, `${REL}/default/10.char.json`, 'c10-NEW');
    put(dir, `${REL}/default/090.char.json`, 'c090');
    put(dir, `${REL}/default/index.json`, idx([chap('01', 1), chap('09', 9, { text_version: '0.2.0' }), chap('10', 10), chap('090', 90)]));
    put(dir, `${REL}/manifest.json`, manifest(4));
    sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'new');
    return { dir, pin };
}
const row = (vol, since = '2026-12-20') => ({ book: ID, vol, reason: '等 GM2 读回', since, until: '' });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');

test('isVolFile：册号后必须紧跟点（09 不配 090）；lineage 的册号后是 - 和十六进制', () => {
    assert.ok(isVolFile('default/09.char.json', '09'));
    assert.ok(!isVolFile('default/090.char.json', '09'));
    assert.ok(isVolFile('default/lineage/revisions/09-aaaa11.tsv', '09'));
    assert.ok(!isVolFile('default/lineage/revisions/090-aaaa11.tsv', '09'));
    assert.ok(!isVolFile('default/lineage/revisions/09-02-aaaa11.tsv', '09'));
    assert.ok(!isVolFile('default/index.json', '09'));
    assert.ok(!isVolFile('manifest.json', '09'));
});

test('parseHoldTable：好表、空表通过；坏表一律抛 HoldError（不当空表）', () => {
    assert.deepEqual(parseHoldTable('[]'), []);
    assert.equal(parseHoldTable(JSON.stringify([row('09')]))[0].until, '');
    for (const bad of ['', '{', '{}', '[1]', '[{"book":"x"}]',
        JSON.stringify([{ ...row('09'), extra: 1 }]), JSON.stringify([{ ...row('09'), since: '12/20' }]),
        JSON.stringify([{ ...row('09'), until: 'soon' }]), JSON.stringify([{ ...row('09'), reason: ' ' }]),
        JSON.stringify([row('09'), row('09')]), JSON.stringify([{ ...row('09'), vol: '0.9' }])]) {
        assert.throws(() => parseHoldTable(bad), HoldError, bad);
    }
});

test('mergeIndexJson：换回旧项、新册去掉、旧有新无补回，total_chapters 随数量变', () => {
    const head = JSON.parse(idx([chap('01', 1), chap('09', 9, { v: 'new' }), chap('10', 10)]));
    const pin = JSON.parse(idx([chap('01', 1), chap('09', 9, { v: 'old' }), chap('11', 11)]));
    let r = mergeIndexJson(head, pin, '09');
    assert.equal(r.idx.chapters[1].v, 'old'); assert.equal(r.delta, 0); assert.equal(r.idx.total_chapters, 3);
    r = mergeIndexJson(head, pin, '10');
    assert.deepEqual(r.idx.chapters.map((c) => c.file), ['01', '09']); assert.equal(r.idx.total_chapters, 2); assert.equal(r.delta, -1);
    r = mergeIndexJson(head, pin, '11'); // main 删了、线上有：补回，按 n 排
    assert.deepEqual(r.idx.chapters.map((c) => c.file), ['01', '09', '10', '11']); assert.equal(r.idx.total_chapters, 4);
});

test('applyHold：旧册整册换回钉住版本，新增的同册文件去掉，别的册不动，目录与 manifest 对得上线上', () => {
    const { dir, pin } = fixture();
    try {
        const r = applyHold({ textDir: dir, table: [row('09')], live: { textCommitId: pin }, today: '2026-12-23' });
        assert.equal(read(dir, `${REL}/default/09.char.json`), 'c09-old');
        assert.equal(read(dir, `${REL}/default/09.cord.json`), 'cord09-old');
        assert.ok(!existsSync(join(dir, `${REL}/default/09.entity.json`)), 'main 上新增的同册文件要去掉');
        assert.ok(existsSync(join(dir, `${REL}/default/lineage/revisions/09-aaaa11.tsv`)));
        assert.ok(!existsSync(join(dir, `${REL}/default/lineage/revisions/09-bbbb22.tsv`)));
        assert.equal(read(dir, `${REL}/default/10.char.json`), 'c10-NEW', '别的册不动');
        assert.equal(read(dir, `${REL}/default/090.char.json`), 'c090', '090 不是 09');
        const ix = JSON.parse(read(dir, `${REL}/default/index.json`));
        assert.equal(ix.chapters.find((c) => c.file === '09').text_version, '0.1.0');
        assert.equal(ix.total_chapters, 4);
        assert.equal(r.held[0].pin, pin);
        assert.equal(r.changed, true);
        assert.deepEqual(r.heldBooks, [ID]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('applyHold：线上从没有过的新册被暂缓＝整册不发，整书目录里也不出现，manifest 总数同步减', () => {
    const { dir, pin } = fixture();
    try {
        applyHold({ textDir: dir, table: [row('10')], live: { textCommitId: pin } });
        assert.ok(!existsSync(join(dir, `${REL}/default/10.char.json`)));
        const ix = JSON.parse(read(dir, `${REL}/default/index.json`));
        assert.deepEqual(ix.chapters.map((c) => c.file), ['01', '09', '090']);
        assert.equal(ix.total_chapters, 3);
        assert.equal(JSON.parse(read(dir, `${REL}/manifest.json`)).versions[0].chapters_total, 3);
        assert.equal(read(dir, `${REL}/default/09.char.json`), 'c09-NEW', '没暂缓的册照 main');
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('applyHold：沿用线上记的钉住提交；表里删掉的行进 released，整书补发', () => {
    const { dir, pin } = fixture();
    try {
        const head = sh(dir, 'rev-parse', 'HEAD');
        const live = { textCommitId: head, heldVolumes: [{ ...row('09'), pin }, { ...row('10'), pin }] };
        const r = applyHold({ textDir: dir, table: [row('09')], live });
        assert.equal(r.held[0].pin, pin, '钉住的是线上记的那版，不是当前线上 textCommitId');
        assert.equal(read(dir, `${REL}/default/09.char.json`), 'c09-old');
        assert.deepEqual(r.released, [ID]);
        assert.equal(r.changed, true);
        const same = applyHold({ textDir: dir, table: [row('09'), row('10')], live });
        assert.equal(same.changed, false, '表与线上一致＝没有新活');
        assert.deepEqual(same.released, []);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('applyHold：册号两边都没有只记警告不停；线上缺 textCommitId、钉住提交取不到，仍抛 HoldError', () => {
    const { dir, pin } = fixture();
    try {
        const r = applyHold({ textDir: dir, table: [row('77')], live: { textCommitId: pin } });
        assert.ok(r.notes.some((n) => n.includes('⚠') && n.includes('77')), '警告要写进 notes');
        assert.deepEqual(r.held.map((h) => h.vol), ['77'], '暂缓行保留');
        // 同表里别的册照常处理：09 仍整册换回旧版
        const r2 = applyHold({ textDir: dir, table: [row('77'), row('09')], live: { textCommitId: pin } });
        assert.equal(readFileSync(join(dir, REL, 'default/09.char.json'), 'utf8'), 'c09-old');
        assert.equal(r2.held.length, 2);
        assert.throws(() => applyHold({ textDir: dir, table: [row('09')], live: {} }), HoldError);
        assert.throws(() => applyHold({ textDir: dir, table: [row('09')], live: { textCommitId: 'f'.repeat(40) } }), HoldError);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('applyHold：超过 7 天没解除进 stale，7 天内不进', () => {
    const { dir, pin } = fixture();
    try {
        const r = applyHold({ textDir: dir, table: [row('09', '2026-12-10'), row('10', '2026-12-20')], live: { textCommitId: pin }, today: '2026-12-23' });
        assert.deepEqual(r.stale.map((x) => x.vol), ['09']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('readTable：没有这张表＝空；表在 git 里却读不到、或写坏了＝报错', () => {
    const { dir } = fixture();
    try {
        assert.deepEqual(readTable(dir), []);
        put(dir, 'publish-hold.json', '[]');
        assert.deepEqual(readTable(dir), []);
        put(dir, 'publish-hold.json', '[oops');
        assert.throws(() => readTable(dir), HoldError);
        put(dir, 'publish-hold.json', '[]'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'table');
        rmSync(join(dir, 'publish-hold.json'));
        assert.throws(() => readTable(dir), HoldError, 'git 里有、工作树里没有');
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('buildView：原目录不动，暂缓的书是真拷贝并按旧版改写，其余是符号链接；原目录里的 .git 在视图里也能用', async () => {
    const { buildView } = await import('../apply-hold.mjs');
    const { lstatSync } = await import('node:fs');
    const { dir, pin } = fixture();
    const view = mkdtempSync(join(tmpdir(), 'hold-view-'));
    try {
        put(dir, 'Book/a/b/c/otherbook/default/01.char.json', 'other');
        put(dir, 'README.md', 'r');
        sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'more');
        buildView(dir, view, [REL]);
        applyHold({ textDir: view, repoDir: dir, table: [row('09')], live: { textCommitId: pin } });
        assert.equal(read(view, `${REL}/default/09.char.json`), 'c09-old');
        assert.equal(read(dir, `${REL}/default/09.char.json`), 'c09-NEW', '原目录不动');
        assert.ok(lstatSync(join(view, 'README.md')).isSymbolicLink());
        assert.ok(lstatSync(join(view, 'Book/a')).isSymbolicLink());
        assert.ok(!lstatSync(join(view, REL)).isSymbolicLink());
        assert.equal(sh(view, 'rev-parse', 'HEAD'), sh(dir, 'rev-parse', 'HEAD'));
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(view, { recursive: true, force: true }); }
});

test('holdView（搜索渲染用）：表空＝原目录；表非空＝按线上 latest.json 钉住的视图；线上取不到＝抛错而不退回读 main', async () => {
    const { holdView } = await import('../apply-hold.mjs');
    const { createServer } = await import('node:http');
    const { dir, pin } = fixture();
    let status = 200;
    const srv = createServer((req, res) => { res.statusCode = status; res.end(JSON.stringify({ textCommitId: pin })); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${srv.address().port}/latest.json`;
    try {
        const none = await holdView(dir, { latestUrl: url });
        assert.equal(none.dir, dir);                                  // 没有表＝原目录，不取线上
        put(dir, 'publish-hold.json', JSON.stringify([row('09')]));
        const v = await holdView(dir, { latestUrl: url });
        try {
            assert.notEqual(v.dir, dir);
            assert.equal(read(v.dir, `${REL}/default/09.char.json`), 'c09-old');
            assert.equal(read(v.dir, `${REL}/default/10.char.json`), 'c10-NEW'); // 别的册照 main
            assert.equal(v.held.length, 1);
        } finally { v.cleanup(); }
        assert.ok(!existsSync(v.dir));
        status = 500;
        await assert.rejects(() => holdView(dir, { latestUrl: url }), HoldError);
        put(dir, 'publish-hold.json', '{坏');
        await assert.rejects(() => holdView(dir, { latestUrl: url }), HoldError);
    } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});
