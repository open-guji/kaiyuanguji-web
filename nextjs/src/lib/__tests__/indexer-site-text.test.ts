/**
 * @jest-environment node
 *
 * GUJI-359/492：has_site_text（book-text 有收，与 /read 同一道闸）与 has_ext_text（外链有文本）。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let site: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wf: any;
beforeAll(async () => {
  site = await import('../../../../indexer/lib/site-text.mjs');
  wf = await import('../../../../indexer/lib/work-fields.mjs');
});

describe('hasExtTextValue', () => {
  test('resources 里有 types 含 text 的才算外链文本', () => {
    expect(wf.hasExtTextValue({ resources: [{ types: ['image'] }, { types: ['image', 'text'] }] })).toBe(true);
    expect(wf.hasExtTextValue({ resources: [{ types: ['image'] }] })).toBe(false);
    expect(wf.hasExtTextValue({ resources: [{}, null, { types: 'text' }] })).toBe(false);
    expect(wf.hasExtTextValue({})).toBe(false);
    expect(wf.hasExtTextValue(null)).toBe(false);
    expect(wf.hasExtTextValue(undefined)).toBe(false);
  });
});

describe('hasSiteText', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-text-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const put = (id: string, manifest: unknown) => {
    const dir = join(root, 'Work', 'a', 'b', 'c', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  };
  const entry = (id: string) => ({ id, path: `Work/a/b/c/${id}-x.json` });

  test('有 manifest 且至少一个公开版本 → true', () => {
    put('w1', { versions: [{ key: 'main' }] });
    expect(site.hasSiteText(root, entry('w1'))).toBe(true);
  });
  test('没有 manifest（只有外链）→ false', () => {
    expect(site.hasSiteText(root, entry('nope'))).toBe(false);
  });
  test('整体 internal、或版本全是 internal、或版本为空、或 JSON 坏了 → false', () => {
    put('w2', { visibility: 'internal', versions: [{ key: 'main' }] });
    put('w3', { versions: [{ key: 'main', visibility: 'internal' }] });
    put('w4', { versions: [] });
    put('w5', '{bad');
    for (const id of ['w2', 'w3', 'w4', 'w5']) expect(site.hasSiteText(root, entry(id))).toBe(false);
  });
  test('一个 internal 一个公开 → true；没给 textDir／path → false', () => {
    put('w6', { versions: [{ key: 'a', visibility: 'internal' }, { key: 'b' }] });
    expect(site.hasSiteText(root, entry('w6'))).toBe(true);
    expect(site.hasSiteText('', entry('w6'))).toBe(false);
    expect(site.hasSiteText(root, { id: 'w6' })).toBe(false);
  });
});
