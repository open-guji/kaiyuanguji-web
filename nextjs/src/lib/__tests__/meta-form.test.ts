import { FIELD_SPECS, buildValue, formatValue } from '../metaForm';
import { META_FIELDS } from '../meta';

const val = (f: string, a: string, d: Record<string, string | string[] | boolean>) => buildValue(f, a, d);

describe('目錄糾錯表單：表單值→提交值', () => {
    it('每個可編輯字段都有規格', () => {
        for (const f of META_FIELDS) if (f.key !== '_record') expect(FIELD_SPECS[f.key]).toBeTruthy();
    });
    it('標量與單項列表', () => {
        expect(val('title', 'set', { v: ' 史記 ' })).toEqual({ value: '史記' });
        expect(val('title', 'set', { v: '' })).toHaveProperty('error');
        expect(val('additional_titles', 'add', { v: '太史公書' })).toEqual({ value: '太史公書' });
        expect(val('loss_status', 'set', { v: 'lost' })).toEqual({ value: 'lost' });
        expect(val('title', 'report', {})).toEqual({ value: undefined });
    });
    it('責任者／卷冊', () => {
        expect(val('authors', 'add', { name: '司馬遷', role: '撰', dynasty: '西漢', note: '' })).toEqual({ value: { name: '司馬遷', role: '撰', dynasty: '西漢' } });
        expect(val('authors', 'add', { name: '司馬遷' })).toHaveProperty('error');
        expect(val('measures', 'add', { number: '130', unit: '卷' })).toEqual({ value: { number: 130, unit: '卷' } });
        expect(val('measures', 'add', { number: '一百三十', unit: '卷' })).toHaveProperty('error');
    });
    it('資源與館藏', () => {
        expect(val('resources', 'add', { name: '維基文庫', url: 'https://zh.wikisource.org/x', types: ['text', 'image'] })).toEqual({ value: { name: '維基文庫', url: 'https://zh.wikisource.org/x', types: ['text', 'image'] } });
        expect(val('resources', 'add', { name: 'x', types: ['text'] })).toHaveProperty('error');
        expect(val('resources', 'add', { name: 'x', url: 'ftp://a', types: ['text'] })).toHaveProperty('error');
        expect(val('provenance', 'add', { institution: '國立故宮博物院', call_number: '故善012603', seals: '天祿琳琅、乾隆御覽之寶' })).toEqual({ value: { institution: '國立故宮博物院', call_number: '故善012603', seals: ['天祿琳琅', '乾隆御覽之寶'] } });
    });
    it('刊刻年代：區間轉 year_range，year 與區間不併存', () => {
        const base = { certainty: 'inferred', source: 'edition', basis: '據版本名' };
        expect(val('dating', 'set', { ...base, era: '清', year: '1750', year_uncertain: true })).toEqual({ value: { era: '清', year: 1750, year_uncertain: true, ...base } });
        expect(val('dating', 'set', { ...base, from: '1736', to: '1795' })).toEqual({ value: { year_range: [1736, 1795], ...base } });
        expect(val('dating', 'set', { ...base, from: '1736' })).toHaveProperty('error');
        expect(val('dating', 'set', { ...base, from: '1800', to: '1700' })).toHaveProperty('error');
        expect(val('dating', 'set', { ...base, year: '1700', from: '1700', to: '1710' })).toHaveProperty('error');
        expect(val('dating', 'set', { ...base })).toHaveProperty('error');
        expect(val('dating', 'set', { era: '清' })).toHaveProperty('error'); // 缺把握／依據
    });
    it('出版信息', () => {
        expect(val('publication_info', 'set', { publisher: '中華書局', place: '北京' })).toEqual({ value: { publisher: '中華書局', place: '北京' } });
        expect(val('publication_info', 'set', {})).toHaveProperty('error');
    });
});

describe('目錄糾錯：值的可讀顯示', () => {
    it('各字段', () => {
        expect(formatValue('authors', { name: '司馬遷', role: '撰', dynasty: '西漢' })).toBe('司馬遷（撰，西漢）');
        expect(formatValue('measures', { number: 130, unit: '卷' })).toBe('130卷');
        expect(formatValue('loss_status', 'partially_extant')).toBe('部分存世');
        expect(formatValue('dating', { era: '清', reign: '乾隆', year_range: [1736, 1795], certainty: 'inferred', source: 'edition', basis: '版本名' })).toBe('清 乾隆 1736–1795年 推定，據版本名 依據：版本名');
        expect(formatValue('resources', { name: '維基文庫', types: ['text'], url: 'https://x.org' })).toBe('維基文庫 · 文本 · https://x.org');
        expect(formatValue('authors', [{ name: '甲', role: '著' }, { name: '乙', role: '注' }])).toBe('甲（著）；乙（注）');
        expect(formatValue('title', null)).toBe('');
    });
});

import { valueToDraft } from '../metaForm';
describe('目錄糾錯：現值→表單（預填）', () => {
    it('各字段', () => {
        expect(valueToDraft('title', '史記')).toEqual({ v: '史記' });
        expect(valueToDraft('authors', { name: '司馬遷', role: 'author', dynasty: '西漢', entity_id: 'x' })).toMatchObject({ name: '司馬遷', role: 'author', dynasty: '西漢' });
        expect(valueToDraft('measures', { number: 4, unit: '卷' })).toMatchObject({ number: '4', unit: '卷' });
        expect(valueToDraft('dating', { era: '清', year_range: [1736, 1795], certainty: 'inferred', source: 'edition', basis: 'x', year_uncertain: true }))
            .toMatchObject({ era: '清', from: '1736', to: '1795', certainty: 'inferred', year_uncertain: true });
        expect(valueToDraft('provenance', { institution: '故宮', seals: ['甲', '乙'] })).toMatchObject({ seals: '甲、乙' });
        expect(valueToDraft('additional_titles', { book_title: '附刻', type: '附刻' })).toEqual({ v: '附刻' });
    });
});
