import test from 'node:test';
import assert from 'node:assert/strict';
import { grams, headTokens, docToRow } from '../pg-rows.mjs';

test('grams：单字＋相邻二字，拉丁整词，扩展区汉字不被劈开', () => {
    assert.deepEqual(grams('三國志').sort(), ['三', '三國', '國', '國志', '志'].sort());
    assert.deepEqual(grams('Sanguo 12'), ['sanguo', '12']);
    assert.ok(grams('𠂇孟').includes('𠂇孟'));
});

test('docToRow：works', () => {
    const r = docToRow('works', { id: 'w1', type: 'work', title: '史記', author: '司馬遷', dynasty: '漢', classification: '', has_text: true,
        completeness: 9, title_search: '史記 史记', author_search: '司馬遷', title_sort: 'shi ji', description_search: '紀傳體通史', juan_count: 130 });
    assert.equal(r.kind, 'work');
    assert.equal(r.classification, null);
    assert.equal(r.title_chars, 2);
    assert.ok(r.title_tok.includes('史記') && r.title_tok.includes('shi'));
    assert.ok(r.name_tok.includes('司馬') && !r.name_tok.includes('紀傳'));
    assert.ok(r.desc_tok.includes('紀傳'));
    assert.deepEqual(r.payload, { juan_count: 130 });
    assert.equal(r.descr, '紀傳體通史');
});

test('docToRow：人物用 primary_name／name_search；office_ids 转文本', () => {
    const r = docToRow('entities', { id: 'e1', type: 'entity', primary_name: '李白', name_search: '李白 太白', office_ids: [3, 5], birth_year: 701 });
    assert.equal(r.title, '李白');
    assert.deepEqual(r.office_ids, ['3', '5']);
    assert.ok(r.title_tok.includes('李白'));
    assert.deepEqual(r.payload, { birth_year: 701 });
});

test('docToRow：缺 id 或未知索引报错', () => {
    assert.throws(() => docToRow('works', {}));
    assert.throws(() => docToRow('juans', { id: 'x' }));
});

test('headTokens：繁简各取前 1／2 字，拉丁词不取', () => {
    assert.deepEqual(headTokens('史記 史记').sort(), ['^史', '^史記', '^史记'].sort());
    assert.deepEqual(headTokens('三'), ['^三']);
    assert.deepEqual(headTokens('shi ji'), []);
});
test('docToRow：title_tok 带开头词元', () => {
    const r = docToRow('works', { id: 'w', title: '史記', title_search: '史記 史记' });
    assert.ok(r.title_tok.includes('^史記') && r.title_tok.includes('史記'));
});

test('docToRow：books 的 work_id 进 payload（搜索结果按作品折叠版本靠它归组）', () => {
    const r = docToRow('books', { id: 'b1', type: 'book', title: '史記', work_id: 'w1', edition: '宋刻本', era: '宋', sort_year: 1195, title_search: '史記' });
    assert.equal(r.payload.work_id, 'w1');
    assert.equal(r.payload.edition, '宋刻本');
});

test('docToRow：has_site_text／has_ext_text 进 payload（false 也要留，前端靠它区分「没有」和「老索引」）', () => {
    const r = docToRow('works', { id: 'w2', type: 'work', title: '漢書', has_site_text: true, has_ext_text: false });
    assert.deepEqual(r.payload, { has_site_text: true, has_ext_text: false });
    assert.deepEqual(docToRow('works', { id: 'w3', type: 'work', title: '三國志' }).payload, {});
});
