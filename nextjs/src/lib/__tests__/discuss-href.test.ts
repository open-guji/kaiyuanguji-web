import { discussHref } from '@/lib/discuss-href';

describe('discussHref', () => {
    it('书、册、字格编号；合审册 _all 不写进地址', () => {
        expect(discussHref('96mid1ogzk')).toBe('/discuss?book=96mid1ogzk');
        expect(discussHref('96mid1ogzk', '002')).toBe('/discuss?book=96mid1ogzk&vol=002');
        expect(discussHref('96mid1ogzk', '_all')).toBe('/discuss?book=96mid1ogzk');
        expect(discussHref('96mid1ogzk', '002', { u: '833' })).toBe('/discuss?book=96mid1ogzk&vol=002&u=833');
        expect(discussHref('96mid1ogzk', '002', { u: 'x' })).toBe('/discuss?book=96mid1ogzk&vol=002');
        expect(discussHref('96mid1ogzk', '002', { u: 0 })).toBe('/discuss?book=96mid1ogzk&vol=002');
    });
});
