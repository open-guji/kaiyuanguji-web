import test from 'node:test';
import assert from 'node:assert/strict';
import { editionCoverageProblem, classificationRatioProblem, derivedInputProblem, classificationCoverageProblem, classificationL1, derivedClassification, editionCount, hasExtTextValue } from './work-fields.mjs';
import { buildWorkDoc, buildBookDoc } from './doc-builders.mjs';

test('分类：build 产物 _classifications 优先（zongmu），再回退分片行；详情里的旧 classification 不再读', () => {
    const detail = { classification: { l1: '舊部' }, _classifications: [{ scheme: 'x', l1: '乙部' }, { scheme: 'zongmu', l1: '史部' }] };
    assert.equal(classificationL1(derivedClassification(detail), { l1: '行' }), '史部');
    assert.equal(classificationL1(derivedClassification({ classification: { l1: '經部' } }), { l1: '集部' }), '集部');
    assert.equal(classificationL1(derivedClassification({}), { l1: '集部' }), '集部');
    assert.equal(classificationL1(derivedClassification({ _classifications: [] })), '');
});

test('版本数：只读 _edition_count（含 0）；旧 books 数组不再数', () => {
    assert.equal(editionCount({ _edition_count: 3, books: ['a'] }), 3);
    assert.equal(editionCount({ _edition_count: 0, books: ['a'] }), 0);
    assert.equal(editionCount({ books: ['a', 'b'] }), 0);
    assert.equal(editionCount({}), 0);
    assert.equal(editionCount(null), 0);
});

test('部类覆盖闸：四部都有命中才放行；任何一部 0 条／缺值都报，并点名', () => {
    assert.equal(classificationCoverageProblem({ 經部: 900, 史部: 12000, 子部: 3000, 集部: 80000 }), null);
    assert.match(classificationCoverageProblem({ 經部: 0, 史部: 0, 子部: 0, 集部: 0 }), /經部、史部、子部、集部/);
    assert.match(classificationCoverageProblem({ 經部: 10, 史部: 5, 子部: 0, 集部: 1 }), /子部/);
    assert.match(classificationCoverageProblem({ 經部: 10, 史部: 5, 子部: 3 }), /集部/);
    assert.match(classificationCoverageProblem(undefined), /經部/);
});

test('部类非空比例：有基线看掉幅（>5pp 拒），绝对下限始终生效', () => {
    assert.equal(classificationRatioProblem(0.9, 0.88), null);
    assert.equal(classificationRatioProblem(0.9, 0.97), null);
    assert.match(classificationRatioProblem(0.9, 0.8), /低于门槛/);
    assert.match(classificationRatioProblem(0.9, 0), /低于门槛/);
    assert.equal(classificationRatioProblem(null, 0.85), null);
    assert.match(classificationRatioProblem(null, 0.5), /下限/);
    assert.match(classificationRatioProblem(0.0, 0.0), /低于门槛/);   // 线上基线坏了也不放过
    assert.equal(classificationRatioProblem(0.0, 0.65), null);
    assert.match(classificationRatioProblem(null, NaN), /算不出/);
});

test('产物准入：schema-v2 缺目录／缺 SOURCE_COMMIT／commit 不一致都拒；旧 schema 不管', () => {
    const ok = { schemaV2: true, derivedDir: '/d', dirExists: true, derivedCommit: 'abc123abc123abc', sourceCommit: 'abc123abc123abc' };
    assert.equal(derivedInputProblem(ok), null);
    assert.equal(derivedInputProblem({ ...ok, schemaV2: false, derivedDir: '' }), null);
    assert.match(derivedInputProblem({ ...ok, derivedDir: '' }), /没设/);
    assert.match(derivedInputProblem({ ...ok, dirExists: false }), /不存在/);
    assert.match(derivedInputProblem({ ...ok, derivedCommit: '' }), /SOURCE_COMMIT/);
    assert.match(derivedInputProblem({ ...ok, derivedCommit: 'zzz999zzz999zzz' }), /不一致/);
});

test('版本数覆盖闸：带 _edition_count <95% 拒；>0 比例 <15% 拒；无 works 不拦', () => {
    assert.equal(editionCoverageProblem({ total: 100, present: 100, positive: 41 }), null);
    assert.equal(editionCoverageProblem({ total: 100, present: 95, positive: 30 }), null);
    assert.equal(editionCoverageProblem({ total: 100, present: 100, positive: 21 }), null);
    assert.match(editionCoverageProblem({ total: 100, present: 0, positive: 0 }), /0\.0%/);
    assert.match(editionCoverageProblem({ total: 100, present: 100, positive: 14 }), /_edition_count>0/);
    assert.match(editionCoverageProblem({ total: 100, present: 100, positive: 0 }), /下限 15\.0%/);
    assert.equal(editionCoverageProblem({ total: 0, present: 0, positive: 0 }), null);
});

test('hasExtTextValue：resources 里有 types 含 text 才算站外有文本', () => {
    assert.equal(hasExtTextValue({ resources: [{ name: '識典', types: ['image', 'text'] }] }), true);
    assert.equal(hasExtTextValue({ resources: [{ name: '館藏', types: ['image'] }] }), false);
    assert.equal(hasExtTextValue({ resources: [{ name: '旧写法', type: 'text' }] }), false);
    assert.equal(hasExtTextValue({ resources: [] }), false);
    assert.equal(hasExtTextValue({}), false);
    assert.equal(hasExtTextValue(null), false);
});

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
