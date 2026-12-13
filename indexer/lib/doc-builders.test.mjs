import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkDoc, buildBookDoc } from './doc-builders.mjs';

// 12-13：搜索文档的 has_text 只认 book-text（与 /read 同一道闸，即 siteText），
// 源条目上旧的 has_text／has_collated（外部资源标志）与外链资源不再影响「有文本」。

test('work：站内有文本 → has_text／has_site_text 为真；站内没有 → 为假，即使源标志与外链为真', () => {
    const entry = { id: 'w1', title: '史記', author: '司馬遷', has_text: true, has_collated: true, has_image: true };
    const yes = buildWorkDoc(entry, {}, false, { siteText: true });
    const no = buildWorkDoc(entry, { resources: [{ types: ['text'] }] }, false, { siteText: false });
    assert.deepEqual([yes.has_text, yes.has_site_text], [true, true]);
    assert.deepEqual([no.has_text, no.has_site_text], [false, false]);
    assert.equal('has_ext_text' in yes || 'has_ext_text' in no, false);
    assert.ok(yes.completeness > no.completeness); // 站内有文本加分，源标志不加
});

test('book：同上；站内有文本多 3 分', () => {
    const e = { id: 'b1', title: '史記', has_text: true, has_image: false };
    const yes = buildBookDoc(e, null, false, { siteText: true });
    const no = buildBookDoc(e, null, false, { siteText: false });
    assert.deepEqual([yes.has_text, no.has_text], [true, false]);
    assert.equal(yes.completeness - no.completeness, 3);
    assert.equal('has_ext_text' in yes || 'has_ext_text' in no, false);
});
