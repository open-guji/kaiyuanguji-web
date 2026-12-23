import { describe, it, expect } from '@jest/globals';
import { bookIndexRedirectTarget } from '../book-index-redirect';

const OFFICIAL = 'd59f20aowb9c'; // 正式 work id（原中间件测试用的同一个）

describe('bookIndexRedirectTarget（原中间件 /book-index 的规则搬到页面里）', () => {
    it('没有 id：到 /index，查询串原样带过去，站内外一样', () => {
        for (const externalLoad of [true, false]) {
            expect(bookIndexRedirectTarget({ search: '', externalLoad })).toBe('/index');
            expect(bookIndexRedirectTarget({ search: '?q=三國&type=work', externalLoad })).toBe('/index?q=%E4%B8%89%E5%9C%8B&type=work');
        }
    });

    it('站外整页加载、只有一个正式 id：到 /item/<id>', () => {
        expect(bookIndexRedirectTarget({ search: `?id=${OFFICIAL}`, externalLoad: true })).toBe(`/item/${OFFICIAL}`);
    });

    it('白名单参数（tab／juan／page 等）带过去', () => {
        expect(bookIndexRedirectTarget({ search: `?id=${OFFICIAL}&tab=info&page=2`, externalLoad: true }))
            .toBe(`/item/${OFFICIAL}?tab=info&page=2`);
    });

    it('旧页签 tab=fulltext／collated：站内站外都到 /read/<id>?kind=…（阅读页再按 manifest 换算）', () => {
        for (const externalLoad of [true, false]) {
            expect(bookIndexRedirectTarget({ search: `?id=${OFFICIAL}&tab=collated&juan=004`, externalLoad }))
                .toBe(`/read/${OFFICIAL}?kind=collated&juan=004`);
            expect(bookIndexRedirectTarget({ search: `?tab=fulltext&id=${OFFICIAL}`, externalLoad }))
                .toBe(`/read/${OFFICIAL}?kind=fulltext`);
        }
        // 升格横幅往返的参数在场时放过
        expect(bookIndexRedirectTarget({ search: `?id=${OFFICIAL}&tab=collated&no_redirect=1`, externalLoad: false })).toBeNull();
    });

    it('站内导航（详情组件自己推的 /book-index?id=）不跳', () => {
        expect(bookIndexRedirectTarget({ search: `?id=${OFFICIAL}&tab=info`, externalLoad: false })).toBeNull();
    });

    it('草稿 id、解析不了的 id、白名单外的参数（列表页用法）都不跳', () => {
        const draft = (BigInt(1) << BigInt(62)).toString(36); // 第 62 位＝草稿；只求 parseItemId 判成草稿或无效，二者都不应跳
        expect(bookIndexRedirectTarget({ search: `?id=${draft}`, externalLoad: true })).toBeNull();
        expect(bookIndexRedirectTarget({ search: '?id=', externalLoad: true })).toBeNull();
        expect(bookIndexRedirectTarget({ search: '?id=zzz', externalLoad: true })).toBeNull();
        expect(bookIndexRedirectTarget({ search: `?id=${OFFICIAL}&q=x`, externalLoad: true })).toBeNull();
    });
});
