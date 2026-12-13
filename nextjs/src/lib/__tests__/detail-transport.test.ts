import { withoutTextToc } from '../detail-transport';

class Fake {
    n = 7;
    getEntry() { return this.n; }
    getTextManifest() { return 'm'; }
    getTextIndex() { return 'i'; }
}

describe('withoutTextToc', () => {
    it('藏掉 getTextManifest／getTextIndex，其它方法照常且 this 绑回原实例', () => {
        const t = withoutTextToc(new Fake());
        expect(t.getTextManifest).toBeUndefined();
        expect(t.getTextIndex).toBeUndefined();
        expect('getTextIndex' in t).toBe(false);
        expect(t.getEntry()).toBe(7);
    });
    it('不改原实例', () => {
        const f = new Fake();
        withoutTextToc(f);
        expect(f.getTextIndex()).toBe('i');
    });
});
