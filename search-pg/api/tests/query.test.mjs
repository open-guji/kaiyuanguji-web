import test from 'node:test';
import assert from 'node:assert/strict';
import { toCall, descriptionSnippet, shapeResult, BadRequest, MARK_START, MARK_END, extrasArgs, shapeCatalog } from '../lib/query.mjs';

test('toCall：筛选映射成 search_one 参数', () => {
    const c = toCall({
        indexUid: 'works', q: ' 史記 ', limit: 20, offset: 40,
        filter: [
            { field: 'dynasty', op: 'in', values: ['唐', '宋'] },
            { field: 'classification', op: 'eq', values: [''] },
            { field: 'has_image', op: 'eq', values: [true] },
        ],
        sort: 'era_rank:asc',
    });
    assert.equal(c.empty, false);
    assert.deepEqual(c.args, ['work', '史記', 20, 40, ['唐', '宋'], [''], null, null, true, null, null, 'era:asc', null]);
});

test('toCall：type 与索引矛盾 → empty；与索引一致 → 不筛', () => {
    assert.equal(toCall({ indexUid: 'works', q: 'a', filter: [{ field: 'type', op: 'eq', values: ['book'] }] }).empty, true);
    assert.equal(toCall({ indexUid: 'works', q: 'a', filter: [{ field: 'type', op: 'eq', values: ['work'] }] }).empty, false);
});

test('toCall：越权字段、重复字段、坏排序、坏索引一律 400', () => {
    const bad = [
        { indexUid: 'books', q: 'a', filter: [{ field: 'classification', op: 'eq', values: ['史部'] }] },
        { indexUid: 'works', q: 'a', filter: [{ field: 'is_draft', op: 'eq', values: [false] }] },
        { indexUid: 'works', q: 'a', filter: [{ field: 'dynasty', op: 'eq', values: ['唐'] }, { field: 'dynasty', op: 'eq', values: ['宋'] }] },
        { indexUid: 'collections', q: 'a', sort: 'era_rank:asc' },
        { indexUid: 'works', q: 'a', sort: 'title; drop table' },
        { indexUid: 'tasks', q: 'a' },
        { indexUid: 'works' },
    ];
    for (const b of bad) assert.throws(() => toCall(b), BadRequest);
});

test('toCall：limit／offset 夹到上限', () => {
    const c = toCall({ indexUid: 'works', q: 'a', limit: 999, offset: 99999 });
    assert.equal(c.limit, 50);
    assert.equal(c.offset, 1000);
});

test('descriptionSnippet：整段词命中、加标记、窗口裁到 80 字上下', () => {
    const descr = `${'前'.repeat(100)}漢趙岐注孟子十四卷${'後'.repeat(100)}`;
    const s = descriptionSnippet(descr, '孟子');
    assert.ok(s.includes(`${MARK_START}孟子${MARK_END}`));
    assert.ok(s.startsWith('…') && s.endsWith('…'));
    assert.ok(Array.from(s.replaceAll('…', '').replaceAll(MARK_START, '').replaceAll(MARK_END, '')).length <= 80);
});

test('descriptionSnippet：整段找不到时退到相邻二字；都没有就不返回', () => {
    const s = descriptionSnippet('孟子十四卷，趙岐注。', '孟子趙岐');
    assert.ok(s.includes(`${MARK_START}孟子${MARK_END}`) && s.includes(`${MARK_START}趙岐${MARK_END}`));
    assert.equal(descriptionSnippet('毫不相干的文字', '孟子'), undefined);
});

test('descriptionSnippet：不劈开扩展区汉字', () => {
    const descr = `${'前'.repeat(29)}𠂇${'後'.repeat(10)}孟子${'後'.repeat(80)}`;
    const s = descriptionSnippet(descr, '𠂇');
    assert.ok(s.includes(`${MARK_START}𠂇${MARK_END}`));
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s));
});

test('shapeResult：_descr 换成 _formatted，没命中就没有', () => {
    const call = { indexUid: 'works', q: '孟子', limit: 5, offset: 0 };
    const r = shapeResult(call, { estimatedTotalHits: 2, hits: [{ id: 'a', _descr: '孟子注' }, { id: 'b', _descr: '無關' }, { id: 'c' }] }, 3);
    assert.ok(r.hits[0]._formatted.description_search.includes(MARK_START));
    assert.equal(r.hits[1]._formatted, undefined);
    assert.ok(!('_descr' in r.hits[0]) && !('_descr' in r.hits[1]));
    assert.equal(r.estimatedTotalHits, 2);
});

test('shapeResult：人物卡片 title → primary_name', () => {
    const call = { indexUid: 'entities', q: '李白', limit: 5, offset: 0 };
    const r = shapeResult(call, { hits: [{ id: 'e1', type: 'entity', title: '李白', dynasty: '唐' }] }, 1);
    assert.deepEqual(r.hits[0], { id: 'e1', type: 'entity', primary_name: '李白', dynasty: '唐' });
});

import { wantsFuzzy, fuzzyArgs, mergeFuzzy, FUZZY_BELOW } from '../lib/query.mjs';

test('模糊补充：只在第一页、无排序、2–12 汉字、精确命中不足时触发', () => {
    const few = { hits: [{ id: 'a' }] };
    assert.equal(wantsFuzzy(toCall({ indexUid: 'works', q: '論語' }), few), true);
    assert.equal(wantsFuzzy(toCall({ indexUid: 'works', q: '論' }), few), false, '单字不补');
    assert.equal(wantsFuzzy(toCall({ indexUid: 'works', q: 'abc' }), few), false, '无汉字不补');
    assert.equal(wantsFuzzy(toCall({ indexUid: 'works', q: '論語', offset: 20 }), few), false, '翻页不补');
    assert.equal(wantsFuzzy(toCall({ indexUid: 'works', q: '論語', sort: 'era_rank:asc' }), few), false, '指定排序不补');
    const many = { hits: Array.from({ length: FUZZY_BELOW }, (_, i) => ({ id: String(i) })) };
    assert.equal(wantsFuzzy(toCall({ indexUid: 'works', q: '論語' }), many), false, '精确够多不补');
});

test('模糊补充：参数与合并（去重、不超 limit、总数不减）', () => {
    const c = toCall({ indexUid: 'works', q: '論吾', limit: 3, filter: [{ field: 'dynasty', op: 'eq', values: ['唐'] }] });
    assert.deepEqual(fuzzyArgs(c), ['work', '論吾', 3, ['唐'], null, null, null, null, null, null, null]);
    const m = mergeFuzzy(c, { hits: [{ id: 'a' }], estimatedTotalHits: 1 }, { hits: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] });
    assert.deepEqual(m.hits.map((h) => h.id), ['a', 'b', 'c']);
    assert.equal(m.estimatedTotalHits, 3);
    assert.deepEqual(mergeFuzzy(c, { hits: [], estimatedTotalHits: 0 }, null).hits, []);
});

test('toCall：catalog 按作品查，支持作品的筛选与排序；type 只认 work／book', () => {
    const c = toCall({ indexUid: 'catalog', q: '史記', limit: 20, offset: 0, sort: 'era_rank:asc',
        filter: [{ field: 'classification', op: 'in', values: ['史部'] }, { field: 'has_image', op: 'eq', values: [true] }] });
    assert.equal(c.kind, 'work');
    assert.equal(c.catalog, true);
    assert.equal(c.empty, false);
    assert.deepEqual(c.args[5], ['史部']);
    assert.equal(c.args[11], 'era:asc');
    assert.equal(toCall({ indexUid: 'catalog', q: 'x', filter: [{ field: 'type', op: 'in', values: ['book'] }] }).empty, false);
    assert.equal(toCall({ indexUid: 'catalog', q: 'x', filter: [{ field: 'type', op: 'in', values: ['entity'] }] }).empty, true);
    assert.equal(toCall({ indexUid: 'works', q: 'x' }).catalog, false);
});

test('extrasArgs：取 catalog_extras 的参数（q、页、朝代、部类、存佚、文本、影印、整理本）', () => {
    const c = toCall({ indexUid: 'catalog', q: '史記', limit: 20, filter: [{ field: 'dynasty', op: 'in', values: ['宋'] }, { field: 'has_text', op: 'eq', values: [true] }] });
    assert.deepEqual(extrasArgs(c, 7, 3), ['史記', 7, 3, ['宋'], null, null, true, null, null, null]);
});

test('shapeCatalog：作品组在前、补进来的作品在后；没有作品页的独立版本 work 为 null；总数＝作品数＋补进来的', () => {
    const c = toCall({ indexUid: 'catalog', q: '史記', limit: 20 });
    const works = { hits: [{ id: 'w1', type: 'work', title: '史記' }], estimatedTotalHits: 5 };
    const extras = { total: 2, items: [{ wid: 'w9', work: { id: 'w9', type: 'work', title: '漢書' } }, { wid: 'b6', work: null }] };
    const versions = {
        w1: { total: 4, hits: [{ id: 'b1', type: 'book', edition: '宋刻本', hit: true }] },
        b6: { total: 1, hits: [{ id: 'b6', type: 'book', edition: '明刻本', hit: true }] },
    };
    const r = shapeCatalog(c, works, extras, versions, 3);
    assert.equal(r.indexUid, 'catalog');
    assert.equal(r.estimatedTotalHits, 7);
    assert.deepEqual(r.groups.map((g) => g.work && g.work.id), ['w1', 'w9', null]);
    assert.equal(r.groups[0].versions.total, 4);
    assert.deepEqual(r.groups[1].versions, { total: 0, hits: [] });   // 作品没有版本
    assert.equal(r.groups[2].versions.hits[0].id, 'b6');
});

test('toCall：versions 必须带 filter work_id；q 可以为空；只取该作品的版本', () => {
    const c = toCall({ indexUid: 'versions', q: '', limit: 50, filter: [{ field: 'work_id', op: 'eq', values: ['w1'] }] });
    assert.equal(c.versions, true);
    assert.equal(c.workId, 'w1');
    assert.throws(() => toCall({ indexUid: 'versions', q: '史記' }), BadRequest);
    assert.throws(() => toCall({ indexUid: 'works', q: '史記', filter: [{ field: 'work_id', op: 'eq', values: ['w1'] }] }), BadRequest);
});

test('站内可阅读／站外文本筛选：只认 true，进 flags 参数（第 13 个，JSON 文本），模糊补充与补作品也带上', () => {
    const c = toCall({ indexUid: 'works', q: '史記', filter: [{ field: 'has_site_text', op: 'eq', values: [true] }, { field: 'has_ext_text', op: 'eq', values: [true] }, { field: 'has_text', op: 'eq', values: [true] }] });
    assert.deepEqual(JSON.parse(c.args[12]), { has_site_text: true, has_ext_text: true });
    assert.equal(c.args[7], true);
    assert.equal(fuzzyArgs(c)[10], c.args[12]);
    assert.equal(extrasArgs(c, 5, 0)[9], c.args[12]);
    assert.equal(toCall({ indexUid: 'books', q: 'x', filter: [{ field: 'has_site_text', op: 'eq', values: [true] }] }).args[12], '{"has_site_text":true}');
    assert.equal(toCall({ indexUid: 'works', q: 'x' }).args[12], null);
    assert.throws(() => toCall({ indexUid: 'works', q: 'x', filter: [{ field: 'has_site_text', op: 'eq', values: [false] }] }), BadRequest);
    assert.throws(() => toCall({ indexUid: 'collections', q: 'x', filter: [{ field: 'has_site_text', op: 'eq', values: [true] }] }), BadRequest);
});
