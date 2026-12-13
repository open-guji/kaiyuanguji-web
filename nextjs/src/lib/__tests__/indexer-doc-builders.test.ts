/**
 * @jest-environment node
 *
 * 12-13：搜索文档的 has_text 只认 book-text（与 /read 同一道闸，即 siteText），
 * 源条目上旧的 has_text／has_collated（外部资源标志）与外链资源不再影响「有文本」。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
beforeAll(async () => {
  db = await import('../../../../indexer/lib/doc-builders.mjs');
});

describe('doc-builders has_text', () => {
  it('work：站内有文本 → has_text／has_site_text 为真；没有 → 为假，即使源标志与外链为真', () => {
    const entry = { id: 'w1', title: '史記', author: '司馬遷', has_text: true, has_collated: true, has_image: true };
    const yes = db.buildWorkDoc(entry, {}, false, { siteText: true });
    const no = db.buildWorkDoc(entry, { resources: [{ types: ['text'] }] }, false, { siteText: false });
    expect([yes.has_text, yes.has_site_text]).toEqual([true, true]);
    expect([no.has_text, no.has_site_text]).toEqual([false, false]);
    expect('has_ext_text' in yes || 'has_ext_text' in no).toBe(false);
    expect(yes.completeness).toBeGreaterThan(no.completeness);
  });

  it('book：同上；站内有文本多 3 分', () => {
    const e = { id: 'b1', title: '史記', has_text: true, has_image: false };
    const yes = db.buildBookDoc(e, null, false, { siteText: true });
    const no = db.buildBookDoc(e, null, false, { siteText: false });
    expect([yes.has_text, no.has_text]).toEqual([true, false]);
    expect(yes.completeness - no.completeness).toBe(3);
    expect('has_ext_text' in yes || 'has_ext_text' in no).toBe(false);
  });
});
