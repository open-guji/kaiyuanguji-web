import { META_FIELDS, metaRecordType, showValue } from '../meta';

const mk = (type: number, draft = false) => ((draft ? BigInt(1) << BigInt(62) : BigInt(0)) | (BigInt(type) << BigInt(59)) | (BigInt(1790000000) << BigInt(19)) | BigInt(5)).toString(36);

describe('metaRecordType（与 Worker decodeRecordId 同口径）', () => {
    it('类型位与草稿位', () => {
        expect(metaRecordType(mk(3))).toEqual({ draft: false, type: 'work' });
        expect(metaRecordType(mk(0))).toEqual({ draft: false, type: 'book' });
        expect(metaRecordType(mk(2))?.type).toBe('collection');
        expect(metaRecordType(mk(4))?.type).toBe('entity');
        expect(metaRecordType(mk(3, true))?.draft).toBe(true);
        expect(metaRecordType('Zz')).toBeNull();
    });
});
describe('字段表与显示', () => {
    it('不含改归属、重复、拆分类字段', () => {
        const keys = META_FIELDS.map((f) => f.key);
        for (const k of ['work_id', 'contained_in', 'duplicate', 'split', 'add_book']) expect(keys).not.toContain(k);
    });
    it('showValue：存佚显示中文，对象转 JSON', () => {
        expect(showValue('loss_status', 'lost')).toBe('已佚');
        expect(showValue('dating', { text: '元' })).toBe('{"text":"元"}');
        expect(showValue('title', null)).toBe('');
    });
});
