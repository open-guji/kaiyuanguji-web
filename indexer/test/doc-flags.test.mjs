// node --test indexer/test/doc-flags.test.mjs
// 要 opencc-js 等依赖（indexer 下 npm ci），CI 的 indexer/lib/*.test.mjs 不装依赖，所以放这里（同 clip.test.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkDoc, buildBookDoc } from '../lib/doc-builders.mjs';

test('文档里 has_site_text／has_ext_text 互相独立，has_text 只跟站内走', () => {
    const entry = { id: 'w1', title: '史記', author: '司馬遷', path: 'Work/a/b/c/w1-史記.json' };
    const ext = { resources: [{ name: '維基文庫', types: ['text'] }] };
    const a = buildWorkDoc(entry, ext, false, { siteText: false });
    assert.deepEqual([a.has_text, a.has_site_text, a.has_ext_text], [false, false, true]);
    const b = buildWorkDoc(entry, {}, false, { siteText: true });
    assert.deepEqual([b.has_text, b.has_site_text, b.has_ext_text], [true, true, false]);
    const c = buildBookDoc({ id: 'b1', title: '史記' }, ext, false, { siteText: true });
    assert.deepEqual([c.has_text, c.has_site_text, c.has_ext_text], [true, true, true]);
});

test('完整度的「有文本」加分仍按 entry.has_text（站内或站外），has_text 字段只认站内：这次不动排序', () => {
    const entry = { id: 'w1', title: '史記', author: '司馬遷', has_text: true };
    const w = buildWorkDoc(entry, {}, false, { siteText: false });
    assert.equal(w.has_text, false);
    assert.equal(w.completeness, buildWorkDoc({ ...entry, has_text: false }, {}, false, { siteText: false }).completeness + 3);
    const b = buildBookDoc({ id: 'b1', title: '史記', has_text: true, has_image: true }, {}, false, { siteText: false });
    assert.deepEqual([b.has_text, b.completeness], [false, 5]);
});
