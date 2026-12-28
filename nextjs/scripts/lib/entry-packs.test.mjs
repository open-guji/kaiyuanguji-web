import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPacks, planPacks, stableStringify } from './entry-packs.mjs';

const b36 = (n) => n.toString(36).padStart(12, '0');
/** 造一批：每个作者 a 名下若干 Work，每个 Work 0~2 个 Book，另有 Entity */
function corpus(nAuthors = 120, worksPer = 12) {
    const out = [];
    let k = 1;
    for (let a = 0; a < nAuthors; a++) {
        const eid = 'e' + b36(a * 997 + 11).slice(1);
        out.push({ id: eid, type: 'entity', name: 'author' + a });
        for (let w = 0; w < worksPer; w++) {
            const wid = 'w' + b36(k++ * 7919 + 3).slice(1);
            out.push({ id: wid, type: 'work', title: `t${a}-${w}`, authors: [{ entity_id: eid }] });
            for (let b = 0; b < w % 3; b++) {
                out.push({ id: 'b' + b36(k++ * 104729 + 5).slice(2), type: 'book', work_id: wid, title: `t${a}-${w}` });
            }
        }
    }
    return out;
}

describe('entry-packs', () => {
    const entries = corpus();
    const opts = { T: 6, min: 5, max: 60, maxBytes: 0 };

    it('每个条目恰好进一个包，分片覆盖全部 id', () => {
        const { packs, shards } = buildPacks(entries, opts);
        const all = packs.flatMap((p) => p.ids);
        assert.equal(all.length, entries.length);
        assert.equal(new Set(all).size, entries.length);
        const inShards = Object.values(shards).reduce((n, s) => n + Object.keys(s).length, 0);
        assert.equal(inShards, entries.length);
        for (const k of Object.keys(shards)) for (const id of Object.keys(shards[k])) assert.ok(id.endsWith(k));
    });

    it('Work 与它的 Book 永远在同一个包；同一作者的条目相邻', () => {
        const { packs } = buildPacks(entries, opts);
        const where = new Map();
        packs.forEach((p, n) => p.ids.forEach((id) => where.set(id, n)));
        for (const e of entries) if (e.type === 'book') assert.equal(where.get(e.id), where.get(e.work_id));
        // 作者及其作品绝大多数落在同一包（切点在单元之间，作者的 12 个 Work 是 12 个单元，可能跨包，但不会散到很多包）
        const spread = new Map();
        for (const e of entries) if (e.type === 'work') {
            const s = spread.get(e.authors[0].entity_id) ?? new Set();
            s.add(where.get(e.id));
            spread.set(e.authors[0].entity_id, s);
        }
        const avg = [...spread.values()].reduce((n, s) => n + s.size, 0) / spread.size;
        assert.ok(avg < 2.5, `avg ${avg}`);
    });

    it('确定性：同样输入同样输出，与输入顺序无关', () => {
        const a = buildPacks(entries, opts);
        const b = buildPacks([...entries].reverse(), opts);
        assert.equal(b.root, a.root);
        assert.deepEqual(b.packs.map((p) => p.name), a.packs.map((p) => p.name));
    });

    it('稳定：加一个条目只改它所在的包（不是后面所有的包）', () => {
        const a = buildPacks(entries, opts);
        const extra = { id: 'w' + b36(555555).slice(1), type: 'work', title: 'new', authors: [{ entity_id: entries[0].id }] };
        const b = buildPacks([...entries, extra], opts);
        const sa = new Set(a.packs.map((p) => p.name));
        const changed = b.packs.filter((p) => !sa.has(p.name)).length;
        assert.ok(changed <= 2, `changed ${changed}`);
    });

    it('包大小受 min／max 约束（除了不可拆的大单元）', () => {
        const { packs } = buildPacks(entries, opts);
        for (const p of packs.slice(0, -1)) assert.ok(p.ids.length >= 5);
        assert.ok(Math.max(...packs.map((p) => p.ids.length)) < 80);
    });

    it('planPacks 与 buildPacks 一致；stableStringify 键序无关', () => {
        assert.deepEqual(planPacks(entries, opts).map((p) => p.length), buildPacks(entries, opts).packs.map((p) => p.ids.length));
        assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
    });
});

import { planRetention } from './entry-packs.mjs';

describe('planRetention 旧包保留', () => {
    const gen = (root, ...packs) => ({ root, packs });
    it('带上最近几次发布引用过、本次不再用的包', () => {
        const prev = { gens: [gen('r2', 'a', 'b', 'c'), gen('r1', 'a', 'x')] };
        const r = planRetention(['a', 'd'], 'r3', prev, { keep: 3, fixedFiles: 0 });
        assert.deepEqual(r.carry, ['b', 'c', 'x']);
        assert.deepEqual(r.history.gens.map((g) => g.root), ['r3', 'r2', 'r1']);
    });
    it('keep 限制代数；同一 root 重复出包不重复记录', () => {
        const prev = { gens: [gen('r2', 'b'), gen('r1', 'x')] };
        assert.deepEqual(planRetention(['a'], 'r3', prev, { keep: 2, fixedFiles: 0 }).carry, ['b']);
        const again = planRetention(['a'], 'r2', prev, { keep: 5, fixedFiles: 0 });
        assert.deepEqual(again.history.gens.map((g) => g.root), ['r2', 'r1']);
    });
    it('文件总数超上限从最老的一代开始丢', () => {
        const prev = { gens: [gen('r2', 'b1', 'b2'), gen('r1', 'x1', 'x2', 'x3')] };
        const r = planRetention(['a'], 'r3', prev, { keep: 5, maxFiles: 4, fixedFiles: 0 });
        assert.deepEqual(r.carry, ['b1', 'b2']);
        assert.deepEqual(r.history.gens.map((g) => g.root), ['r3', 'r2']);
    });
    it('没有历史：什么也不带', () => {
        const r = planRetention(['a'], 'r1', null);
        assert.deepEqual(r.carry, []);
        assert.equal(r.history.gens.length, 1);
    });
});

it('buildPacksLazy 与 buildPacks 结果一致，且只通过 load 取完整条目', async () => {
    const { buildPacks, buildPacksLazy, slimEntry } = await import('./entry-packs.mjs');
    const entries = [];
    for (let i = 0; i < 300; i++) entries.push({ id: `w${String(i).padStart(4, '0')}`, type: 'work', authors: [{ entity_id: `e${i % 7}` }], title: 'x'.repeat(i % 50) });
    for (let i = 0; i < 100; i++) entries.push({ id: `b${String(i).padStart(4, '0')}`, type: 'book', work_id: `w${String(i * 3).padStart(4, '0')}` });
    const a = buildPacks(entries, { T: 6, min: 5, max: 40 });
    const byId = new Map(entries.map((e) => [e.id, e]));
    const loaded = new Set();
    const packs = [];
    const b = buildPacksLazy(entries.map((e) => slimEntry(e)), (id) => { loaded.add(id); return byId.get(id); }, (p) => packs.push(p), { T: 6, min: 5, max: 40 });
    assert.equal(b.root, a.root);
    assert.deepEqual(packs.map((p) => p.name), a.packs.map((p) => p.name));
    assert.equal(loaded.size, entries.length);
});
