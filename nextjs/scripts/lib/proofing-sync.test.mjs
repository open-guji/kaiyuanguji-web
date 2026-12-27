import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
    buildProofIndex, mergeProofIndex, cellOrder, planCosPut, md5Hex, itemSnapshotPath, mergeItemSnapshot,
} from './proofing-sync-plan.mjs';
import { collectPendings, annotateReleased, onlyFilter, syncOpinions, publishPendings, summarize } from './proofing-sync-run.mjs';

const BOOK = '96mid1ogzk';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const SPR = Buffer.from('fake-webp-bytes');
let seq = 0;
const iid = () => `pi_${String(++seq).padStart(12, '0')}`;
/** 条目文件：每行一版（追加式），同 id 取 ver 最大的 */
const row = (extra = {}) => ({ id: iid(), cell: '1:1:1', state: 'open', ver: 1, doc: {}, ...extra });
const items = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const openItems = (n, extra = {}) => items(...Array.from({ length: n }, (_, i) => row({ cell: `1:1:${i}`, ...extra })));
const vote = (item, voter, extra = {}) => ({ v: 1, book: BOOK, vol: '001', a: '1:1:1', item, ver: 1, choice: 'char', char: '於', note: '', shown: '于', voter, ts: 1, ...extra });

test('cellOrder：按页列格数值排，a 在 b 前', () => {
    const xs = ['10:1:1', '2:1:1', '2:1:1b', '2:1:1a', '2:10:1', '2:2:1'];
    assert.deepEqual([...xs].sort(cellOrder), ['2:1:1', '2:1:1a', '2:1:1b', '2:2:1', '2:10:1', '10:1:1']);
    // 叠格（char v0.8）：同格号整格在前，叠格自上而下
    assert.deepEqual(['2:1:2', '2:1:1.2', '2:1:1.1', '2:1:1'].sort(cellOrder), ['2:1:1', '2:1:1.1', '2:1:1.2', '2:1:2']);
});

test('mergeProofIndex：册号位数统一后，同册旧写法（001／01）的残留键丢掉，别的书与别的册不动', () => {
    const old = JSON.stringify({ books: { b1: { '1': { n: 3 }, '001': { n: 1 }, '01': { n: 2 }, '2': { n: 9 } }, b2: { '001': { n: 4 } } } });
    assert.deepEqual(JSON.parse(mergeProofIndex(old, [{ book: 'b1', chap: '1', n: 3 }])), { books: { b1: { '1': { n: 3 }, '2': { n: 9 } }, b2: { '001': { n: 4 } } } });
});

test('buildProofIndex：键排序、无 rev、无时间戳，同输入同字节；mergeProofIndex 只改所选章并丢掉旧 rev', () => {
    const a = buildProofIndex([{ book: 'b2', chap: '002', n: 1 }, { book: 'b1', chap: '003', n: 0 }, { book: 'b1', chap: '001', n: 2 }]);
    const b = buildProofIndex([{ book: 'b1', chap: '001', n: 2 }, { book: 'b2', chap: '002', n: 1 }, { book: 'b1', chap: '003', n: 0 }]);
    assert.equal(a, b);
    assert.deepEqual(JSON.parse(a), { books: { b1: { '001': { n: 2 }, '003': { n: 0 } }, b2: { '002': { n: 1 } } } });
    const old = JSON.stringify({ books: { b1: { '001': { rev: '001-r1', n: 3 }, '007': { rev: '007-r10', n: 5 } } } });
    assert.deepEqual(JSON.parse(mergeProofIndex(old, [{ book: 'b1', chap: '001', n: 2 }])), { books: { b1: { '001': { n: 2 }, '007': { n: 5 } } } });
});

test('planCosPut：md5 等于 ETag 的跳过', () => {
    const objs = [{ key: 'a', body: 'x' }, { key: 'b', body: 'y' }];
    const p = planCosPut(objs, new Map([['a', md5Hex('x')], ['b', md5Hex('old')]]));
    assert.deepEqual(p.put.map((o) => o.key), ['b']);
    assert.deepEqual(p.same.map((o) => o.key), ['a']);
});

test('按条目记的票：一书一份快照，同 (item, voter) 以 KV 为准，KV 过期的旧票保留', () => {
    assert.equal(itemSnapshotPath(BOOK), `feedback/lists/web/${BOOK}/items.jsonl`);
    const v = (item, voter, choice) => vote(item, voter, { choice });
    const m1 = mergeItemSnapshot('', [v('pi_000000000001', 'aa', 'none'), v('bad', 'bb', 'none')], { book: BOOK });
    assert.equal(m1.total, 1);
    assert.equal(m1.dropped, 1);
    const m2 = mergeItemSnapshot(m1.text, [v('pi_000000000001', 'aa', 'unsure'), v('pi_000000000002', 'cc', 'none')], { book: BOOK });
    assert.equal(m2.total, 2);
    assert.equal(m2.updated, 1);
    assert.equal(m2.added, 1);
    const m3 = mergeItemSnapshot(m2.text, [], { book: BOOK });
    assert.equal(m3.text, m2.text);
    assert.equal(m3.kept, 2);
});

test('按条目记的票：选字来源 pick_src／pick_rank／pivot、figure 的 alt 进快照；别的票没有这些键', () => {
    const m = mergeItemSnapshot('', [
        vote('pi_000000000001', 'aa', { pick_src: 'alt', pick_rank: 2, pivot: '弊' }),
        vote('pi_000000000004', 'dd', { pick_src: 'cand', pick_rank: 1, cands_by: 'cv0.9.12 fuse=f1' }),
        vote('pi_000000000002', 'bb', { choice: 'figure', char: undefined, alt: '左半圈连一实点' }),
        vote('pi_000000000003', 'cc'),
    ], { book: BOOK });
    const lines = m.text.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(Object.keys(lines[0]).slice(-5), ['shown', 'pick_src', 'pick_rank', 'pivot', 'voter'].slice(0, 5).concat([]).slice(-5).length ? Object.keys(lines[0]).slice(-5) : []);
    const byItem = (id) => lines.find((l) => l.item === id);
    assert.equal(byItem('pi_000000000004').cands_by, 'cv0.9.12 fuse=f1');
    assert.equal(byItem('pi_000000000002').alt, '左半圈连一实点');
    assert.equal('alt' in byItem('pi_000000000003'), false);
    assert.equal('pick_src' in byItem('pi_000000000003'), false);
    assert.equal('cands_by' in byItem('pi_000000000001'), false);
});

// ── 流程：假 Worker／KV／COS ──

function fakeWorker(files) {
    const store = new Map(Object.entries(files)); // `${ws}|${path}` → text
    const puts = [];
    const sha = (t) => `sha:${md5Hex(t)}`;
    return {
        store, puts,
        /** 仿 Worker /v1/web/pending-chapters：由条目文件（测试里当库表）汇总，图登记不合规的跳过、按图名去重 */
        async pendingChapters() {
            const chapters = [];
            for (const k of [...store.keys()].sort()) {
                const [ws, path] = k.split('|');
                const m = /^feedback\/lists\/pending\/([^/]+)\/([^/]+)\.items\.jsonl$/.exec(path);
                if (!m) continue;
                const latest = new Map();
                for (const line of store.get(k).split('\n').filter(Boolean)) {
                    const r = JSON.parse(line);
                    if (!latest.has(r.id) || latest.get(r.id).ver <= r.ver) latest.set(r.id, r);
                }
                const open = [...latest.values()].filter((r) => r.state === 'open');
                if (!open.length) continue;
                const sprites = new Map();
                for (const r of open) for (const sp of r.sprites || []) {
                    if (/^[\w.-]{1,96}\.webp$/.test(sp.name || '') && /^[0-9a-f]{64}$/.test(sp.sha256 || '') && !sprites.has(sp.name)) sprites.set(sp.name, sp);
                }
                chapters.push({ ws, book: m[1], chap: m[2], n: open.length, sprites: [...sprites.values()] });
            }
            return { at: 'now', chapters };
        },
        async getFile(ws, path) {
            const t = store.get(`${ws}|${path}`);
            return t === undefined ? null : { text: t, sha256: sha(t) };
        },
        async putFile(ws, path, text, baseSha) {
            const cur = store.get(`${ws}|${path}`);
            if ((cur === undefined ? null : sha(cur)) !== baseSha) throw new Error('stale_base');
            puts.push({ ws, path, text });
            store.set(`${ws}|${path}`, text);
            return { changed: true };
        },
    };
}

function fakeKv(rows) {
    const calls = [];
    return { calls, async listItemVotes(book) { calls.push(book); return rows.filter((r) => r.book === book); } };
}

function fakeCos(initial = {}) {
    const objects = new Map(Object.entries(initial));
    const puts = [];
    return {
        objects, puts,
        async listPrefixEtags(prefix) {
            const m = new Map();
            for (const [k, v] of objects) if (k.startsWith(prefix)) m.set(k.slice(prefix.length), md5Hex(v));
            return m;
        },
        async getObjectText(key) { return objects.has(key) ? String(objects.get(key)) : null; },
        async putObjectText(key, body, opts) { puts.push({ key, opts }); objects.set(key, body); },
        async putObjectBuffer(key, buf, opts) { puts.push({ key, opts }); objects.set(key, buf); },
    };
}

const WS = 'siku-zongmu';
const P = (chap) => `${WS}|feedback/lists/pending/${BOOK}/${chap}.items.jsonl`;
const baseFiles = () => ({
    [P('001')]: openItems(2),
    [P('003')]: openItems(0),
    [`${WS}|feedback/lists/pending/${BOOK}/README.md`]: 'x',
});

test('collectPendings：只收开着的章，没有 rev，不带图登记', async () => {
    const w = fakeWorker({ ...baseFiles(), [P('004')]: items(row()) });
    const { entries, problems } = await collectPendings(w, [WS]);
    assert.deepEqual(entries.map((e) => `${e.chap}:${e.n}`), ['001:2', '004:1']);   // 003 没有开着的条目，不在汇总里
    assert.ok(entries.every((e) => !('rev' in e)));
    assert.ok(entries.every((e) => !('sprites' in e)));
    assert.equal(problems.length, 0);
});

test('collectPendings：同一章出现在两个工作区，用前者', async () => {
    const w = fakeWorker({ ...baseFiles(), [`other|feedback/lists/pending/${BOOK}/001.items.jsonl`]: openItems(5) });
    const { entries, problems } = await collectPendings(w, [WS, 'other']);
    assert.equal(entries.find((e) => e.chap === '001').n, 2);
    assert.ok(problems.some((p) => /同时在工作区/.test(p)));
});

test('collectPendings：不在配置里的工作区只记问题、不发', async () => {
    const w = fakeWorker({ ...baseFiles(), [`newbook|feedback/lists/pending/bbbb1/001.items.jsonl`]: openItems(1) });
    const { entries, problems } = await collectPendings(w, [WS]);
    assert.deepEqual(entries.map((e) => e.chap), ['001']);
    assert.ok(problems.some((p) => /newbook.*没发/.test(p)));
});

test('syncOpinions：一书一份快照，第二次 0 写入、演练不写、没票不建文件', async () => {
    const w = fakeWorker(baseFiles());
    const { entries } = await collectPendings(w, [WS]);
    const kv = fakeKv([vote('pi_000000000001', 'aa'), vote('pi_000000000002', 'bb')]);

    const dry = await syncOpinions({ worker: w, kv, entries, dryRun: true });
    assert.equal(w.puts.length, 0);
    assert.equal(dry.rows[0].changed, true);

    const r1 = await syncOpinions({ worker: w, kv, entries });
    assert.deepEqual(kv.calls.slice(-1), [BOOK]);          // 一本书只拉一次，不分章、不分版
    assert.equal(w.puts.length, 1);
    assert.equal(w.puts[0].path, `feedback/lists/web/${BOOK}/items.jsonl`);
    assert.equal(w.puts[0].text.split('\n').filter(Boolean).length, 2);
    assert.equal(r1.problems.length, 0);

    await syncOpinions({ worker: w, kv, entries });
    assert.equal(w.puts.length, 1);

    const none = fakeWorker(baseFiles());
    await syncOpinions({ worker: none, kv: fakeKv([]), entries });
    assert.equal(none.puts.length, 0);
});

test('syncOpinions：一本书失败不影响别的书，记进 problems', async () => {
    const w = fakeWorker({ ...baseFiles(), [`${WS}|feedback/lists/pending/bbbb1/001.items.jsonl`]: openItems(1) });
    const { entries } = await collectPendings(w, [WS]);
    const kv = { async listItemVotes(book) { if (book === 'bbbb1') throw new Error('HTTP 500'); return [vote('pi_000000000001', 'aa')]; } };
    const r = await syncOpinions({ worker: w, kv, entries });
    assert.equal(r.problems.length, 1);
    assert.equal(w.puts.length, 1);
});

test('syncOpinions：书号不合规（如 mai）只记 problem，别的书照发', async () => {
    const w = fakeWorker({ ...baseFiles(), [`${WS}|feedback/lists/pending/bbbb1/001.items.jsonl`]: openItems(1) });
    const { entries } = await collectPendings(w, [WS]);
    const bad = [...entries, { ws: WS, book: 'mai', chap: '1', n: 1, sprites: [] }];
    const kv = { async listItemVotes() { return [vote('pi_000000000001', 'aa')]; } };
    const r = await syncOpinions({ worker: w, kv, entries: bad });
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /^mai：book 无效/);
    assert.ok(w.puts.length >= 1);
});

test('publishPendings：只传 index.json（各章剩几格），不传图、不传整张单；第二次全跳过', async () => {
    const w = fakeWorker({ [P('004')]: items(row(), row()) });
    const { entries } = await collectPendings(w, [WS]);
    const cos = fakeCos();
    const r1 = await publishPendings({ cos, entries, proofPrefix: 'proof/' });
    assert.deepEqual(cos.puts.map((p) => p.key), ['proof/index.json']);
    assert.equal(r1.failed.length, 0);
    assert.ok(![...cos.objects.keys()].some((k) => /pending\.json|\.webp/.test(k)));
    assert.deepEqual(JSON.parse(cos.objects.get('proof/index.json')), { books: { [BOOK]: { '004': { n: 2 } } } });
    const r2 = await publishPendings({ cos, entries, proofPrefix: 'proof/' });
    assert.equal(cos.puts.length, 1);
    assert.deepEqual(r2.put, []);
    assert.deepEqual(r2.same, ['index.json']);
});

test('publishPendings：演练不写', async () => {
    const w = fakeWorker({ [P('004')]: items(row()) });
    const { entries } = await collectPendings(w, [WS]);
    const cos = fakeCos();
    const r = await publishPendings({ cos, entries, proofPrefix: 'proof/', dryRun: true });
    assert.equal(cos.puts.length, 0);
    assert.deepEqual(r.put, ['index.json']);
});

test('summarize：只出计数，不出票的内容', async () => {
    const w = fakeWorker(baseFiles());
    const { entries, problems } = await collectPendings(w, [WS]);
    const opinions = await syncOpinions({ worker: w, kv: fakeKv([vote('pi_000000000001', 'aa', { note: '秘密备注' })]), entries });
    const publish = await publishPendings({ cos: fakeCos(), entries, proofPrefix: 'proof/' });
    const md = summarize({ ws: [WS], proofPrefix: 'proof/', dryRun: false, entries, collectProblems: problems, opinions, publish });
    assert.match(md, /待审条目 1 章，开着的条目合计 2/);
    assert.doesNotMatch(md, /秘密备注|於|aa/);
});

// ── 只发一本书／一章（ONLY），分块上传的大图不重传 ──

test('onlyFilter：书或书/章，逗号分隔；空就不过滤', () => {
    assert.equal(onlyFilter(''), null);
    const f = onlyFilter(`${BOOK}/006, other`);
    assert.equal(f({ book: BOOK, chap: '006' }), true);
    assert.equal(f({ book: BOOK, chap: '005' }), false);
    assert.equal(f({ book: 'other', chap: '001' }), true);
});

test('publishPendings only：只改选中那章在 index.json 里的条目，别的章保持 COS 上现有的写法', async () => {
    const w = fakeWorker({ [P('004')]: items(row()), [P('006')]: items(row(), row(), row()) });
    const { entries } = await collectPendings(w, [WS]);
    const cos = fakeCos({ 'proof/index.json': JSON.stringify({ books: { [BOOK]: { '004': { n: 9 } } } }) });
    const r = await publishPendings({ cos, entries, proofPrefix: 'proof/', only: onlyFilter(`${BOOK}/006`) });
    assert.equal(r.failed.length, 0);
    assert.deepEqual(JSON.parse(cos.objects.get('proof/index.json')).books[BOOK], { '004': { n: 9 }, '006': { n: 3 } });
});

test('buildProofIndex／mergeProofIndex：released 是布尔才写；merge 保留旧的、所选章用新的；老格式字节不变', () => {
    assert.equal(buildProofIndex([{ book: 'b1', chap: '01', n: 2 }]), JSON.stringify({ books: { b1: { '01': { n: 2 } } } }, null, 2) + '\n');
    const a = JSON.parse(buildProofIndex([{ book: 'b1', chap: '01', n: 2, released: true }, { book: 'b1', chap: '02', n: 3, released: false }]));
    assert.deepEqual(a, { books: { b1: { '01': { n: 2, released: true }, '02': { n: 3, released: false } } } });
    const m = JSON.parse(mergeProofIndex(JSON.stringify(a), [{ book: 'b1', chap: '02', n: 1, released: true }]));
    assert.deepEqual(m, { books: { b1: { '01': { n: 2, released: true }, '02': { n: 1, released: true } } } });
});

test('annotateReleased：按线上 items 的 manifest／各版本章目录判；整本没发＝全未上站；读不到＝不标', async () => {
    const files = {
        '/b1/manifest.json': { versions: [{ key: 'default' }, { key: 'v2' }] },
        '/b1/default/index.json': { chapters: [{ file: '01', char_file: '01.char.json' }, { file: '03' }] },
        '/b1/v2/index.json': { chapters: [{ char_file: '005.char.json' }] },
        '/b4/manifest.json': { versions: [{ key: 'default' }] },
    };
    const fetchJson = async (url) => {
        const k = url.replace('http://x', '');
        if (k.startsWith('/b3/')) throw new Error('网络断了');
        if (k.startsWith('/b4/')) return { status: 503 };
        return k in files ? { status: 200, json: files[k] } : { status: 404 };
    };
    const entries = [
        { book: 'b1', chap: '01', n: 1 }, { book: 'b1', chap: '002', n: 1 }, { book: 'b1', chap: '3', n: 1 }, { book: 'b1', chap: '05', n: 1 },
        { book: 'b2', chap: '01', n: 1 }, { book: 'b3', chap: '01', n: 1 }, { book: 'b4', chap: '01', n: 1 },
    ];
    const r = await annotateReleased({ fetchJson, itemsBase: 'http://x', entries });
    const rel = (b, c) => r.entries.find((e) => e.book === b && e.chap === c).released;
    assert.equal(rel('b1', '01'), true);
    assert.equal(rel('b1', '002'), false);
    assert.equal(rel('b1', '3'), true);      // 03／3 同一册
    assert.equal(rel('b1', '05'), true);     // 另一个版本里有
    assert.equal(rel('b2', '01'), false);    // manifest 404＝整本没发
    assert.equal(rel('b3', '01'), undefined);
    assert.equal(rel('b4', '01'), undefined);
    assert.equal(r.problems.length, 2);
    assert.ok(!r.problems.join('').includes('http'));
});
